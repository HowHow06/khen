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

  it("gives no badge to slides outside overflowSlideIndices without a TEXT_OVERLAP", () => {
    const badges = previewBadges({
      overflowSlideIndices: [],
      warnings: [warning("ENGLISH_SONG_CHINESE_PRESET", 1)],
      acknowledged: [],
    });
    expect(badges.size).toBe(0);
  });

  it("labels a slide with overlapping text OVERLAP, also when it is not in overflowSlideIndices", () => {
    const badges = previewBadges({
      overflowSlideIndices: [],
      warnings: [warning("TEXT_OVERLAP", 1)],
      acknowledged: [],
    });
    expect(Object.fromEntries(badges)).toEqual({ 1: "OVERLAP" });
  });

  it("shows one badge per slide: OVERLAP before WRAP before NEAR EDGE", () => {
    const badges = previewBadges({
      overflowSlideIndices: [2, 3, 4],
      warnings: [
        warning("TEXT_WRAP", 2),
        warning("TEXT_OVERLAP", 2),
        warning("TEXT_NEAR_BOUNDARY", 3),
        warning("TEXT_OVERLAP", 3),
        warning("TEXT_WRAP", 4),
      ],
      acknowledged: [],
    });
    expect(Object.fromEntries(badges)).toEqual({
      2: "OVERLAP",
      3: "OVERLAP",
      4: "WRAP",
    });
  });

  it("labels an acknowledged TEXT_OVERLAP as the other badges do: the badge shows what is on the slide", () => {
    const badges = previewBadges({
      overflowSlideIndices: [],
      warnings: [],
      acknowledged: [warning("TEXT_OVERLAP", 6)],
    });
    expect(Object.fromEntries(badges)).toEqual({ 6: "OVERLAP" });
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
