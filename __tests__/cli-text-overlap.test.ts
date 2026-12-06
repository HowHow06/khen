/**
 * @jest-environment node
 *
 * The geometry behind TEXT_OVERLAP: which rendered glyphs of two text boxes
 * count as overlapping, and how an overlap becomes a report warning. The
 * glyph rectangles come from Chromium in the real CLI (see
 * scripts/cli/text-overflow.ts); here they are written by hand.
 */

import {
  buildTextOverlapWarnings,
  findTextOverlaps,
  guardOverlapCheck,
  TEXT_OVERLAP_TOLERANCE_EM,
} from "../scripts/cli/text-overlap";
import type {
  InkGlyph,
  RenderedSlide,
  RenderedTextBox,
} from "../scripts/cli/text-overlap";
import { LineType } from "../lib/utils/ppt-generator/line-to-slide-mapper";
import type { LineToSlideMapping } from "../lib/utils/ppt-generator/line-to-slide-mapper";

const FONT = 50; // px

/** A glyph whose ink box starts at (x, y) and is `size` wide and tall. */
const glyph = (
  x: number,
  y: number,
  { size = FONT, fontSizePx = FONT, partIndex = 0 } = {},
): InkGlyph => ({
  x0: x,
  y0: y,
  x1: x + size,
  y1: y + size,
  fontSizePx,
  partIndex,
});

const box = (
  objectIndex: number,
  parts: string[],
  glyphs: InkGlyph[],
  wrappedParts: number[] = [],
): RenderedTextBox => ({ objectIndex, parts, glyphs, wrappedParts });

const slide = (
  slideIndex: number,
  boxes: RenderedTextBox[],
): RenderedSlide => ({
  slideIndex,
  boxes,
});

describe("findTextOverlaps", () => {
  it("reports two boxes whose glyphs interpenetrate", () => {
    const overlaps = findTextOverlaps([
      slide(1, [
        box(0, ["Title"], [glyph(100, 100)]),
        box(1, ["Subtitle"], [glyph(110, 120)]),
      ]),
    ]);

    expect(overlaps).toEqual([
      {
        slideIndex: 1,
        first: { objectIndex: 0, text: "Title", wrapped: false },
        second: { objectIndex: 1, text: "Subtitle", wrapped: false },
      },
    ]);
  });

  it("ignores glyphs that overlap by no more than the tolerance", () => {
    const tolerance = TEXT_OVERLAP_TOLERANCE_EM * FONT;
    const overlaps = findTextOverlaps([
      slide(1, [
        box(0, ["Title"], [glyph(100, 100)]),
        // The second glyph starts `tolerance` above the first one's bottom edge.
        box(1, ["Subtitle"], [glyph(100, 100 + FONT - tolerance)]),
      ]),
    ]);

    expect(overlaps).toEqual([]);
  });

  it("reports glyphs that overlap by just more than the tolerance", () => {
    const tolerance = TEXT_OVERLAP_TOLERANCE_EM * FONT;
    const overlaps = findTextOverlaps([
      slide(1, [
        box(0, ["Title"], [glyph(100, 100)]),
        box(1, ["Subtitle"], [glyph(100, 100 + FONT - tolerance - 1)]),
      ]),
    ]);

    expect(overlaps).toHaveLength(1);
  });

  it("needs the overlap on both axes, not only one", () => {
    const overlaps = findTextOverlaps([
      slide(1, [
        box(0, ["Title"], [glyph(100, 100)]),
        // Same rows, but side by side with a gap.
        box(1, ["Subtitle"], [glyph(100 + FONT + 2, 100)]),
      ]),
    ]);

    expect(overlaps).toEqual([]);
  });

  it("measures the tolerance against the smaller text", () => {
    // A 10px glyph sunk 3px into a 50px glyph: 3px is less than a tenth of
    // the large text but more than a tenth of the small one.
    const overlaps = findTextOverlaps([
      slide(1, [
        box(0, ["Title"], [glyph(100, 100)]),
        box(1, ["pinyin"], [glyph(120, 147, { size: 10, fontSizePx: 10 })]),
      ]),
    ]);

    expect(overlaps).toHaveLength(1);
  });

  it("never pairs glyphs of the same box", () => {
    const overlaps = findTextOverlaps([
      slide(1, [box(0, ["Tight"], [glyph(100, 100), glyph(110, 100)])]),
    ]);

    expect(overlaps).toEqual([]);
  });

  it("reports a pair of boxes once, naming the parts that overlap most", () => {
    const overlaps = findTextOverlaps([
      slide(3, [
        box(
          0,
          ["first line", "second line"],
          [glyph(100, 100), glyph(100, 200, { partIndex: 1 })],
        ),
        box(
          1,
          ["pinyin one", "pinyin two"],
          [
            glyph(100, 140), // sinks 10px into "first line"
            glyph(100, 220, { partIndex: 1 }), // sinks 30px into "second line"
          ],
        ),
      ]),
    ]);

    expect(overlaps).toEqual([
      {
        slideIndex: 3,
        first: { objectIndex: 0, text: "second line", wrapped: false },
        second: { objectIndex: 1, text: "pinyin two", wrapped: false },
      },
    ]);
  });

  it("says which of the two texts wrapped onto more lines than it has", () => {
    const overlaps = findTextOverlaps([
      slide(2, [
        box(0, ["神的爱"], [glyph(100, 100)]),
        box(1, ["a long translation"], [glyph(100, 120)], [0]),
      ]),
    ]);

    expect(overlaps).toEqual([
      {
        slideIndex: 2,
        first: { objectIndex: 0, text: "神的爱", wrapped: false },
        second: { objectIndex: 1, text: "a long translation", wrapped: true },
      },
    ]);
  });

  it("checks every pair of boxes on every slide", () => {
    const overlaps = findTextOverlaps([
      slide(1, [
        box(0, ["A"], [glyph(0, 0)]),
        box(1, ["B"], [glyph(0, 30)]),
        box(2, ["C"], [glyph(0, 60)]),
      ]),
      slide(2, [box(0, ["D"], [glyph(0, 0)]), box(1, ["E"], [glyph(0, 200)])]),
    ]);

    expect(
      overlaps.map(
        (overlap) =>
          `${overlap.slideIndex}:${overlap.first.text}-${overlap.second.text}`,
      ),
    ).toEqual(["1:A-B", "1:B-C"]);
  });
});

