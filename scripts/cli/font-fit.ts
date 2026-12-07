import type { LyricsDocument, ParsedLine } from "../../lib/lyrics/parse";
import type { SlidePlan } from "../../lib/utils/ppt-generator/slide-planner";

/**
 * The largest font size at which a song's lyric (or secondary) lines stop
 * giving TEXT_WRAP / TEXT_NEAR_BOUNDARY, found by laying the deck out again at
 * each candidate size and measuring it with the same check (workflow.ts).
 */
export type FontSuggestion = {
  song: number;
  file: "main" | "secondary";
  /** Settings path, e.g. `content.main.text.fontSize`. */
  setting: string;
  /**
   * Set when the lines are styled by a slide override: the line of that
   * `{"$scope":"slide",...}` JSON, which is where the setting goes. Without
   * it the setting goes on the song's settings line.
   */
  slideOverrideLine?: number;
  currentSize: number;
  /** Null when nothing down to `MAX_FONT_SIZE_DROP` points below currentSize clears them. */
  fitSize: number | null;
  slides: number[];
};

export const MAX_FONT_SIZE_DROP = 10;

const FONT_FIT_CODES = new Set(["TEXT_WRAP", "TEXT_NEAR_BOUNDARY"]);

/** One setting whose value decides the size of warned lines. */
export type FontTarget = {
  key: string;
  song: number;
  file: "main" | "secondary";
  setting: string;
  /** Index among rendered lines of the slide override that styles the lines. */
  slideOverrideIndex?: number;
  currentSize: number;
  slides: number[];
};

/** A TEXT_WRAP / TEXT_NEAR_BOUNDARY warning as the detector returns it. */
type DetectorWarning = Record<string, any>;

const CONTENT_ROLES = new Set(["normal", "skipped", "cover"]);

/**
 * Which slide override styles each line (by line index), following the
 * planner: an override waits for the next cover or lyric line and styles it
 * and the lines after it on the same slide, until any other line.
 */
