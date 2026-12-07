/**
 * Lyric line syntax: the single place that decides what a line of lyric text is.
 *
 * Every other module (slide generation, settings overrides, validation, the
 * CLI) must classify lines through `classifyLyricLine` instead of matching
 * prefixes itself, so that all of them always agree.
 *
 * Classification describes what the generator renders. A line that looks like
 * a mistyped marker still gets the kind it renders as, plus an `issue` that
 * validation turns into an error.
 */
import { LYRIC_SECTION } from "@/lib/constant/ppt-generator";

export type LyricLineKind =
  /** `---- Song name` starts a song (a "main section" in settings terms). */
  | "song"
  /** `--- Verse 1` starts a part of a song. */
  | "section"
  /** `# Title ## Secondary title` is a cover slide. */
  | "cover"
  /** `***` inserts an empty slide. */
  | "emptySlide"
  /** `**` ends the current slide early. */
  | "slideBreak"
  /** `@key: value` is never rendered. */
  | "metadata"
  /** `{...}` on its own line. Its position decides what it does, see parse.ts. */
  | "json"
  | "lyric"
  | "blank";

export type LyricSyntaxIssue =
  /** Looks like `----`, `---` or `#` but lacks the space and name, so it renders as lyric text. */
  | "MARKER_MALFORMED"
  /** A valid marker with leading whitespace, which renders as lyric text. */
  | "MARKER_INDENTED"
  /** Text after `**` or `***` on the same line is dropped. */
  | "MARKER_TRAILING_TEXT"
  /** Starts with `@` but is not `@key: value`; the line is not rendered. */
  | "METADATA_MALFORMED"
  /** Starts with `{` but does not end with `}`, so it renders as lyric text. */
  | "JSON_UNCLOSED";

export type ClassifiedLine = {
  kind: LyricLineKind;
  /**
   * The text the generator uses for this line: the name for a song or
   * section, the main title for a cover, otherwise the trimmed line.
   */
  text: string;
  /** Cover lines only: the part after `##`, if present. */
  secondaryTitle?: string;
  /** Metadata lines only, when well formed. */
  metadata?: { key: string; value: string };
  /** JSON lines only: true when the line asks for `"$scope":"slide"`. */
  isSlideScope?: boolean;
  issue?: LyricSyntaxIssue;
};

const SONG_PREFIX = `${LYRIC_SECTION.SECTION} `;
const SECTION_PREFIX = `${LYRIC_SECTION.SUBSECTION} `;
const COVER_PREFIX = `${LYRIC_SECTION.MAIN_TITLE} `;
const SECONDARY_TITLE_SEPARATOR = `${LYRIC_SECTION.SECONDARY_TITLE} `;
const METADATA_REGEX = /^@([A-Za-z][\w-]*)\s*:\s*(.*)$/;
const LOOKS_LIKE_MARKER_REGEX = /^(-{3,}|#)/;

export function classifyLyricLine(line: string): ClassifiedLine {
  const trimmed = line.trim();

  if (line.startsWith(SONG_PREFIX)) {
    return { kind: "song", text: line.replace(SONG_PREFIX, "") };
  }

  if (line.startsWith(SECTION_PREFIX)) {
    return { kind: "section", text: line.replace(SECTION_PREFIX, "") };
  }

  if (line.startsWith(COVER_PREFIX)) {
    const mainTitle = line
      .match(/^#[^#]*/)?.[0]
      .replace(LYRIC_SECTION.MAIN_TITLE, "")
      .trim();
    const separatorIndex = trimmed.indexOf(SECONDARY_TITLE_SEPARATOR);
    return {
      kind: "cover",
      text: mainTitle || trimmed,
      secondaryTitle:
        separatorIndex === -1
          ? undefined
          : trimmed
              .substring(separatorIndex + SECONDARY_TITLE_SEPARATOR.length)
              .trim(),
    };
  }

  if (line.startsWith(LYRIC_SECTION.EMPTY_SLIDE)) {
    return {
      kind: "emptySlide",
      text: trimmed,
      issue:
        trimmed === LYRIC_SECTION.EMPTY_SLIDE
          ? undefined
          : "MARKER_TRAILING_TEXT",
    };
  }

  if (line.startsWith(LYRIC_SECTION.FILL_SLIDE)) {
    return {
      kind: "slideBreak",
      text: trimmed,
      issue:
        trimmed === LYRIC_SECTION.FILL_SLIDE
          ? undefined
          : "MARKER_TRAILING_TEXT",
    };
  }

  if (line.startsWith(LYRIC_SECTION.METADATA)) {
    const match = trimmed.match(METADATA_REGEX);
    return match
      ? {
          kind: "metadata",
          text: trimmed,
          metadata: { key: match[1], value: match[2].trim() },
        }
      : { kind: "metadata", text: trimmed, issue: "METADATA_MALFORMED" };
  }

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return {
      kind: "json",
      text: trimmed,
      isSlideScope: isSlideScopeJson(trimmed),
    };
  }

  if (trimmed === "") {
    return { kind: "blank", text: "" };
  }

  return { kind: "lyric", text: trimmed, issue: getLyricIssue(line, trimmed) };
}

/**
 * The secondary text drawn on a cover slide, from the secondary line paired
 * with the cover: what follows `## `, or the line without a leading `# `.
 * The secondary line does not have to be a cover line itself.
 */
export function getSecondaryCoverTitle(secondaryLine: string): string {
  const separatorIndex = secondaryLine.indexOf(SECONDARY_TITLE_SEPARATOR);
  return separatorIndex !== -1
    ? secondaryLine.substring(separatorIndex + SECONDARY_TITLE_SEPARATOR.length)
    : secondaryLine.replace(COVER_PREFIX, "");
}

/**
 * A slide override is a JSON object with `"$scope":"slide"`. A line that is
 * not valid JSON but was clearly meant as one still counts, so that it is
 * reported as invalid JSON instead of being shown on a slide.
 */
function isSlideScopeJson(trimmed: string): boolean {
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return (
      parsed !== null &&
      typeof parsed === "object" &&
      (parsed as Record<string, unknown>).$scope === "slide"
    );
  } catch {
    return /"\$scope"\s*:\s*"slide"/.test(trimmed);
  }
}

function getLyricIssue(
  line: string,
  trimmed: string,
): LyricSyntaxIssue | undefined {
  const unindented = line.trimStart();
  if (unindented !== line && classifyLyricLine(unindented).kind !== "lyric") {
    return "MARKER_INDENTED";
  }
  if (LOOKS_LIKE_MARKER_REGEX.test(trimmed)) {
    return "MARKER_MALFORMED";
  }
  if (trimmed.startsWith("{")) {
    return "JSON_UNCLOSED";
  }
  return undefined;
}
