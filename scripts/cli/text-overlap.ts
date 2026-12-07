import type { LineToSlideMapping } from "../../lib/utils/ppt-generator/line-to-slide-mapper";
import { LineType } from "../../lib/utils/ppt-generator/line-to-slide-mapper";

/**
 * TEXT_OVERLAP: text of two different text boxes on one slide drawn over
 * each other. The browser part of the check (in text-overflow.ts) lays every
 * slide out and returns the ink rectangle of each glyph; this module decides
 * which of them overlap and turns that into report warnings.
 */

/** The ink rectangle of one rendered glyph, in px on the measurement slide. */
export type InkGlyph = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Font size of the glyph's text, in px. */
  fontSizePx: number;
  /** Index into the text box's `parts`. */
  partIndex: number;
};

export type RenderedTextBox = {
  /** Index of the text object in the slide's objects. */
  objectIndex: number;
  /** The text of each part of the box, as given to the generator. */
  parts: string[];
  glyphs: InkGlyph[];
  /** Parts that rendered on more lines than they have: they wrapped. */
  wrappedParts?: number[];
};

export type RenderedSlide = {
  /** 1-based slide number. */
  slideIndex: number;
  boxes: RenderedTextBox[];
};

type OverlapSide = {
  objectIndex: number;
  text: string;
  /** The part this text comes from wrapped onto more lines than it has. */
  wrapped: boolean;
};

export type TextOverlap = {
  slideIndex: number;
  first: OverlapSide;
  second: OverlapSide;
};

/**
 * How far two glyphs of different boxes may run into each other, as a
 * fraction of the smaller font size, before it counts as an overlap. The
 * overlap has to exceed it both across and down.
 *
 * Glyph rectangles are the tight ink bounds Chromium reports for each
 * character, so rectangles that merely touch are not yet a visible clash. A
 * tenth of an em absorbs the parts of a rectangle that hold no ink (the corner
 * beside a descender or an accent), the drop shadow every preset adds anyway,
 * and the small differences between Chromium's and PowerPoint's line layout.
 * Anything deeper puts one line of text inside the other.
 */
export const TEXT_OVERLAP_TOLERANCE_EM = 0.1;

const overlapArea = (a: InkGlyph, b: InkGlyph): number => {
  const tolerance =
    TEXT_OVERLAP_TOLERANCE_EM * Math.min(a.fontSizePx, b.fontSizePx);
  const width = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const height = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return width > tolerance && height > tolerance ? width * height : 0;
};

/** One entry per pair of boxes whose text overlaps, naming the parts that overlap most. */
export function findTextOverlaps(slides: RenderedSlide[]): TextOverlap[] {
  const overlaps: TextOverlap[] = [];

  for (const { slideIndex, boxes } of slides) {
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        let deepest: { area: number; a: InkGlyph; b: InkGlyph } | null = null;
        for (const a of boxes[i].glyphs) {
          for (const b of boxes[j].glyphs) {
            const area = overlapArea(a, b);
            if (area > 0 && (!deepest || area > deepest.area)) {
              deepest = { area, a, b };
            }
          }
        }
        if (deepest) {
          const side = (box: RenderedTextBox, glyph: InkGlyph) => ({
            objectIndex: box.objectIndex,
            text: box.parts[glyph.partIndex]?.trim() ?? "",
            wrapped: box.wrappedParts?.includes(glyph.partIndex) ?? false,
          });
          overlaps.push({
            slideIndex,
            first: side(boxes[i], deepest.a),
            second: side(boxes[j], deepest.b),
          });
        }
      }
    }
  }

  return overlaps;
}

const ALLOW_HINT =
  "If the overlap is accepted, add `@khen-allow: TEXT_OVERLAP -- reason` below the song's title line.";

/**
 * With the presets' title sizes and positions, any main title on two lines
 * reaches the secondary title, so a split alone does not fix a cover: the
 * titles also have to move apart. The override values are known to work for
 * a two-line title on the onsite presets.
 */
const coverSuggestion = (presetId: string) =>
  "Split the title with a literal `\\n` at a natural phrase boundary on the `# ` line " +
  "and add a song-level cover override that moves the titles apart, as a JSON line right after the `---- ` line, for example " +
  `{"general":{"useMainSectionSettings":false,"presetChosen":"${presetId}"},"cover":{"main":{"coverTitlePositionY":33,"coverTitleFontSize":75},"secondary":{"coverTitlePositionY":68}}} ` +
  '(song settings apply only when the deck settings on the first line set "useDifferentSettingForEachSection":true; ' +
  "tune cover.main.coverTitlePositionY/coverTitleFontSize and cover.secondary.coverTitlePositionY/coverTitleFontSize until the warning is gone). " +
  ALLOW_HINT;

const MAIN_CONTENT_SUGGESTION =
  "Split the lyric line into two physical lines so it no longer wraps into the text next to it. " +
  ALLOW_HINT;

const SECONDARY_CONTENT_SUGGESTION =
  "The secondary text (pinyin or translation) of this line wraps into the text next to it. " +
  "Shorten it, or split the line into two physical lines at the same place in the main file and, if there is one, the secondary file, so the two stay aligned. " +
  ALLOW_HINT;

const stripMarkers = (line: string) =>
  line
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^---+\s*/, "")
    .trim();

/**
 * The slide's line that holds `text`: an exact match first, then a line that
 * contains it. Secondary lines are only searched when they differ from main.
 */
