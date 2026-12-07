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
