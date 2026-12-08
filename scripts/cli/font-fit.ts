import type { LyricsDocument, ParsedLine } from "../../lib/lyrics/parse";
import type { SlidePlan } from "../../lib/utils/ppt-generator/slide-planner";
import {
  editSettingsLines,
  newSlideOverrideFix,
  setPath,
  slideOverrideFix,
  songSettingsFix,
} from "./settings-fix";
import type { SettingsFix } from "./settings-fix";

/**
 * The largest font size at which a song's lyric (or secondary) lines stop
 * giving TEXT_WRAP / TEXT_NEAR_BOUNDARY, found by writing each candidate size
 * into the lyrics file, laying the deck out again and measuring it with the
 * same check (workflow.ts).
 */
export type FontSuggestion = {
  song: number;
  file: "main" | "secondary";
  /** Settings path, e.g. `content.main.text.fontSize`. */
  setting: string;
  /**
   * Where `fix` writes the size: `song` on the song's settings line (the
   * size of the whole song), `slide` on a slide override line (one slide).
   */
  scope: "song" | "slide";
  /** Set when the lines are styled by a slide override: the line of that JSON. */
  slideOverrideLine?: number;
  /**
   * Set when only one slide of the song warns and it has no slide override:
   * the first lyric line of that slide, which the new slide override line
   * of `fix` goes directly above.
   */
  insertAboveLine?: number;
  currentSize: number;
  /** Null when nothing down to `MAX_FONT_SIZE_DROP` points below currentSize clears them. */
  fitSize: number | null;
  slides: number[];
  /**
   * What to change, as instructions that end with the exact line to write.
   * Entries that change the same line (main and secondary of a song) share
   * one fix that sets all of their sizes.
   */
  fix: string;
};

export const MAX_FONT_SIZE_DROP = 10;

export const FONT_FIT_CODES = new Set(["TEXT_WRAP", "TEXT_NEAR_BOUNDARY"]);

/** One setting whose value decides the size of warned lines. */
export type FontTarget = {
  key: string;
  song: number;
  file: "main" | "secondary";
  setting: string;
  /** Index among rendered lines of the slide override that styles the lines (the plan's `slideOverrideLineIndex`). */
  slideOverrideIndex?: number;
  /**
   * Index among rendered lines of the lyric line a new slide override goes
   * directly above (set by `preferSlideLines`), instead of the song's line.
   */
  insertAboveIndex?: number;
  currentSize: number;
  slides: number[];
  /** The warnings it was made from: main file line, file and slide. */
  warnings?: Array<{ mainLine: number; slide: number; code: string }>;
};

