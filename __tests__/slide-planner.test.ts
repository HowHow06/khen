/**
 * @jest-environment node
 *
 * The slide planner, one behaviour at a time. Expected plans are written by
 * hand.
 *
 * Preset layouts used here:
 * - onsite Chinese: 2 textboxes x 1 line, secondary text on
 * - live Chinese:   1 textbox  x 1 line, secondary text on
 * - onsite English: 1 textbox  x 2 lines, secondary text off
 * All three number sections automatically and drop secondary words that
 * repeat the main line's words at the same position.
 */
import "@/lib/constant";
import { getRenderedLines, parseLyrics } from "@/lib/lyrics/parse";
import {
  liveChinesePreset,
  onsiteChinesePreset,
  onsiteEnglishPreset,
} from "@/lib/presets/ppt-generator";
import { PptSettingsStateType } from "@/lib/types";
import { mergeOverwritesFromLyrics } from "@/lib/utils/ppt-generator/settings-diff";
import { combineWithDefaultSettings } from "@/lib/utils/ppt-generator/settings-generator";
import {
  planSlides,
  SlidePlan,
} from "@/lib/utils/ppt-generator/slide-planner";

/** Plans `main` the way the web and CLI paths do: settings lines merged and removed. */
function plan(
  preset: PptSettingsStateType,
  main: string,
  secondary: string = main,
): SlidePlan {
  const settings = mergeOverwritesFromLyrics(
    combineWithDefaultSettings(preset),
    main,
  );
  const rendered = (text: string) => getRenderedLines(parseLyrics(text));
  return planSlides({
    lines: rendered(main),
    secondaryLines: rendered(secondary).map((line) => line.raw),
    settings,
  });
}

/** `[textboxNumber, main lines, secondary lines]` per textbox, joined with `|`. */
type Box = [number, string, string | null];

function slides(result: SlidePlan) {
  return result.slides.map((slide) => ({
    reason: slide.reason,
    section: slide.sectionTitle,
    boxes: slide.textboxes.map(
      (box): Box => [
        box.textboxNumber,
        box.mainLines.join("|"),
        box.secondaryLines?.join("|") ?? null,
      ],
    ),
  }));
}

/** `role@slideNumber` per line. */
function lines(result: SlidePlan) {
  return result.lines.map((line) => `${line.role}@${line.slideNumber}`);
}

