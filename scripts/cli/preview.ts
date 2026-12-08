import type { CliReport } from "./workflow";

export type PreviewBadge = "WRAP" | "NEAR EDGE";

/**
 * The badge of each slide in `overflowSlideIndices`: `WRAP` when text on it
 * wraps, `NEAR EDGE` when its text only comes near the edge of the content
 * area. Acknowledged warnings count: the badge shows what is on the slide.
 */
export function previewBadges(
  report: Pick<CliReport, "overflowSlideIndices" | "warnings" | "acknowledged">,
): Map<number, PreviewBadge> {
  const diagnostics = [...report.warnings, ...report.acknowledged];
  const onSlide = (code: string, slideIndex: number) =>
    diagnostics.some(
      (diagnostic) =>
        diagnostic.code === code && diagnostic.slideIndex === slideIndex,
    );

  return new Map(
    report.overflowSlideIndices.map((slideIndex) => [
      slideIndex,
      !onSlide("TEXT_WRAP", slideIndex) &&
      onSlide("TEXT_NEAR_BOUNDARY", slideIndex)
        ? "NEAR EDGE"
        : "WRAP",
    ]),
  );
}

const MAX_SLIDE_NUMBER = 9999;

/** `3,7-9` -> [3, 7, 8, 9]: 1-based slide numbers, as `slide` in warnings. */
export function parseSlideList(value: string): number[] {
  const slides = new Set<number>();
  for (const item of value.split(",")) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(item);
    const first = Number(match?.[1]);
    const last = match?.[2] === undefined ? first : Number(match[2]);
    if (!match || first < 1 || last < first || last > MAX_SLIDE_NUMBER) {
      throw new Error(
        `Invalid --preview-slides "${value}". Expected slide numbers and ranges, e.g. 3,7-9`,
      );
    }
    for (let slide = first; slide <= last; slide++) slides.add(slide);
  }
  return [...slides].sort((a, b) => a - b);
}

export function checkPreviewSlides(slides: number[], slideCount: number) {
  const missing = slides.filter((slide) => slide > slideCount);
  if (missing.length > 0) {
    throw new Error(
      `--preview-slides: the deck has ${slideCount} slides; there is no slide ${missing.join(", ")}.`,
    );
  }
}