/** A warning as the detector returns it: `lineNumber` counts rendered lines. */
type DetectorWarning = Record<string, any>;

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/** The song a detector warning is in, by its rendered line. */
export function songOfWarning(
  warning: DetectorWarning,
  renderedLines: ParsedLine[],
): number {
  return renderedLines[Number(warning.lineNumber) - 1]?.songNumber ?? 0;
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
  skipSongs = new Set(),
  originalIndex = (index) => index,
}: {
  plan: SlidePlan;
  document: LyricsDocument;
  /** Main lines the planner saw; index = line index in the plan. */
  renderedLines: ParsedLine[];
  warnings: DetectorWarning[];
  /** Songs that get no suggestion. */
  skipSongs?: Set<number>;
  /**
   * For a candidate layout: the rendered index in the original file of a
   * rendered line, undefined for a line the candidate inserted. Keys are made
   * with it, so a candidate's targets have the keys of the original's.
   */
  originalIndex?: (renderedIndex: number) => number | undefined;
}): Map<string, FontTarget> {
  const targets = new Map<string, FontTarget>();

  for (const warning of warnings) {
    if (!FONT_FIT_CODES.has(warning.code)) continue;
    const lineIndex = Number(warning.lineNumber) - 1;
    const songNumber = songOfWarning(warning, renderedLines);
    const song = document.songs[songNumber - 1];
    if (
      !song ||
      skipSongs.has(songNumber) ||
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
    const { slideOverrideLineIndex: slideOverrideIndex } = textbox;

    // A slide override the candidate inserted stands for the original's
    // target without one.
    const key = [
      songNumber,
      file,
      (slideOverrideIndex === undefined
        ? undefined
        : originalIndex(slideOverrideIndex)) ?? "song",
      setting,
    ].join("|");
    const target = targets.get(key) ?? {
      key,
      song: songNumber,
      file,
      setting,
      slideOverrideIndex,
      currentSize,
      slides: [],
      warnings: [],
    };
    if (!target.slides.includes(warning.slideIndex)) {
      target.slides.push(warning.slideIndex);
      target.slides.sort((a, b) => a - b);
    }
    target.warnings!.push({
      mainLine: renderedLines[lineIndex].lineNumber,
      slide: warning.slideIndex,
      code: warning.code,
    });
    targets.set(key, target);
  }
  return targets;
}

/** Where a target's size is written: its song's settings line or a slide override. */
function locationOf(target: FontTarget): string {
  if (target.slideOverrideIndex !== undefined) {
    return `slide:${target.slideOverrideIndex}`;
  }
  if (target.insertAboveIndex !== undefined) {
    return `above:${target.insertAboveIndex}`;
  }
  return `song:${target.song}`;
}

export type FontFixContext = {
  document: LyricsDocument;
  renderedLines: ParsedLine[];
  presetBySong: Map<number, string | null>;
  songsWithOwnSettings: Set<number>;
};

/**
 * One SettingsFix per line to change (a song's settings line, or a slide
 * override), setting every size of `sizes` that goes there.
 */
export function fontFixes(
  context: FontFixContext,
  sizes: Array<{ target: FontTarget; size: number }>,
): Map<string, SettingsFix> {
  const byLocation = new Map<string, typeof sizes>();
  for (const item of sizes) {
    const location = locationOf(item.target);
    byLocation.set(location, [...(byLocation.get(location) ?? []), item]);
  }

  const fixes = new Map<string, SettingsFix>();
  for (const [location, items] of byLocation) {
    const change = (json: Record<string, any>) => {
      for (const { target, size } of items) setPath(json, target.setting, size);
    };
    const { target } = items[0];
    fixes.set(
      location,
      target.slideOverrideIndex !== undefined
        ? slideOverrideFix({
            document: context.document,
            line: context.renderedLines[target.slideOverrideIndex],
            change,
          })
        : target.insertAboveIndex !== undefined
          ? newSlideOverrideFix({
              document: context.document,
              line: context.renderedLines[target.insertAboveIndex],
              change,
            })
          : songSettingsFix({
              document: context.document,
              song: context.document.songs[target.song - 1],
              preset: context.presetBySong.get(target.song),
              usesOwnSettings: context.songsWithOwnSettings.has(target.song),
              carryDeckSettings: true,
              change,
            }),
    );
  }
  return fixes;
}

/** The lyrics text with the given sizes written in, as `fix` tells an agent to. */
export function applyFontSizes(
  mainText: string,
  context: FontFixContext,
  sizes: Array<{ target: FontTarget; size: number }>,
): string {
  return editFontSizes(mainText, context, sizes).text;
}

/**
 * applyFontSizes, also giving for each line of the result the index of the
 * line of `mainText` it was (undefined for an inserted line). A new slide
 * override line is a rendered line, so it moves the rendered lines below it.
 */
export function editFontSizes(
  mainText: string,
  context: FontFixContext,
  sizes: Array<{ target: FontTarget; size: number }>,
): { text: string; originalIndex: Array<number | undefined> } {
  return editSettingsLines(mainText, [...fontFixes(context, sizes).values()]);
}

/**
 * The owner's rule: lower the size for the whole song, unless only one slide
 * of the song is too wide; then style that slide alone with a new slide
 * override line directly above its first lyric line. Applies to the targets
 * that would go to the song's settings line (no `slideOverrideIndex`), main
 * and secondary together. Falls back to the song's line when that line
 * cannot be placed safely: the slide's first line is not a lyric line of the
 * song, or it directly follows the song's `---- ` line (an override there is
 * the song's settings), or a slide override already sits above it.
 */
export function preferSlideLines(
  targets: FontTarget[],
  { plan, renderedLines }: { plan: SlidePlan; renderedLines: ParsedLine[] },
): FontTarget[] {
  const bySong = new Map<number, FontTarget[]>();
  for (const target of targets) {
    if (target.slideOverrideIndex !== undefined) continue;
    bySong.set(target.song, [...(bySong.get(target.song) ?? []), target]);
  }
  const above = new Map<number, number>();
  for (const [song, songTargets] of bySong) {
    const slides = new Set(songTargets.flatMap((target) => target.slides));
    if (slides.size !== 1) continue;
    const index = firstLyricIndex(plan, renderedLines, [...slides][0], song);
    if (index !== undefined) above.set(song, index);
  }
  return targets.map((target) =>
    target.slideOverrideIndex === undefined && above.has(target.song)
      ? { ...target, insertAboveIndex: above.get(target.song) }
      : target,
  );
}

/** The rendered index of a slide's first line, when a new slide override can go above it. */
function firstLyricIndex(
  plan: SlidePlan,
  renderedLines: ParsedLine[],
  slideIndex: number,
  song: number,
): number | undefined {
  const textboxes = plan.slides[slideIndex - 1]?.textboxes ?? [];
  if (textboxes.length === 0 || textboxes.some((box) => box.isCover)) {
    return undefined;
  }
  const index = Math.min(...textboxes.flatMap((box) => box.lineIndices));
  const line = renderedLines[index];
  const previous = renderedLines[index - 1];
  if (
    !Number.isFinite(index) ||
    line?.kind !== "lyric" ||
    line.songNumber !== song ||
    !previous ||
    previous.songNumber !== song ||
    previous.kind === "song" ||
    previous.jsonRole === "slide"
  ) {
    return undefined;
  }
  return index;
}

/**
 * The targets that still warn in a candidate layout: those whose own
 * warnings are still there, and every target of a song that has a warning the
 * original run did not have (a size change must not make other lines wrap).
 */
export function stillWarningTargets({
  targets,
  originalWarnings,
  candidateTargetKeys,
  candidateWarnings,
}: {
  targets: FontTarget[];
  /** Keys (`warningKey`) of the original run's TEXT_WRAP / TEXT_NEAR_BOUNDARY warnings. */
  originalWarnings: Set<string>;
  candidateTargetKeys: Set<string>;
  candidateWarnings: Array<{ key: string; song: number }>;
}): Set<string> {
  const songsWithNewWarnings = new Set(
    candidateWarnings
      .filter((warning) => !originalWarnings.has(warning.key))
      .map((warning) => warning.song),
  );
  return new Set(
    targets
      .filter(
        (target) =>
          candidateTargetKeys.has(target.key) ||
          songsWithNewWarnings.has(target.song),
      )
      .map((target) => target.key),
  );
}

export function warningKey(warning: DetectorWarning, song: number): string {
  return [
    warning.code,
    song,
    warning.contentType,
    warning.lineNumber,
    warning.slideIndex,
  ].join("|");
}

/**
 * Lowers every target one point at a time, all targets per round, until it
 * no longer warns or has gone `MAX_FONT_SIZE_DROP` points down. `measure`
 * lays the deck out with the given sizes and returns the keys of the targets
 * that still warn. A target that has cleared is kept at its size. When some
 * target finds no size, the found sizes are measured once more on their own,
 * which is what the fixes will write.
 */
export async function searchFitSizes(
  targets: FontTarget[],
  measure: (
    sizes: Array<{ target: FontTarget; size: number }>,
  ) => Promise<Set<string>>,
): Promise<Map<string, number | null>> {
  const fit = new Map<string, number | null>();
  const found = () =>
    targets
      .filter((target) => typeof fit.get(target.key) === "number")
      .map((target) => ({ target, size: fit.get(target.key) as number }));

  for (let drop = 1; drop <= MAX_FONT_SIZE_DROP; drop++) {
    const open = targets.filter(
      (target) => !fit.has(target.key) && target.currentSize - drop >= 1,
    );
    if (open.length === 0) break;
    const stillWarning = await measure([
      ...found(),
      ...open.map((target) => ({ target, size: target.currentSize - drop })),
    ]);
    for (const target of open) {
      if (!stillWarning.has(target.key)) {
        fit.set(target.key, target.currentSize - drop);
      }
    }
  }

  const missing = targets.filter((target) => !fit.has(target.key));
  if (missing.length > 0 && found().length > 0) {
    const stillWarning = await measure(found());
    for (const { target } of found()) {
      if (stillWarning.has(target.key)) fit.set(target.key, null);
    }
  }
  for (const target of missing) fit.set(target.key, null);
  return fit;
}

/** The report entries, with one shared fix per line to change. */
export function toFontSuggestions(
  context: FontFixContext,
  targets: FontTarget[],
  fit: Map<string, number | null>,
): FontSuggestion[] {
  const fitted = targets
    .filter((target) => typeof fit.get(target.key) === "number")
    .map((target) => ({ target, size: fit.get(target.key) as number }));
  const fixes = fontFixes(context, fitted);

  return targets.map((target) => {
    const fitSize = fit.get(target.key) ?? null;
    const fix = fixes.get(locationOf(target));
    return {
      song: target.song,
      file: target.file,
      setting: target.setting,
      scope:
        target.slideOverrideIndex === undefined &&
        target.insertAboveIndex === undefined
          ? "song"
          : "slide",
      ...(target.slideOverrideIndex === undefined
        ? {}
        : {
            slideOverrideLine:
              context.renderedLines[target.slideOverrideIndex].lineNumber,
          }),
      // With no size, the fix says to split the line: no line is placed.
      ...(target.insertAboveIndex === undefined || fitSize === null
        ? {}
        : {
            insertAboveLine:
              context.renderedLines[target.insertAboveIndex].lineNumber,
          }),
      currentSize: target.currentSize,
      fitSize,
      slides: target.slides,
      fix:
        fitSize !== null && fix
          ? fix.instructions.join(" ")
          : `No size down to ${Math.max(1, target.currentSize - MAX_FONT_SIZE_DROP)} clears these lines: split the line instead.`,
    };
  });
}
