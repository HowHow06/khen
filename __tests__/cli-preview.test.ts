import {
  checkPreviewSlides,
  parseSlideList,
  previewBadges,
} from "../scripts/cli/preview";

const warning = (code: string, slideIndex: number) => ({
  type: "warning" as const,
  code,
  message: "",
  slideIndex,
  lineNumber: 4,
});

describe("previewBadges", () => {
  it("labels a slide that wraps WRAP and one that is only near the edge NEAR EDGE", () => {
    const badges = previewBadges({
      overflowSlideIndices: [2, 3, 5],
      warnings: [
        warning("TEXT_NEAR_BOUNDARY", 2),
        warning("TEXT_WRAP", 2),
        warning("TEXT_NEAR_BOUNDARY", 3),
      ],
      acknowledged: [warning("TEXT_WRAP", 5)],
    });
    expect(Object.fromEntries(badges)).toEqual({
      2: "WRAP",
      3: "NEAR EDGE",
      5: "WRAP",
    });
  });

  it("gives no badge to slides outside overflowSlideIndices", () => {
    const badges = previewBadges({
      overflowSlideIndices: [],
      warnings: [warning("TEXT_OVERLAP", 1)],
      acknowledged: [],
    });
    expect(badges.size).toBe(0);
  });

  it("falls back to WRAP for a flagged slide without a warning naming it", () => {
    const badges = previewBadges({
      overflowSlideIndices: [4],
      warnings: [],
      acknowledged: [],
    });
    expect(badges.get(4)).toBe("WRAP");
  });
});

describe("parseSlideList", () => {
  it("reads single slides and ranges, sorted and without repeats", () => {
    expect(parseSlideList("9,3,7-9")).toEqual([3, 7, 8, 9]);
    expect(parseSlideList(" 2 , 4-5 ")).toEqual([2, 4, 5]);
  });

  it.each(["", "3,", "a", "0", "3-1", "1.5", "2-"])("rejects %p", (value) => {
    expect(() => parseSlideList(value)).toThrow(/--preview-slides/);
  });
});

describe("checkPreviewSlides", () => {
  it("accepts slides that exist", () => {
    expect(() => checkPreviewSlides([1, 26], 26)).not.toThrow();
  });

  it("names the slides the deck does not have", () => {
    expect(() => checkPreviewSlides([3, 27, 30], 26)).toThrow(
      "--preview-slides: the deck has 26 slides; there is no slide 27, 30.",
    );
  });
});