describe("planSlides", () => {
  it("fills the textboxes of a slide in order, then starts a new slide", () => {
    const result = plan(
      onsiteChinesePreset,
      "---- Song\n一\n二\n三",
      "---- Song\nyi\ner\nsan",
    );
    expect(slides(result)).toEqual([
      {
        reason: "first-slide",
        section: "1. Song",
        boxes: [
          [1, "一", "yi"],
          [2, "二", "er"],
        ],
      },
      {
        reason: "previous-slide-ended",
        section: "1. Song",
        boxes: [[1, "三", "san"]],
      },
    ]);
    expect(lines(result)).toEqual([
      "section@0",
      "normal@1",
      "normal@1",
      "normal@2",
    ]);
  });

  it("puts lineCountPerTextbox lines in one textbox; the others are 'skipped'", () => {
    const result = plan(onsiteEnglishPreset, "---- Song\na\nb\nc\nd\ne");
    expect(slides(result).map((slide) => slide.boxes)).toEqual([
      [[1, "a|b", null]],
      [[1, "c|d", null]],
      [[1, "e", null]],
    ]);
    expect(lines(result)).toEqual([
      "section@0",
      "normal@1",
      "skipped@1",
      "normal@2",
      "skipped@2",
      "normal@3",
    ]);
  });

  it("gives a cover its own slide, with the secondary title after ##", () => {
    const result = plan(
      liveChinesePreset,
      "---- Song\n# 歌 ## Song\n一",
      "---- Song\n# Ge ## Song\nyi",
    );
    expect(slides(result)).toEqual([
      {
        reason: "cover",
        section: "1. Song",
        boxes: [[1, "歌", "Song"]],
      },
      {
        reason: "previous-slide-ended",
        section: "1. Song",
        boxes: [[1, "一", "yi"]],
      },
    ]);
    expect(result.slides[0].textboxes[0].isCover).toBe(true);
  });

  it("*** adds an empty slide with the empty-slide background; its line points at the empty slide", () => {
    const result = plan(
      onsiteChinesePreset,
      "---- Song\n一\n***\n二",
      "---- Song\nyi\n***\ner",
    );
    expect(slides(result)).toEqual([
      expect.objectContaining({ boxes: [[1, "一", "yi"]] }),
      expect.objectContaining({
        reason: "empty-slide-marker",
        boxes: [],
      }),
      expect.objectContaining({
        reason: "previous-slide-ended",
        boxes: [[1, "二", "er"]],
      }),
    ]);
    expect(result.slides.map((slide) => slide.background)).toEqual([
      { fill: "image", songNumber: null },
      { fill: "color", songNumber: null },
      { fill: "image", songNumber: null },
    ]);
    expect(lines(result)).toEqual([
      "section@0",
      "normal@1",
      "empty_slide@2",
      "normal@3",
    ]);
  });

  it("** ends the slide early, and does nothing at the start of a slide", () => {
    const result = plan(
      onsiteChinesePreset,
      "---- Song\n**\n一\n**\n二\n三",
      "---- Song\n**\nyi\n**\ner\nsan",
    );
    expect(slides(result).map((slide) => slide.boxes)).toEqual([
      [[1, "一", "yi"]],
      [
        [1, "二", "er"],
        [2, "三", "san"],
      ],
    ]);
    expect(lines(result)).toEqual([
      "section@0",
      "fill_slide@0",
      "normal@1",
      "fill_slide@1",
      "normal@2",
      "normal@2",
    ]);
  });

  it("numbers songs and sections, and starts a slide at each section", () => {
    const result = plan(
      onsiteChinesePreset,
      "---- Song\n--- Verse\n一\n--- Chorus\n二\n---- 5. Other\n--- Verse\n三",
      "---- Song\n--- Verse\nyi\n--- Chorus\ner\n---- 5. Other\n--- Verse\nsan",
    );
    expect(result.sections).toEqual([
      { kind: "song", title: "1. Song", slidesBefore: 0 },
      { kind: "section", title: "1.1 Verse", slidesBefore: 0 },
      { kind: "section", title: "1.2 Chorus", slidesBefore: 1 },
      { kind: "song", title: "5. Other", slidesBefore: 2 },
      { kind: "section", title: "5.1 Verse", slidesBefore: 2 },
    ]);
    expect(
      slides(result).map((slide) => [slide.section, slide.boxes]),
    ).toEqual([
      ["1.1 Verse", [[1, "一", "yi"]]],
      ["1.2 Chorus", [[1, "二", "er"]]],
      ["5.1 Verse", [[1, "三", "san"]]],
    ]);
    expect(result.songs).toEqual([
      { sectionName: "1. Song", startLineIndex: 0, endLineIndex: 4 },
      { sectionName: "5. Other", startLineIndex: 5, endLineIndex: 7 },
    ]);
  });

  it("starts a slide at the deck's first section too", () => {
    const result = plan(
      onsiteChinesePreset,
      "前奏\n--- Verse\n一",
      "qian zou\n--- Verse\nyi",
    );
    expect(slides(result)).toEqual([
      { reason: "first-slide", section: "", boxes: [[1, "前奏", "qian zou"]] },
      {
        reason: "previous-slide-ended",
        section: "0.1 Verse",
        boxes: [[1, "一", "yi"]],
      },
    ]);
  });

  it("ends the cover's slide in the deck's first section too", () => {
    const result = plan(
      onsiteChinesePreset,
      "一\n# 歌 ## S\n二",
      "yi\n# Ge ## S\ner",
    );
    expect(slides(result).map((slide) => [slide.reason, slide.boxes])).toEqual([
      ["first-slide", [[1, "一", "yi"]]],
      ["cover", [[1, "歌", "S"]]],
      ["previous-slide-ended", [[1, "二", "er"]]],
    ]);
  });

  it("does not draw a run on top of one a cover cut short", () => {
    const result = plan(onsiteEnglishPreset, "a\n# T ## T\nb\nc\nd");
    expect(slides(result).map((slide) => slide.boxes)).toEqual([
      [[1, "a", null]],
      [[1, "T", null]],
      [[1, "b|c", null]],
      [[1, "d", null]],
    ]);
  });

  it("metadata lines take no slot", () => {
    const result = plan(
      onsiteChinesePreset,
      "---- Song\n一\n@author: someone\n二",
      "---- Song\nyi\n@author: someone\ner",
    );
    expect(slides(result).map((slide) => slide.boxes)).toEqual([
      [
        [1, "一", "yi"],
        [2, "二", "er"],
      ],
    ]);
    expect(lines(result)[2]).toBe("metadata@1");
  });

  it("drops secondary words that repeat the main line at the same position", () => {
    const result = plan(
      liveChinesePreset,
      "---- Song\nHello world",
      "---- Song\nHello there",
    );
    expect(slides(result)[0].boxes).toEqual([[1, "Hello world", "there"]]);
  });

  it("pairs secondary lines by index, and a missing secondary line is empty", () => {
    const result = plan(
      liveChinesePreset,
      "---- Song\n一\n二",
      "---- Song\nyi",
    );
    expect(slides(result).map((slide) => slide.boxes)).toEqual([
      [[1, "一", "yi"]],
      [[1, "二", ""]],
    ]);
  });

  it("uses each song's own line and textbox counts", () => {
    const result = plan(
      onsiteChinesePreset,
      [
        '{"general":{"useDifferentSettingForEachSection":true}}',
        "---- A",
        '{"general":{"useMainSectionSettings":false,"textboxCountPerContentPerSlide":1,"lineCountPerTextbox":2}}',
        "一",
        "二",
        "三",
      ].join("\n"),
    );
    expect(
      slides(result).map((slide) => slide.boxes.map((box) => [box[0], box[1]])),
    ).toEqual([[[1, "一|二"]], [[1, "三"]]]);
  });

  describe("slide-scope overrides", () => {
    const fontSizes = (result: SlidePlan) =>
      result.slides.map((slide) =>
        slide.textboxes.map((box) => box.style.mainContent.text?.fontSize),
      );

    it("style every textbox of the next slide, then stop", () => {
      const base = combineWithDefaultSettings(onsiteChinesePreset).content.main
        .text?.fontSize;
      const result = plan(
        onsiteChinesePreset,
        [
          "---- Song",
          "一",
          "二",
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":30}}}}',
          "三",
          "四",
          "五",
        ].join("\n"),
      );
      expect(slides(result).map((slide) => slide.boxes.map((box) => box[1]))).toEqual([
        ["一", "二"],
        ["三", "四"],
        ["五"],
      ]);
      expect(fontSizes(result)).toEqual([[base, base], [30, 30], [base]]);
      expect(lines(result)[3]).toBe("slide_override@1");
    });

    it("records on each textbox it styles the line index of the override", () => {
      const result = plan(
        onsiteChinesePreset,
        [
          "---- Song", // 0
          "一", // 1
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":30}}}}', // 2
          "二", // 3
          "@author: x", // 4
          "三", // 5
          "四", // 6
        ].join("\n"),
      );
      expect(
        result.slides.map((slide) =>
          slide.textboxes.map((box) => box.slideOverrideLineIndex ?? null),
        ),
      ).toEqual([[null], [2, 2], [null]]);
    });

    it("records no override for lines after a slide override line with broken JSON", () => {
      const result = plan(
        onsiteChinesePreset,
        ["---- Song", "一", '{"$scope":"slide", broken}', "二", "三"].join("\n"),
      );
      expect(
        result.slides.map((slide) =>
          slide.textboxes.map((box) => box.slideOverrideLineIndex ?? null),
        ),
      ).toEqual([[null], [null, null]]);
    });

    it("QUIRK_OVERRIDE_MID_SLIDE (accepted): an override between two lines of a slide starts a new slide", () => {
      const result = plan(
        onsiteChinesePreset,
        [
          "---- Song",
          "一",
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":30}}}}',
          "二",
          "三",
        ].join("\n"),
      );
      expect(slides(result).map((slide) => slide.boxes.map((box) => box[1]))).toEqual([
        ["一"],
        ["二", "三"],
      ]);
    });

    it("an override with no lyric line after it in its song is dropped at the next song", () => {
      const result = plan(
        liveChinesePreset,
        [
          "---- A",
          "一",
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":52}}}}',
          "---- B",
          "# B ## B",
          "二",
        ].join("\n"),
      );
      expect(result.slides.map((slide) => slide.reason)).toEqual([
        "first-slide",
        "cover",
        "previous-slide-ended",
      ]);
      // 30: live Chinese's own size.
      expect(fontSizes(result)[1]).toEqual([30]);
      expect(fontSizes(result)[2]).toEqual([30]);
    });

    it("of two overrides in a row, only the second styles the slide: the first is dropped, not merged", () => {
      const base = combineWithDefaultSettings(onsiteChinesePreset).content.main
        .text?.fontSize;
      const result = plan(
        onsiteChinesePreset,
        [
          "---- Song",
          "一",
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":30}}}}',
          '{"$scope":"slide","general":{"lineCountPerTextbox":2}}',
          "二",
          "三",
          "四",
        ].join("\n"),
      );
      expect(slides(result).map((slide) => slide.boxes.map((box) => [box[0], box[1]]))).toEqual([
        [[1, "一"]],
        [[1, "二|三"], [2, "四"]],
      ]);
      expect(fontSizes(result)).toEqual([[base], [base, base]]);
    });

    it("a metadata line inside the override's slide does not end it", () => {
      const base = combineWithDefaultSettings(onsiteChinesePreset).content.main
        .text?.fontSize;
      const result = plan(
        onsiteChinesePreset,
        [
          "---- Song",
          "--- Verse", // a JSON line right below the song line would be the song's settings
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":52}}}}',
          "一",
          "@author: x",
          "二",
          "三",
        ].join("\n"),
      );
      expect(slides(result).map((slide) => slide.boxes.map((box) => box[1]))).toEqual([
        ["一", "二"],
        ["三"],
      ]);
      expect(fontSizes(result)).toEqual([[52, 52], [base]]);
    });

    it("an override that changes the line count lays out its whole slide with it", () => {
      // Onsite Chinese: 2 textboxes x 1 line. The override makes 2 x 3.
      const result = plan(
        onsiteChinesePreset,
        [
          "---- Song",
          "一",
          "二",
          "三",
          '{"$scope":"slide","general":{"lineCountPerTextbox":3}}',
          "四",
          "五",
          "@note: x",
          "六",
          "七",
          "**",
          "八",
          "九",
          "十",
        ].join("\n"),
      );
      expect(
        slides(result).map((slide) => slide.boxes.map((box) => [box[0], box[1]])),
      ).toEqual([
        [
          [1, "一"],
          [2, "二"],
        ],
        [[1, "三"]],
        [
          [1, "四|五|六"],
          [2, "七"],
        ],
        [
          [1, "八"],
          [2, "九"],
        ],
        [[1, "十"]],
      ]);
    });

    it("an override that shrinks the slide ends with its slide", () => {
      // Onsite English: 1 textbox x 2 lines. The override makes 1 x 1.
      const result = plan(
        onsiteEnglishPreset,
        [
          "---- Song",
          "a",
          '{"$scope":"slide","general":{"lineCountPerTextbox":1}}',
          "b",
          "c",
          "d",
          "e",
        ].join("\n"),
      );
      expect(slides(result).map((slide) => slide.boxes.map((box) => [box[0], box[1]]))).toEqual([
        [[1, "a"]],
        [[1, "b"]],
        [[1, "c|d"]],
        [[1, "e"]],
      ]);
    });
  });

  describe("other layout cases", () => {
    it("QUIRK_FINAL_NEWLINE (accepted): the empty last line takes a slot: a new empty slide at a slide start", () => {
      const result = plan(liveChinesePreset, "---- Song\n一\n");
      expect(slides(result).map((slide) => slide.boxes)).toEqual([
        [[1, "一", ""]],
        [[1, "", ""]],
      ]);
      expect(result.slides[1].background.fill).toBe("color");
    });

    it("QUIRK_FINAL_NEWLINE: ... otherwise an empty textbox on the current slide", () => {
      const result = plan(onsiteChinesePreset, "---- Song\n一\n", "---- Song\nyi\n");
      expect(slides(result).map((slide) => slide.boxes)).toEqual([
        [
          [1, "一", "yi"],
          [2, "", ""],
        ],
      ]);
    });

    it("a song starts on a new slide after lines above the first song", () => {
      const result = plan(
        onsiteChinesePreset,
        "前奏\n---- Song\n一",
        "qian zou\n---- Song\nyi",
      );
      expect(slides(result)).toEqual([
        {
          reason: "first-slide",
          section: "",
          boxes: [[1, "前奏", "qian zou"]],
        },
        {
          reason: "previous-slide-ended",
          section: "1. Song",
          boxes: [[1, "一", "yi"]],
        },
      ]);
      expect(result.sections[0].slidesBefore).toBe(1);
    });

    it("a metadata line above the first song does not put a lyric line on the cover slide", () => {
      const result = plan(
        onsiteChinesePreset,
        "@author: x\n---- Song\n# 歌 ## S\n一\n二",
        "@author: x\n---- Song\n# Ge ## S\nyi\ner",
      );
      expect(slides(result)).toEqual([
        {
          reason: "cover",
          section: "1. Song",
          boxes: [[1, "歌", "S"]],
        },
        {
          reason: "previous-slide-ended",
          section: "1. Song",
          boxes: [
            [1, "一", "yi"],
            [2, "二", "er"],
          ],
        },
      ]);
    });

    it("a cover after half a slide is drawn at textbox 1's position", () => {
      const result = plan(
        onsiteChinesePreset,
        "---- S\n--- V\n一\n# C ## C\n二",
        "---- S\n--- V\nyi\n# C ## C\ner",
      );
      expect(slides(result).map((slide) => slide.boxes)).toEqual([
        [[1, "一", "yi"]],
        [[1, "C", "C"]],
        [[1, "二", "er"]],
      ]);
    });

    it("a numbered section name ('--- 3. Verse') is kept as it is and does not change the song number", () => {
      const result = plan(
        onsiteChinesePreset,
        "---- A\n--- 3. Verse\n--- Chorus\n---- B\n--- Verse",
      );
      expect(result.sections.map((section) => section.title)).toEqual([
        "1. A",
        "3. Verse",
        "1.2 Chorus",
        "2. B",
        "2.1 Verse",
      ]);
    });

    it("a metadata line inside a textbox takes no slot: the textbox continues after it", () => {
      const result = plan(
        onsiteEnglishPreset,
        "---- Song\na\n@author: x\nb\nc\nd",
      );
      expect(slides(result).map((slide) => slide.boxes)).toEqual([
        [[1, "a|b", null]],
        [[1, "c|d", null]],
      ]);
      expect(result.slides[0].textboxes[0].lineIndices).toEqual([1, 3]);
      expect(lines(result)).toEqual([
        "section@0",
        "normal@1",
        "metadata@1",
        "skipped@1",
        "normal@2",
        "skipped@2",
      ]);
    });

    it("a metadata line after a full textbox is not taken into the run", () => {
      const result = plan(onsiteEnglishPreset, "---- Song\na\nb\n@author: x\nc");
      expect(slides(result).map((slide) => slide.boxes)).toEqual([
        [[1, "a|b", null]],
        [[1, "c", null]],
      ]);
      expect(lines(result)).toEqual([
        "section@0",
        "normal@1",
        "skipped@1",
        "metadata@1",
        "normal@2",
      ]);
    });

    it("a song with a different slide size starts on a new slide", () => {
      const result = plan(
        onsiteChinesePreset,
        [
          '{"general":{"useDifferentSettingForEachSection":true}}',
          "---- A",
          '{"general":{"useMainSectionSettings":false,"textboxCountPerContentPerSlide":2,"lineCountPerTextbox":1}}',
          "一",
          "二",
          "三",
          "---- B",
          '{"general":{"useMainSectionSettings":false,"textboxCountPerContentPerSlide":1,"lineCountPerTextbox":3}}',
          "四",
          "五",
          "六",
          "七",
        ].join("\n"),
      );
      expect(
        slides(result).map((slide) => [
          slide.section,
          slide.boxes.map((box) => [box[0], box[1]]),
        ]),
      ).toEqual([
        [
          "1. A",
          [
            [1, "一"],
            [2, "二"],
          ],
        ],
        ["1. A", [[1, "三"]]],
        ["2. B", [[1, "四|五|六"]]],
        ["2. B", [[1, "七"]]],
      ]);
    });
  });
});
