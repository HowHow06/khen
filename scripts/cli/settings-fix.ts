import { PPT_GENERATION_COMBINED_SECTION_SETTINGS } from "../../lib/constant/ppt-generator";
import type {
  LyricsDocument,
  ParsedLine,
  ParsedSong,
} from "../../lib/lyrics/parse";

/**
 * A change to the settings lines of a lyrics file, both as edits (to apply
 * it) and as instructions for an agent (to describe it). The two are built
 * together so that what an agent is told is what was measured. Every
 * instruction can be applied again without changing the result, and finds
 * its place by the text around it, so instructions for several songs can be
 * applied one after another.
 */
export type SettingsFix = {
  edits: LineEdit[];
  instructions: string[];
};

type LineEdit =
  | { kind: "replace"; index: number; text: string }
  | { kind: "insertBelow"; index: number; text: string }
  | { kind: "insertAbove"; index: number; text: string }
  | { kind: "insertFirst"; text: string };

type Json = Record<string, any>;

/** `general` keys a song settings line accepts that the deck line can also set. */
const SONG_GENERAL_KEYS = new Set(
  Object.keys(PPT_GENERATION_COMBINED_SECTION_SETTINGS),
);
/** Deck categories that song settings have too. */
const SONG_CATEGORIES = ["cover", "content"];

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `target` with `source` merged under it: values already in `target` win. */
function mergeUnder(target: Json, source: Json): Json {
  const result: Json = { ...source };
  for (const [key, value] of Object.entries(target)) {
    result[key] =
      isObject(value) && isObject(source[key])
        ? mergeUnder(value, source[key])
        : value;
  }
  return result;
}

function ordinal(n: number): string {
  const tens = n % 100;
  const suffixes: Record<number, string> = { 1: "st", 2: "nd", 3: "rd" };
  return `${n}${tens >= 11 && tens <= 13 ? "th" : (suffixes[n % 10] ?? "th")}`;
}

/**
 * How an instruction names a line: by its text, and when that text is on
 * several lines of the file, also by which of them it is. Fixes change or
 * insert only JSON lines, so the count stays right while fixes are applied.
 */
function anchor(document: LyricsDocument, line: ParsedLine): string {
  const text = line.raw.trim();
  const same = document.lines.filter((item) => item.raw.trim() === text);
  return same.length === 1
    ? `"${text}"`
    : `the ${ordinal(same.indexOf(line) + 1)} line "${text}"`;
}

function deckLine(document: LyricsDocument): ParsedLine | undefined {
  return document.lines.find(
    (line) =>
      line.jsonRole === "global" && line.json === document.globalOverride,
  );
}

/** What the deck line needs for song settings lines to apply. */
export function deckFix(document: LyricsDocument): SettingsFix {
  const line = deckLine(document);
  const deck = (document.globalOverride ?? {}) as Json;
  if (deck.general?.useDifferentSettingForEachSection === true) {
    return { edits: [], instructions: [] };
  }
  if (!line) {
    const text = JSON.stringify({
      general: { useDifferentSettingForEachSection: true },
    });
    return {
      edits: [{ kind: "insertFirst", text }],
      instructions: [
        `If the first line of the file is not a settings line, add this as its first line: ${text}.`,
      ],
    };
  }
  const text = JSON.stringify({
    ...deck,
    general: { ...deck.general, useDifferentSettingForEachSection: true },
  });
  return {
    edits: [{ kind: "replace", index: line.index, text }],
    instructions: [`Replace the first line of the file with: ${text}.`],
  };
}

/**
 * The song's settings line after `change`, plus the deck line change it
 * needs. A song laid out with the deck settings gets a line that starts from
 * its preset; `carryDeckSettings` copies into it what the deck line sets, so
 * that nothing but `change` differs.
 */
export function songSettingsFix({
  document,
  song,
  preset,
  usesOwnSettings,
  carryDeckSettings,
  change,
}: {
  document: LyricsDocument;
  song: ParsedSong;
  /** The preset the song is laid out with now. */
  preset: string | null | undefined;
  usesOwnSettings: boolean;
  carryDeckSettings: boolean;
  change: (json: Json) => void;
}): SettingsFix {
  const songLines = document.lines.slice(song.startIndex, song.endIndex + 1);
  const header = songLines.find((line) => line.kind === "song")!;
  const ownLine = songLines.find(
    (line) => line.jsonRole === "song" && !line.isDuplicateOverride,
  );
  const own = structuredClone((song.override ?? {}) as Json);

  // A copy: the change below must not reach the parsed deck settings.
  const deck = structuredClone((document.globalOverride ?? {}) as Json);
  let json: Json;
  if (usesOwnSettings) {
    json = own;
  } else {
    const { general: ownGeneral, ...ownCategories } = own;
    // A song line starts from its preset's background; keep a background
    // the deck line sets itself. Without one, the preset's is the deck's.
    const keepBackground = {
      ...(deck.general?.mainBackgroundImage !== undefined
        ? { useMainBackgroundImage: true }
        : {}),
      ...(deck.general?.mainBackgroundColor !== undefined
        ? { useMainBackgroundColor: true }
        : {}),
    };
    json = {
      general: {
        ...ownGeneral,
        useMainSectionSettings: false,
        ...(preset ? { presetChosen: preset } : {}),
        ...keepBackground,
      },
      ...ownCategories,
    };
    if (carryDeckSettings) {
      const deckGeneral = Object.fromEntries(
        Object.entries(deck.general ?? {}).filter(
          ([key]) => SONG_GENERAL_KEYS.has(key) && key !== "presetChosen",
        ),
      );
      const deckCategories = Object.fromEntries(
        SONG_CATEGORIES.filter((key) => isObject(deck[key])).map((key) => [
          key,
          deck[key],
        ]),
      );
      json = mergeUnder(json, { general: deckGeneral, ...deckCategories });
    }
  }
  change(json);

  const text = JSON.stringify(json);
  const deckChange = usesOwnSettings
    ? { edits: [], instructions: [] }
    : deckFix(document);
  return {
    edits: [
      ownLine
        ? { kind: "replace", index: ownLine.index, text }
        : { kind: "insertBelow", index: header.index, text },
      ...deckChange.edits,
    ],
    instructions: [
      `Make the line directly below ${anchor(document, header)} (line ${header.lineNumber}) this settings line, replacing the settings line there if there is one: ${text}.`,
      ...deckChange.instructions,
    ],
  };
}