function findSourceLine(
  text: string,
  mappings: LineToSlideMapping[],
  mainLines: string[],
  secondaryLines: string[],
): { mapping: LineToSlideMapping; contentType: "main" | "secondary" } | null {
  if (!text) return null;
  const candidates = mappings.flatMap((mapping) => {
    const main = mainLines[mapping.lineNumber]?.trim() ?? "";
    const secondary = secondaryLines[mapping.lineNumber]?.trim() ?? "";
    return [
      { mapping, contentType: "main" as const, line: main },
      ...(secondary && secondary !== main
        ? [{ mapping, contentType: "secondary" as const, line: secondary }]
        : []),
    ];
  });
  const found =
    candidates.find(
      ({ line }) => line === text || stripMarkers(line) === text,
    ) ?? candidates.find(({ line }) => line !== "" && line.includes(text));
  return found
    ? { mapping: found.mapping, contentType: found.contentType }
    : null;
}

/**
 * TEXT_OVERLAP warnings in the overflow detector's format: `lineNumber` is the
 * 1-based position among rendered lines, which the workflow translates to a
 * file line number.
 *
 * An overlap is attributed to the text that wrapped (it is the one to change);
 * when neither or both wrapped, the first text that maps to a source line is
 * used. There is one warning per slide and attributed line, naming every text
 * that line runs into.
 */
export function buildTextOverlapWarnings({
  slides,
  lineMappings,
  mainLines,
  secondaryLines,
  presetIdBySlideIdx = [],
}: {
  slides: RenderedSlide[];
  lineMappings: LineToSlideMapping[];
  mainLines: string[];
  secondaryLines: string[];
  /** The preset each slide (0-based) is laid out with, for the cover suggestion. */
  presetIdBySlideIdx?: Array<string | null | undefined>;
}): Array<Record<string, unknown>> {
  const warnings = new Map<string, Record<string, any>>();

  for (const overlap of findTextOverlaps(slides)) {
    const slideMappings = lineMappings
      .filter(
        (mapping) =>
          mapping.slideIndex === overlap.slideIndex &&
          (mapping.lineType === LineType.COVER ||
            mapping.lineType === LineType.NORMAL ||
            // A lyric line merged onto the previous line's slide.
            mapping.lineType === LineType.SKIPPED),
      )
      .sort((a, b) => a.lineNumber - b.lineNumber);
    const coverMapping = slideMappings.find(
      (mapping) => mapping.lineType === LineType.COVER,
    );
    const searchIn = coverMapping ? [coverMapping] : slideMappings;
    const sides =
      overlap.second.wrapped && !overlap.first.wrapped
        ? [overlap.second, overlap.first]
        : [overlap.first, overlap.second];

    let culprit = sides[0];
    let source: ReturnType<typeof findSourceLine> = null;
    for (const side of sides) {
      source = findSourceLine(side.text, searchIn, mainLines, secondaryLines);
      if (source) {
        culprit = side;
        break;
      }
    }
    if (!source && searchIn[0]) {
      source = { mapping: searchIn[0], contentType: "main" };
    }
    const other = culprit === sides[0] ? sides[1] : sides[0];

    const key = `${overlap.slideIndex}:${source?.contentType}:${source?.mapping.lineNumber}:${source ? "" : culprit.objectIndex}`;
    const existing = warnings.get(key);
    if (existing) {
      if (!existing.otherTexts.includes(other.text)) {
        existing.otherTexts.push(other.text);
      }
      continue;
    }

    const presetId =
      presetIdBySlideIdx[overlap.slideIndex - 1] ?? "onsiteChinesePreset";
    warnings.set(key, {
      type: "warning",
      code: "TEXT_OVERLAP",
      ...(source
        ? {
            lineNumber: source.mapping.lineNumber + 1,
            contentType: source.contentType,
          }
        : {}),
      slideIndex: overlap.slideIndex,
      ...(source ? { lineType: source.mapping.lineType } : {}),
      text: culprit.text,
      otherText: other.text,
      otherTexts: [other.text],
      suggestion: coverMapping
        ? coverSuggestion(presetId)
        : source?.contentType === "secondary"
          ? SECONDARY_CONTENT_SUGGESTION
          : MAIN_CONTENT_SUGGESTION,
    });
  }

  return Array.from(warnings.values()).map(({ otherTexts, ...warning }) => {
    const where = `on slide ${warning.slideIndex} the text "${warning.text}" overlaps ${otherTexts
      .map((text: string) => `the text "${text}"`)
      .join(" and ")}.`;
    return {
      type: warning.type,
      code: warning.code,
      message:
        warning.lineNumber === undefined
          ? where.charAt(0).toUpperCase() + where.slice(1)
          : `Line ${warning.lineNumber}: ${where}`,
      ...warning,
    };
  });
}

/**
 * Runs the overlap check so that a failure in it never costs the other
 * warnings: an error becomes an info diagnostic that says the check was
 * skipped and why.
 */
export async function guardOverlapCheck(
  run: () => Promise<Array<Record<string, unknown>>>,
): Promise<Array<Record<string, unknown>>> {
  try {
    return await run();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [
      {
        type: "info",
        code: "TEXT_OVERLAP_SKIPPED",
        message: `The TEXT_OVERLAP check was skipped because it failed: ${reason}. The other warnings are complete.`,
        suggestion:
          "Look for overlapping text in the preview grid, and report the error so the check can be fixed.",
      },
    ];
  }
}
