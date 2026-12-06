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
};

export type RenderedSlide = {
  /** 1-based slide number. */
  slideIndex: number;
  boxes: RenderedTextBox[];
};

export type TextOverlap = {
  slideIndex: number;
  first: { objectIndex: number; text: string };
  second: { objectIndex: number; text: string };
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
          overlaps.push({
            slideIndex,
            first: {
              objectIndex: boxes[i].objectIndex,
              text: boxes[i].parts[deepest.a.partIndex]?.trim() ?? "",
            },
            second: {
              objectIndex: boxes[j].objectIndex,
              text: boxes[j].parts[deepest.b.partIndex]?.trim() ?? "",
            },
          });
        }
      }
    }
  }

  return overlaps;
}

const COVER_SUGGESTION =
  "Split the title with a literal `\\n` at a natural phrase boundary on the `# ` line, " +
  "or move the titles apart or shrink them with a song-level cover override on the song's JSON line " +
  "(cover.main.coverTitlePositionY, cover.main.coverTitleFontSize, cover.secondary.coverTitlePositionY, cover.secondary.coverTitleFontSize). " +
  "If the overlap is accepted, add `@khen-allow: TEXT_OVERLAP -- reason` below the song's title line.";

const CONTENT_SUGGESTION =
  "Split the lyric line into two physical lines so neither text wraps into the other. " +
  "If the overlap is accepted, add `@khen-allow: TEXT_OVERLAP -- reason` below the song's title line.";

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
 */
export function buildTextOverlapWarnings({
  slides,
  lineMappings,
  mainLines,
  secondaryLines,
}: {
  slides: RenderedSlide[];
  lineMappings: LineToSlideMapping[];
  mainLines: string[];
  secondaryLines: string[];
}): Array<Record<string, unknown>> {
  return findTextOverlaps(slides).flatMap((overlap) => {
    const slideMappings = lineMappings
      .filter(
        (mapping) =>
          mapping.slideIndex === overlap.slideIndex &&
          (mapping.lineType === LineType.COVER ||
            mapping.lineType === LineType.NORMAL),
      )
      .sort((a, b) => a.lineNumber - b.lineNumber);
    const coverMapping = slideMappings.find(
      (mapping) => mapping.lineType === LineType.COVER,
    );
    const source = coverMapping
      ? { mapping: coverMapping, contentType: "main" as const }
      : (findSourceLine(
          overlap.first.text,
          slideMappings,
          mainLines,
          secondaryLines,
        ) ??
        findSourceLine(
          overlap.second.text,
          slideMappings,
          mainLines,
          secondaryLines,
        ) ??
        (slideMappings[0]
          ? { mapping: slideMappings[0], contentType: "main" as const }
          : null));

    const lineNumber = source ? source.mapping.lineNumber + 1 : undefined;
    const where = `on slide ${overlap.slideIndex} the text "${overlap.first.text}" overlaps the text "${overlap.second.text}".`;

    return [
      {
        type: "warning",
        code: "TEXT_OVERLAP",
        message:
          lineNumber === undefined
            ? where.charAt(0).toUpperCase() + where.slice(1)
            : `Line ${lineNumber}: ${where}`,
        ...(lineNumber === undefined
          ? {}
          : { lineNumber, contentType: source!.contentType }),
        slideIndex: overlap.slideIndex,
        ...(source ? { lineType: source.mapping.lineType } : {}),
        text: overlap.first.text,
        otherText: overlap.second.text,
        suggestion: coverMapping ? COVER_SUGGESTION : CONTENT_SUGGESTION,
      },
    ];
  });
}