describe("buildTextOverlapWarnings", () => {
  const mapping = (
    lineNumber: number,
    slideIndex: number,
    lineType: LineType,
  ): LineToSlideMapping => ({
    lineNumber,
    slideIndex,
    slideId: `slide-${slideIndex}`,
    isSpecialLine: lineType !== LineType.NORMAL,
    lineType,
  });

  // Rendered lines, 0-based as the generator numbers them.
  const mainLines = [
    "---- 谁能使我与神的爱隔绝",
    "# 谁能使我与神的爱隔绝 ## Who Can Separate Us",
    "--- Verse",
    "谁能使我与神的爱隔绝",
    "***",
  ];
  const secondaryLines = [
    "---- shui neng shi wo yu shen de ai ge jue",
    "# shui neng shi wo yu shen de ai ge jue ## Who Can Separate Us",
    "--- Verse",
    "shui neng shi wo yu shen de ai ge jue",
    "***",
  ];
  const lineMappings = [
    mapping(0, 0, LineType.SECTION),
    mapping(1, 1, LineType.COVER),
    mapping(2, 2, LineType.SUBSECTION),
    mapping(3, 2, LineType.NORMAL),
  ];

  it("reports a cover overlap on the title line with a cover suggestion", () => {
    const warnings = buildTextOverlapWarnings({
      slides: [
        slide(1, [
          box(0, ["谁能使我与神的爱隔绝"], [glyph(100, 100)]),
          box(1, ["Who Can Separate Us"], [glyph(100, 120)]),
        ]),
      ],
      lineMappings,
      mainLines,
      secondaryLines,
    });

    expect(warnings).toEqual([
      {
        type: "warning",
        code: "TEXT_OVERLAP",
        message:
          'Line 2: on slide 1 the text "谁能使我与神的爱隔绝" overlaps the text "Who Can Separate Us".',
        lineNumber: 2,
        contentType: "main",
        slideIndex: 1,
        lineType: "cover",
        text: "谁能使我与神的爱隔绝",
        otherText: "Who Can Separate Us",
        suggestion: expect.stringContaining("\\n"),
      },
    ]);
    expect(warnings[0].suggestion).toContain("@khen-allow: TEXT_OVERLAP");
  });

  it("asks for a title split and a cover override together, with the song's preset", () => {
    const [warning] = buildTextOverlapWarnings({
      slides: [
        slide(1, [
          box(0, ["谁能使我与神的爱隔绝"], [glyph(100, 100)], [0]),
          box(1, ["Who Can Separate Us"], [glyph(100, 120)]),
        ]),
      ],
      lineMappings,
      mainLines,
      secondaryLines,
      presetIdBySlideIdx: ["liveChinesePreset", "liveChinesePreset"],
    });

    // Splitting alone does not help: with the preset's title sizes any
    // two-line main title reaches the secondary title.
    expect(warning.suggestion).toMatch(
      /`\\n`.* and add a song-level cover override/,
    );
    expect(warning.suggestion).toContain(
      '{"general":{"useMainSectionSettings":false,"presetChosen":"liveChinesePreset"},"cover":{"main":{"coverTitlePositionY":33,"coverTitleFontSize":75},"secondary":{"coverTitlePositionY":68}}}',
    );
  });

  it("reports a content overlap on the lyric line with a split suggestion", () => {
    const warnings = buildTextOverlapWarnings({
      slides: [
        slide(2, [
          box(0, ["谁能使我与神的爱隔绝"], [glyph(100, 100)]),
          box(1, ["shui neng shi wo yu shen de ai ge jue"], [glyph(100, 120)]),
        ]),
      ],
      lineMappings,
      mainLines,
      secondaryLines,
    });

    expect(warnings).toEqual([
      expect.objectContaining({
        code: "TEXT_OVERLAP",
        lineNumber: 4,
        contentType: "main",
        slideIndex: 2,
        lineType: "normal",
        suggestion: expect.stringContaining("two physical lines"),
      }),
    ]);
    expect(warnings[0].suggestion).not.toContain("coverTitlePositionY");
  });

  it("points at the secondary line when only the secondary text can be matched", () => {
    const warnings = buildTextOverlapWarnings({
      slides: [
        slide(2, [
          box(0, ["shui neng shi wo yu shen de ai ge jue"], [glyph(100, 100)]),
          box(1, ["some other text"], [glyph(100, 120)]),
        ]),
      ],
      lineMappings,
      mainLines,
      secondaryLines,
    });

    expect(warnings).toEqual([
      expect.objectContaining({ lineNumber: 4, contentType: "secondary" }),
    ]);
  });

  // A slide with a long lyric line that wraps (line 7, rendered index 6)
  // under a short one (line 6) and a translation for each.
  const contentMain = [
    ...mainLines,
    "--- Chorus",
    "神的爱",
    "谁能使我与神的爱隔绝无论是患难或是困苦",
  ];
  const contentSecondary = [
    ...secondaryLines,
    "--- Chorus",
    "The love of God is greater far than tongue or pen can ever tell",
    "shui neng shi wo yu shen de ai ge jue wu lun shi huan nan huo shi kun ku",
  ];
  const contentMappings = [
    ...lineMappings,
    mapping(5, 3, LineType.SUBSECTION),
    mapping(6, 3, LineType.NORMAL),
    mapping(7, 3, LineType.NORMAL),
  ];
  const build = (boxes: RenderedTextBox[]) =>
    buildTextOverlapWarnings({
      slides: [slide(3, boxes)],
      lineMappings: contentMappings,
      mainLines: contentMain,
      secondaryLines: contentSecondary,
    });

  it("attributes the overlap to the text that wrapped, not to the first box", () => {
    const warnings = build([
      box(0, ["神的爱"], [glyph(100, 100)]),
      box(
        1,
        ["The love of God is greater far than tongue or pen can ever tell"],
        [glyph(100, 120)],
        [0],
      ),
    ]);

    expect(warnings).toEqual([
      expect.objectContaining({
        lineNumber: 7,
        contentType: "secondary",
        text: "The love of God is greater far than tongue or pen can ever tell",
        otherText: "神的爱",
        suggestion: expect.stringContaining("secondary file"),
      }),
    ]);
  });

  it("reports one warning for a wrapped line that runs into several texts", () => {
    const long = "谁能使我与神的爱隔绝无论是患难或是困苦";
    const warnings = build([
      box(0, ["shen de ai"], [glyph(100, 50)]),
      box(1, [long], [glyph(100, 70), glyph(100, 150)], [0]),
      box(2, ["shui neng shi wo"], [glyph(100, 170)], [0]),
    ]);

    expect(warnings).toEqual([
      expect.objectContaining({
        lineNumber: 8,
        contentType: "main",
        text: long,
        message: `Line 8: on slide 3 the text "${long}" overlaps the text "shen de ai" and the text "shui neng shi wo".`,
      }),
    ]);
  });

  it("names a lyric line merged onto the previous line's slide", () => {
    // Line 8 (rendered 7) shares slide 3 with line 7 and is mapped "skipped".
    const warnings = buildTextOverlapWarnings({
      slides: [
        slide(3, [
          box(
            0,
            ["神的爱", "谁能使我与神的爱隔绝无论是患难或是困苦"],
            [glyph(100, 100, { partIndex: 1 })],
            [1],
          ),
          box(1, ["other"], [glyph(100, 120)]),
        ]),
      ],
      lineMappings: [
        ...lineMappings,
        mapping(5, 3, LineType.SUBSECTION),
        mapping(6, 3, LineType.NORMAL),
        mapping(7, 3, LineType.SKIPPED),
      ],
      mainLines: contentMain,
      secondaryLines: contentSecondary,
    });

    expect(warnings).toEqual([
      expect.objectContaining({ lineNumber: 8, contentType: "main" }),
    ]);
  });

  it("returns nothing when no text overlaps", () => {
    expect(
      buildTextOverlapWarnings({
        slides: [
          slide(1, [
            box(0, ["Title"], [glyph(100, 100)]),
            box(1, ["Subtitle"], [glyph(100, 300)]),
          ]),
        ],
        lineMappings,
        mainLines,
        secondaryLines,
      }),
    ).toEqual([]);
  });
});

describe("guardOverlapCheck", () => {
  it("passes the warnings of a check that succeeds through", async () => {
    const warning = { type: "warning", code: "TEXT_OVERLAP" };
    await expect(guardOverlapCheck(async () => [warning])).resolves.toEqual([
      warning,
    ]);
  });

  it("turns a check that throws into an info diagnostic saying why it was skipped", async () => {
    const result = await guardOverlapCheck(async () => {
      throw new Error("page crashed");
    });

    expect(result).toEqual([
      {
        type: "info",
        code: "TEXT_OVERLAP_SKIPPED",
        message: expect.stringContaining("page crashed"),
        suggestion: expect.any(String),
      },
    ]);
  });
});