function slideOverrideByLine(plan: SlidePlan): Map<number, number> {
  const result = new Map<number, number>();
  let waiting: number | null = null;
  let styling: { override: number; slide: number } | null = null;
  for (const line of plan.lines) {
    if (!CONTENT_ROLES.has(line.role)) {
      styling = null;
      if (line.role === "slide_override") waiting = line.lineIndex;
      continue;
    }
    if (waiting !== null) {
      styling = { override: waiting, slide: line.slideNumber };
      waiting = null;
    } else if (styling && styling.slide !== line.slideNumber) {
      styling = null;
    }
    if (styling) result.set(line.lineIndex, styling.override);
  }
  return result;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/**
 * Groups the unacknowledged TEXT_WRAP / TEXT_NEAR_BOUNDARY warnings on lyric
 * lines by the setting that sizes their text: song, file, slide override and
 * whether the textbox has its own `textboxFontSize`.
 */
export function findFontTargets({
  plan,
  document,
  renderedLines,
  warnings,
}: {
  plan: SlidePlan;
  document: LyricsDocument;
  /** Main lines the planner saw; index = line index in the plan. */
  renderedLines: ParsedLine[];
  warnings: DetectorWarning[];
}): Map<string, FontTarget> {
  const overrides = slideOverrideByLine(plan);
  const targets = new Map<string, FontTarget>();

  for (const warning of warnings) {
    if (!FONT_FIT_CODES.has(warning.code)) continue;
    const lineIndex = Number(warning.lineNumber) - 1;
    const songNumber = renderedLines[lineIndex]?.songNumber ?? 0;
    const song = document.songs[songNumber - 1];
    if (
      !song ||
      song.acknowledgements.some((item) => item.codes.includes(warning.code))
    ) {
      continue;
    }
    const textbox = plan.slides[warning.slideIndex - 1]?.textboxes.find(
      (box) => !box.isCover && box.lineIndices.includes(lineIndex),
    );
    if (!textbox) continue;

    const file: "main" | "secondary" =
      warning.contentType === "secondary" ? "secondary" : "main";
    const content =
      file === "main"
        ? textbox.style.mainContent
        : textbox.style.secondaryContent;
    const textboxKey = `textbox${textbox.textboxNumber}`;
    const textboxSize = positiveNumber(
      (content.textbox as Record<string, any>)?.[textboxKey]?.textboxFontSize,
    );
    const setting = textboxSize
      ? `content.${file}.textbox.${textboxKey}.textboxFontSize`
      : `content.${file}.text.fontSize`;
    const currentSize = textboxSize ?? positiveNumber(content.text?.fontSize);
    if (currentSize === undefined) continue;
    const slideOverrideIndex = overrides.get(lineIndex);

    const key = [songNumber, file, slideOverrideIndex ?? "song", setting].join(
      "|",
    );
    const target = targets.get(key) ?? {
      key,
      song: songNumber,
      file,
      setting,
      slideOverrideIndex,
      currentSize,
      slides: [],
    };
    if (!target.slides.includes(warning.slideIndex)) {
      target.slides.push(warning.slideIndex);
      target.slides.sort((a, b) => a - b);
    }
    targets.set(key, target);
  }
  return targets;
}

function setPath(object: Record<string, any>, path: string, value: unknown) {
  const keys = path.split(".");
  let node = object;
  for (const key of keys.slice(0, -1)) {
    if (typeof node[key] !== "object" || node[key] === null) node[key] = {};
    node = node[key];
  }
  node[keys[keys.length - 1]] = value;
}

/**
 * The lyrics file with the given sizes written into it, the way the report
 * tells the agent to: on the slide override line, or on the song's settings
 * line (added below the `---- ` line when missing, with the song's preset),
 * with per-song settings turned on in the deck line.
 */
export function applyFontSizes({
  mainText,
  document,
  renderedLines,
  presetBySong,
  sizes,
}: {
  mainText: string;
  document: LyricsDocument;
  renderedLines: ParsedLine[];
  presetBySong: Map<number, string | null>;
  sizes: Array<{ target: FontTarget; size: number }>;
}): string {
  const lines = mainText.split("\n");
  const inserted = new Map<number, string[]>();
  const lineEnding = (index: number) =>
    lines[index]?.endsWith("\r") ? "\r" : "";
  const editJsonLine = (
    index: number,
    edit: (json: Record<string, any>) => void,
  ) => {
    const ending = lineEnding(index);
    const json = JSON.parse(lines[index].trim());
    edit(json);
    lines[index] = JSON.stringify(json) + ending;
  };
  const songJson = new Map<number, Record<string, any>>();

  for (const { target, size } of sizes) {
    if (target.slideOverrideIndex !== undefined) {
      const index = renderedLines[target.slideOverrideIndex].lineNumber - 1;
      editJsonLine(index, (json) => setPath(json, target.setting, size));
      continue;
    }
    const json = songJson.get(target.song) ?? {};
    setPath(json, target.setting, size);
    songJson.set(target.song, json);
  }

  for (const [songNumber, settings] of songJson) {
    const song = document.songs[songNumber - 1];
    const preset = presetBySong.get(songNumber);
    const ownLine = document.lines
      .slice(song.startIndex, song.endIndex + 1)
      .find((line) => line.jsonRole === "song" && !line.isDuplicateOverride);
    const merge = (json: Record<string, any>) => {
      json.general = {
        ...json.general,
        useMainSectionSettings: false,
        ...(json.general?.presetChosen || !preset
          ? {}
          : { presetChosen: preset }),
      };
      for (const [path, value] of flatten(settings)) setPath(json, path, value);
    };
    if (ownLine) {
      editJsonLine(ownLine.index, merge);
    } else {
      const json: Record<string, any> = {};
      merge(json);
      const headerIndex = song.headerLineNumber - 1;
      inserted.set(headerIndex, [
        JSON.stringify(json) + lineEnding(headerIndex),
      ]);
    }
  }

  if (songJson.size > 0) {
    const deckLine = document.lines.find(
      (line) =>
        line.jsonRole === "global" && line.json === document.globalOverride,
    );
    if (deckLine) {
      editJsonLine(deckLine.index, (json) => {
        json.general = {
          ...json.general,
          useDifferentSettingForEachSection: true,
        };
      });
    } else {
      inserted.set(-1, [
        JSON.stringify({
          general: { useDifferentSettingForEachSection: true },
        }) + lineEnding(0),
      ]);
    }
  }

  const result = [...(inserted.get(-1) ?? [])];
  lines.forEach((line, index) => {
    result.push(line, ...(inserted.get(index) ?? []));
  });
  return result.join("\n");
}

function flatten(
  object: Record<string, any>,
  prefix = "",
): Array<[string, unknown]> {
  return Object.entries(object).flatMap(([key, value]) =>
    typeof value === "object" && value !== null
      ? flatten(value, `${prefix}${key}.`)
      : [[`${prefix}${key}`, value] as [string, unknown]],
  );
}

/**
 * Lowers every target one point at a time, all targets per round, until it
 * no longer warns or has gone `MAX_FONT_SIZE_DROP` points down. `measure`
 * lays the deck out with the given sizes and returns the keys of the targets
 * that still warn. A target that has cleared is kept at its size.
 */
export async function searchFitSizes(
  targets: FontTarget[],
  measure: (
    sizes: Array<{ target: FontTarget; size: number }>,
  ) => Promise<Set<string>>,
): Promise<Map<string, number | null>> {
  const fit = new Map<string, number | null>();
  for (let drop = 1; drop <= MAX_FONT_SIZE_DROP; drop++) {
    const open = targets.filter(
      (target) => !fit.has(target.key) && target.currentSize - drop >= 1,
    );
    if (open.length === 0) break;
    const sizes = [
      ...targets
        .filter((target) => typeof fit.get(target.key) === "number")
        .map((target) => ({ target, size: fit.get(target.key) as number })),
      ...open.map((target) => ({ target, size: target.currentSize - drop })),
    ];
    const stillWarning = await measure(sizes);
    for (const target of open) {
      if (!stillWarning.has(target.key)) {
        fit.set(target.key, target.currentSize - drop);
      }
    }
  }
  for (const target of targets) {
    if (!fit.has(target.key)) fit.set(target.key, null);
  }
  return fit;
}

export function toFontSuggestion(
  target: FontTarget,
  fitSize: number | null,
  renderedLines: ParsedLine[],
): FontSuggestion {
  return {
    song: target.song,
    file: target.file,
    setting: target.setting,
    ...(target.slideOverrideIndex === undefined
      ? {}
      : {
          slideOverrideLine:
            renderedLines[target.slideOverrideIndex].lineNumber,
        }),
    currentSize: target.currentSize,
    fitSize,
    slides: target.slides,
  };
}
