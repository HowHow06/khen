/**
 * Derives a live lyrics baseline from an onsite lyrics file.
 *
 * Onsite slides show two short lines each; live slides show one longer line,
 * so adjacent lyric lines are joined when the result stays short. Settings
 * written for onsite presets are translated to their live equivalents, and
 * onsite-only content (cover tuning, content styling, `@khen-onsite-*` notes) is dropped. So
 * is `@khen-allow`: an acknowledgement belongs to the layout it was reviewed
 * for, and the live layout has not been reviewed.
 *
 * Lines are classified only through `parseLyrics`, so this agrees with the
 * generator and the validator on what every line is.
 */
import {
  ALLOW_DIRECTIVE_KEY,
  parseLyrics,
  ParsedLine,
} from "../../lib/lyrics/parse";

const ONSITE_PRESET_PREFIX = "onsite";
const LIVE_PRESET_PREFIX = "live";
/** Longest joined line, in characters, for a mostly-Chinese line. */
export const CJK_COMBINE_THRESHOLD = 20;
/** Longest joined line, in characters, for any other line. */
export const LATIN_COMBINE_THRESHOLD = 50;
const ONSITE_METADATA_PREFIX = "khen-onsite-";
const CJK_REGEX = /[㐀-䶿一-鿿豈-﫿]/g;
const LATIN_REGEX = /[A-Za-z]/g;
const MULTISPACE_REGEX = /\s{2,}/g;
/** A literal `\n` in a title is an onsite line break; live titles sit on one line. */
const TITLE_LINE_BREAK_REGEX = /\\n/g;

export function normalizeSpaces(text: string): string {
  return text.replace(MULTISPACE_REGEX, " ").trim();
}

function isCjkDominant(text: string): boolean {
  const cjk = text.match(CJK_REGEX)?.length ?? 0;
  const latin = text.match(LATIN_REGEX)?.length ?? 0;
  return cjk >= latin;
}

/** True when two lyric lines fit on one live line. */
export function shouldCombine(first: string, second: string): boolean {
  const candidate = normalizeSpaces(`${first} ${second}`);
  // Count code points, not UTF-16 units, so rare CJK characters count once.
  const length = [...candidate].length;
  return (
    length <=
    (isCjkDominant(candidate) ? CJK_COMBINE_THRESHOLD : LATIN_COMBINE_THRESHOLD)
  );
}

function translatePresetValue(value: unknown): unknown {
  return typeof value === "string" && value.startsWith(ONSITE_PRESET_PREFIX)
    ? LIVE_PRESET_PREFIX + value.slice(ONSITE_PRESET_PREFIX.length)
    : value;
}

/**
 * Drops cover tuning (live decks always use the default lower-third layout)
 * and translates preset choices, which must survive so an English section
 * keeps an English preset in the live deck.
 */
export function transformOverrideJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(transformOverrideJson);
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === "cover") {
        continue;
      }
      result[key] =
        key === "presetChosen" || key === "preset"
          ? translatePresetValue(child)
          : transformOverrideJson(child);
    }
    return result;
  }
  return value;
}

/**
 * A slide override keeps only its preset choice; every other setting (sizes,
 * positions, colours, ...) is dropped. They were tuned for one onsite slide,
 * and the lines they applied to may have been joined, so they are dropped like
 * cover tuning is.
 */
function transformSlideOverride(json: Record<string, unknown>): string | null {
  if (typeof json.preset !== "string") {
    return null;
  }
  return JSON.stringify({
    $scope: "slide",
    preset: translatePresetValue(json.preset),
  });
}

/** The live JSON line, or null when nothing is left or the JSON is invalid. */
function transformJsonLine(line: ParsedLine): string | null {
  if (!line.json) {
    return null;
  }
  if (line.jsonRole === "slide") {
    return transformSlideOverride(line.json as Record<string, unknown>);
  }
  // Content styling (font sizes, colours, ...) was tuned for the onsite
  // layout; the live preset's own styling applies instead.
  const { content: _onsiteContent, ...rest } = line.json as Record<
    string,
    unknown
  >;
  const transformed = transformOverrideJson(rest) as Record<string, unknown>;
  return Object.keys(transformed).length > 0
    ? JSON.stringify(transformed)
    : null;
}

function normalizeTitlePart(text: string): string {
  return normalizeSpaces(text.replace(TITLE_LINE_BREAK_REGEX, ""));
}

function formatCover(line: ParsedLine): string {
  const main = normalizeTitlePart(line.text);
  return line.secondaryTitle === undefined
    ? `# ${main}`
    : `# ${main} ## ${normalizeTitlePart(line.secondaryTitle)}`;
}

/** Joins lyric lines in consecutive pairs, each pair only when it fits. */
function pairLyrics(lyrics: string[], out: string[]): void {
  for (let i = 0; i < lyrics.length; i += 2) {
    const first = lyrics[i];
    const second = lyrics[i + 1];
    if (second === undefined) {
      out.push(first);
    } else if (shouldCombine(first, second)) {
      out.push(`${first} ${second}`);
    } else {
      out.push(first, second);
    }
  }
}

/** Metadata that does not carry over to the live file. */
function isOnsiteOnlyMetadata(line: ParsedLine): boolean {
  const key = line.metadata?.key;
  return (
    key !== undefined &&
    (key.startsWith(ONSITE_METADATA_PREFIX) || key === ALLOW_DIRECTIVE_KEY)
  );
}

export function deriveLiveLyrics(onsiteText: string): string {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    pairLyrics(run, out);
    run = [];
  };

  for (const line of parseLyrics(onsiteText.replace(/\r\n?/g, "\n")).lines) {
    switch (line.kind) {
      case "blank":
        continue;
      case "lyric":
        run.push(normalizeSpaces(line.text));
        continue;
    }

    // Every other line ends the current run of lyrics.
    flush();
    if (line.kind === "json") {
      const translated = transformJsonLine(line);
      if (translated !== null) {
        out.push(translated);
      }
    } else if (line.kind === "cover") {
      out.push(formatCover(line));
    } else if (!isOnsiteOnlyMetadata(line)) {
      out.push(line.raw);
    }
  }
  flush();

  return `${out.join("\n")}\n`;
}
