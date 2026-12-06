/**
 * Parses lyric text into a document: every line with its kind and role, and
 * the songs they belong to. This is a description of the text only; it does
 * not decide layout.
 */
import { classifyLyricLine, ClassifiedLine, LyricLineKind } from "./syntax";

/**
 * What a `{...}` line does, which depends on where it sits:
 * - `global`: before the first song. Settings for the whole deck.
 * - `song`: directly below a `---- ` line. Settings for that song.
 * - `slide`: `"$scope":"slide"` anywhere else. Settings for the next slide.
 * - `stray`: anything else. It is rendered as lyric text, which is never intended.
 */
export type JsonLineRole = "global" | "song" | "slide" | "stray";

export type ParsedLine = ClassifiedLine & {
  /** 0-based index in the original text. */
  index: number;
  /** 1-based line number in the original text, for messages. */
  lineNumber: number;
  raw: string;
  /** 1-based song number, or 0 before the first `---- ` line. */
  songNumber: number;
  jsonRole?: JsonLineRole;
  /** Parsed value of a JSON line, when it is a valid JSON object. */
  json?: Record<string, unknown>;
  /**
   * True when a second settings line follows a `global` or `song` one. It is
   * removed from the rendered text like the first, but its settings are ignored.
   */
  isDuplicateOverride?: boolean;
};

/** `@khen-allow: CODE, CODE -- reason` acknowledges warnings within one song. */
export type Acknowledgement = {
  codes: string[];
  reason: string;
  lineNumber: number;
};

/** `@khen-note`, `@khen-onsite-note`, ...: instructions for whoever prepares the deck. */
export type WorkflowNote = {
  key: string;
  text: string;
  lineNumber: number;
};

export type ParsedSong = {
  /** 1-based, in file order. Matches the `sectionN` key used by settings. */
  number: number;
  name: string;
  headerLineNumber: number;
  /** Index range in `LyricsDocument.lines`, inclusive. */
  startIndex: number;
  endIndex: number;
  override: Record<string, unknown> | null;
  acknowledgements: Acknowledgement[];
  notes: WorkflowNote[];
};

export type LyricsDocument = {
  lines: ParsedLine[];
  songs: ParsedSong[];
  globalOverride: Record<string, unknown> | null;
};

/** Every metadata key that starts with this is a directive to the tool. */
const KHEN_DIRECTIVE_PREFIX = "khen-";
export const ALLOW_DIRECTIVE_KEY = `${KHEN_DIRECTIVE_PREFIX}allow`;
const NOTE_KEY_REGEX = /^khen-(?:[a-z]+-)?note$/;
const ALLOW_VALUE_REGEX = /^([A-Z0-9_,\s]+?)\s+--\s+(\S.*)$/;

/** True for `khen-allow`, `khen-note` and every other `khen-*` metadata key. */
export function isKhenDirectiveKey(key: string): boolean {
  return key.startsWith(KHEN_DIRECTIVE_PREFIX);
}

export function isWorkflowNoteKey(key: string): boolean {
  return NOTE_KEY_REGEX.test(key);
}

export function parseAcknowledgement(
  value: string,
): Pick<Acknowledgement, "codes" | "reason"> | null {
  const match = value.match(ALLOW_VALUE_REGEX);
  if (!match) {
    return null;
  }
  const codes = match[1]
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean);
  return codes.length > 0 ? { codes, reason: match[2].trim() } : null;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function splitLyricLines(text: string): string[] {
  return text.split("\n");
}

