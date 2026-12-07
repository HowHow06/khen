import type { LyricsDocument, ParsedLine } from "../../lib/lyrics/parse";
import type { SlidePlan } from "../../lib/utils/ppt-generator/slide-planner";
import {
  applySettingsFixes,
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
  /** Set when the lines are styled by a slide override: the line of that JSON. */
  slideOverrideLine?: number;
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
  /** Index among rendered lines of the slide override that styles the lines. */
  slideOverrideIndex?: number;
  currentSize: number;
  slides: number[];
  /** The warnings it was made from: main file line, file and slide. */
  warnings?: Array<{ mainLine: number; slide: number; code: string }>;
};

/** A warning as the detector returns it: `lineNumber` counts rendered lines. */
type DetectorWarning = Record<string, any>;

const CONTENT_ROLES = new Set(["normal", "skipped", "cover"]);

/**
 * Which slide override styles each line (by line index), following the
 * planner: an override waits for the next cover or lyric line and styles it
 * and the lines after it on the same slide, until any other line.
 * Mirrors SlidePlanner.advanceSlideOverride in lib/utils/ppt-generator/slide-planner.ts.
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
}: {
  plan: SlidePlan;
  document: LyricsDocument;
  /** Main lines the planner saw; index = line index in the plan. */
  renderedLines: ParsedLine[];
  warnings: DetectorWarning[];
  /** Songs that get no suggestion. */
  skipSongs?: Set<number>;
}): Map<string, FontTarget> {
  const overrides = slideOverrideByLine(plan);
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
  return target.slideOverrideIndex === undefined
    ? `song:${target.song}`
    : `slide:${target.slideOverrideIndex}`;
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
      target.slideOverrideIndex === undefined
        ? songSettingsFix({
            document: context.document,
            song: context.document.songs[target.song - 1],
            preset: context.presetBySong.get(target.song),
            usesOwnSettings: context.songsWithOwnSettings.has(target.song),
            carryDeckSettings: true,
            change,
          })
        : slideOverrideFix({
            document: context.document,
            line: context.renderedLines[target.slideOverrideIndex],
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
  return applySettingsFixes(mainText, [...fontFixes(context, sizes).values()]);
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
      ...(target.slideOverrideIndex === undefined
        ? {}
        : {
            slideOverrideLine:
              context.renderedLines[target.slideOverrideIndex].lineNumber,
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