/** The slide override line at `line` after `change`. */
export function slideOverrideFix({
  document,
  line,
  change,
}: {
  document: LyricsDocument;
  line: ParsedLine;
  change: (json: Json) => void;
}): SettingsFix {
  const json = structuredClone(line.json ?? {}) as Json;
  change(json);
  const text = JSON.stringify(json);
  const next = document.lines
    .slice(line.index + 1)
    .find((item) => item.kind === "lyric" || item.kind === "cover");
  return {
    edits: [{ kind: "replace", index: line.index, text }],
    instructions: [
      `Replace the slide override line directly above ${next ? anchor(document, next) : '""'} (line ${line.lineNumber}) with: ${text}.`,
    ],
  };
}

/**
 * A new slide override line directly above the lyric line `line`, made from
 * `{"$scope":"slide"}` by `change`. The song's settings line is left alone.
 */
export function newSlideOverrideFix({
  document,
  line,
  change,
}: {
  document: LyricsDocument;
  /** The first lyric line of the slide to style. */
  line: ParsedLine;
  change: (json: Json) => void;
}): SettingsFix {
  const json: Json = { $scope: "slide" };
  change(json);
  const text = JSON.stringify(json);
  return {
    edits: [{ kind: "insertAbove", index: line.index, text }],
    instructions: [
      `Insert a new line directly above ${anchor(document, line)} (line ${line.lineNumber}) (skip this if the line directly above it is already this exact line), and leave the song's settings line unchanged: ${text}.`,
    ],
  };
}

/** The text with every edit applied; edits that repeat each other count once. */
export function applySettingsFixes(text: string, fixes: SettingsFix[]): string {
  return editSettingsLines(text, fixes).text;
}

/**
 * applySettingsFixes, also giving for each line of the result the index of
 * the line of `text` it was (undefined for an inserted line). Every edit
 * names a line of `text`, so edits do not shift each other.
 */
export function editSettingsLines(
  text: string,
  fixes: SettingsFix[],
): { text: string; originalIndex: Array<number | undefined> } {
  const lines = text.split("\n");
  const ending = (index: number) => (lines[index]?.endsWith("\r") ? "\r" : "");
  // A line inserted above the last line, which has no line break of its
  // own, takes the line break of the line before.
  const aboveEnding = (index: number) => ending(index) || ending(index - 1);
  const seen = new Set<string>();
  const above = new Map<number, string[]>();
  const below = new Map<number, string[]>();
  const first: string[] = [];
  const add = (map: Map<number, string[]>, index: number, line: string) =>
    map.set(index, [...(map.get(index) ?? []), line]);
  for (const edit of fixes.flatMap((fix) => fix.edits)) {
    const key = JSON.stringify(edit);
    if (seen.has(key)) continue;
    seen.add(key);
    if (edit.kind === "replace") {
      lines[edit.index] = edit.text + ending(edit.index);
    } else if (edit.kind === "insertBelow") {
      add(below, edit.index, edit.text + ending(edit.index));
    } else if (edit.kind === "insertAbove") {
      add(above, edit.index, edit.text + aboveEnding(edit.index));
    } else {
      first.push(edit.text + ending(0));
    }
  }
  const result: Array<{ line: string; from?: number }> = [
    ...first.map((line) => ({ line })),
    ...lines.flatMap((line, index) => [
      ...(above.get(index) ?? []).map((inserted) => ({ line: inserted })),
      { line, from: index },
      ...(below.get(index) ?? []).map((inserted) => ({ line: inserted })),
    ]),
  ];
  return {
    text: result.map((item) => item.line).join("\n"),
    originalIndex: result.map((item) => item.from),
  };
}

export function setPath(object: Json, path: string, value: unknown) {
  const keys = path.split(".");
  let node = object;
  for (const key of keys.slice(0, -1)) {
    if (!isObject(node[key])) node[key] = {};
    node = node[key];
  }
  node[keys[keys.length - 1]] = value;
}