export function parseLyrics(text: string): LyricsDocument {
  const lines: ParsedLine[] = [];
  const songs: ParsedSong[] = [];
  let globalOverride: Record<string, unknown> | null = null;
  let currentSong: ParsedSong | undefined;
  let hasGlobalOverrideLine = false;
  /**
   * Kind of the previous line once settings lines are skipped. Only settings
   * lines are skipped here, so a song's settings line is still the JSON line
   * directly below its `---- ` line.
   */
  let previousRenderedKind: LyricLineKind | undefined;
  let songHasOverrideLine = false;

  splitLyricLines(text).forEach((raw, index) => {
    const line: ParsedLine = {
      ...classifyLyricLine(raw),
      index,
      lineNumber: index + 1,
      raw,
      songNumber: currentSong?.number ?? 0,
    };

    if (line.kind === "song") {
      if (currentSong) {
        currentSong.endIndex = index - 1;
      }
      currentSong = {
        number: songs.length + 1,
        name: line.text.trim(),
        headerLineNumber: line.lineNumber,
        startIndex: index,
        endIndex: index,
        override: null,
        acknowledgements: [],
        notes: [],
      };
      songs.push(currentSong);
      line.songNumber = currentSong.number;
      songHasOverrideLine = false;
    }

    if (line.kind === "json") {
      line.json = parseJsonObject(line.text);
      if (!currentSong) {
        line.jsonRole = "global";
        line.isDuplicateOverride = hasGlobalOverrideLine;
        hasGlobalOverrideLine = true;
        if (line.json) {
          // The last valid line wins, as it always has.
          globalOverride = line.json;
        }
      } else if (previousRenderedKind === "song") {
        line.jsonRole = "song";
        line.isDuplicateOverride = songHasOverrideLine;
        if (!songHasOverrideLine) {
          currentSong.override = line.json ?? null;
        }
        songHasOverrideLine = true;
      } else {
        line.jsonRole = line.isSlideScope ? "slide" : "stray";
      }
    }

    if (line.kind === "metadata" && line.metadata && currentSong) {
      const { key, value } = line.metadata;
      if (key === ALLOW_DIRECTIVE_KEY) {
        const acknowledgement = parseAcknowledgement(value);
        if (acknowledgement) {
          currentSong.acknowledgements.push({
            ...acknowledgement,
            lineNumber: line.lineNumber,
          });
        }
      } else if (isWorkflowNoteKey(key)) {
        currentSong.notes.push({
          key,
          text: value,
          lineNumber: line.lineNumber,
        });
      }
    }

    if (!isSettingsLine(line)) {
      previousRenderedKind = line.kind;
    }
    lines.push(line);
  });

  if (currentSong) {
    currentSong.endIndex = lines.length - 1;
  }

  return { lines, songs, globalOverride };
}

/** `global` and `song` JSON lines: settings for the deck or a song. */
function isSettingsLine(line: ParsedLine): boolean {
  return line.jsonRole === "global" || line.jsonRole === "song";
}

/** `@khen-allow`, `@khen-note`, ...: instructions to the tool, not slide content. */
function isKhenDirectiveLine(line: ParsedLine): boolean {
  return line.metadata !== undefined && isKhenDirectiveKey(line.metadata.key);
}

/**
 * Lines that are instructions to the tool rather than slide content: settings
 * JSON and `@khen-*` directives. They are removed before slides are generated,
 * from main and secondary lyrics alike, so they take no part in pairing a
 * secondary line with a main line. Other metadata (`@author: ...`) stays.
 */
export function isRemovedBeforeRendering(line: ParsedLine): boolean {
  return isSettingsLine(line) || isKhenDirectiveLine(line);
}

/** The lines the generator works on, in order: every line not removed before rendering. */
export function getRenderedLines(document: LyricsDocument): ParsedLine[] {
  return document.lines.filter((line) => !isRemovedBeforeRendering(line));
}

/** Lyric text as the generator receives it: settings lines and `@khen-*` lines removed. */
export function removeLinesNotRendered(text: string): string {
  return getRenderedLines(parseLyrics(text))
    .map((line) => line.raw)
    .join("\n");
}

/**
 * Lyric text with only the settings lines (`global` and `song` JSON) removed.
 * For editing the text in place, where directives must be kept.
 */
export function removeSettingsLines(text: string): string {
  return parseLyrics(text)
    .lines.filter((line) => !isSettingsLine(line))
    .map((line) => line.raw)
    .join("\n");
}

export function getSongOfLine(
  document: LyricsDocument,
  lineNumber: number,
): ParsedSong | undefined {
  const songNumber = document.lines[lineNumber - 1]?.songNumber ?? 0;
  return songNumber > 0 ? document.songs[songNumber - 1] : undefined;
}

/** The `---- Song name` lines of a text, in order. */
export function getSongHeaderLines(text: string): string[] {
  return parseLyrics(text)
    .lines.filter((line) => line.kind === "song")
    .map((line) => line.raw);
}
