/**
 * @jest-environment node
 *
 * fontSuggestions: the largest font size at which a song's warned lines stop
 * warning, found by laying the deck out again. The browser detector is
 * replaced by a stub that warns while a text is drawn above a size limit, so
 * the tests check the search and where the size is written, and that the
 * suggested size, written into the file, clears the warning.
 */

import { mkdtemp, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import {
  analyzeWorkflow,
  checkWorkflow,
  summarizeReport,
} from "../scripts/cli/workflow";
import type { CliReport, WorkflowOptions } from "../scripts/cli/workflow";
import {
  applyFontSizes,
  editFontSizes,
  preferSlideLines,
  stillWarningTargets,
} from "../scripts/cli/font-fit";
import type { FontFixContext, FontTarget } from "../scripts/cli/font-fit";
import { getRenderedLines, parseLyrics } from "../lib/lyrics/parse";
import { applyFixText } from "./helpers/apply-fix";
import { sizeLimitDetector } from "./helpers/size-limit-detector";

type Detector = NonNullable<WorkflowOptions["textOverflowDetector"]>;
type DetectorArgs = Parameters<Detector>[0];

const text = (...lines: string[]) => lines.join("\n");

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(os.tmpdir(), "khen-font-fit-"));
});

async function analyze(
  content: string,
  overrides: Partial<WorkflowOptions> = {},
): Promise<CliReport> {
  const main = path.join(workDir, `main-${Math.random()}.txt`);
  await writeFile(main, content);
  return analyzeWorkflow({
    main,
    autoPinyin: false,
    output: workDir,
    sectionPresets: [],
    preset: "onsite-chinese",
    ...overrides,
  });
}

const LONG = "清晨的光照亮大地我心向祢";

/** One Chinese song without settings of its own; line 5 is the long line. */
const SONG = text(
  "---- 晨光之歌", // 1
  "# 晨光之歌", // 2
  "--- Verse", // 3
  "清晨的光", // 4
  LONG, // 5
  "***", // 6
);

/** SONG with LONG on two slides (onsite Chinese: two lines a slide). */
const TWO_SLIDES = text(
  "---- 晨光之歌", // 1
  "# 晨光之歌", // 2
  "--- Verse", // 3
  "清晨的光", // 4: slide 2
  LONG, // 5
  "照亮大地", // 6: slide 3
  LONG, // 7
  "***", // 8
);

describe("fontSuggestions", () => {
  it("is empty for check and for a run without warnings", async () => {
    const main = path.join(workDir, "song.txt");
    await writeFile(main, SONG);
    const checked = await checkWorkflow({
      main,
      autoPinyin: false,
      output: workDir,
      sectionPresets: [],
    });
    expect(checked.fontSuggestions).toEqual([]);
    const analyzed = await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({}),
    });
    expect(analyzed.fontSuggestions).toEqual([]);
    expect(summarizeReport(analyzed).fontSuggestions).toEqual([]);
  });

  it("gives the largest song-level size that clears the warning when two slides warn", async () => {
    const report = await analyze(TWO_SLIDES, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 54 }),
    });
    expect(report.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.text.fontSize",
        scope: "song",
        currentSize: 60,
        fitSize: 54,
        slides: [2, 3],
        fix: 'Make the line directly below "---- 晨光之歌" (line 1) this settings line, replacing the settings line there if there is one: {"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":54}}}}. If the first line of the file is not a settings line, add this as its first line: {"general":{"useDifferentSettingForEachSection":true}}.',
      },
    ]);
    expect(summarizeReport(report).fontSuggestions).toEqual(
      report.fontSuggestions,
    );
    expect(report.warnings[0].suggestion).toContain("fontSuggestions");
  });

  it("agrees with a re-run: the suggested size clears, one point more still warns", async () => {
    const detector = sizeLimitDetector({ [LONG]: 54 });
    const withSize = (size: number) =>
      text(
        '{"general":{"useDifferentSettingForEachSection":true}}',
        "---- 晨光之歌",
        `{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":${size}}}}}`,
        "# 晨光之歌",
        "--- Verse",
        "清晨的光",
        LONG,
        "***",
      );
    const fitted = await analyze(withSize(54), {
      textOverflowDetector: detector,
    });
    expect(fitted.warnings).toEqual([]);
    const tooBig = await analyze(withSize(55), {
      textOverflowDetector: detector,
    });
    expect(tooBig.warnings.map((warning) => warning.code)).toEqual([
      "TEXT_WRAP",
    ]);
    expect(tooBig.fontSuggestions).toEqual([
      expect.objectContaining({ currentSize: 55, fitSize: 54 }),
    ]);
  });

  it("starts from the size the song already sets", async () => {
    const report = await analyze(
      text(
        '{"general":{"useDifferentSettingForEachSection":true}}',
        "---- Harbor",
        '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"},"content":{"main":{"text":{"fontSize":40}}}}',
        "# Harbor",
        "--- Verse",
        "The harbor lights are shining tonight",
        "***",
      ),
      {
        textOverflowDetector: sizeLimitDetector({
          "The harbor lights are shining tonight": 37,
        }),
      },
    );
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ song: 1, currentSize: 40, fitSize: 37 }),
    ]);
  });

  it("suggests the secondary size for a pinyin line", async () => {
    const report = await analyze(SONG, {
      autoPinyin: true,
      textOverflowDetector: sizeLimitDetector({
        "qing chen de guang zhao liang da di wo xin xiang ni": 28,
      }),
    });
    expect(report.fontSuggestions).toEqual([
      {
        song: 1,
        file: "secondary",
        setting: "content.secondary.text.fontSize",
        scope: "slide",
        insertAboveLine: 4,
        currentSize: 31,
        fitSize: 28,
        slides: [2],
        fix: expect.any(String),
      },
    ]);
  });

  it("takes the smallest size over the warned lines of a song, and leaves other songs alone", async () => {
    const other = "主的慈爱比生命更美好";
    const report = await analyze(
      text(SONG, "---- 第二首", "# 第二首", "--- Verse", other, "***"),
      {
        textOverflowDetector: sizeLimitDetector({
          [LONG]: 56,
          清晨的光: 52,
          [other]: 58,
        }),
      },
    );
    expect(
      report.fontSuggestions.map(({ song, fitSize }) => ({ song, fitSize })),
    ).toEqual([
      { song: 1, fitSize: 52 },
      { song: 2, fitSize: 58 },
    ]);
  });

  it("is null when ten points down still warns", async () => {
    const report = await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 49 }),
    });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ currentSize: 60, fitSize: null }),
    ]);
    // The fix says to split the line: no slide override line is placed.
    expect(report.fontSuggestions[0].scope).toBe("slide");
    expect(report.fontSuggestions[0]).not.toHaveProperty("insertAboveLine");
  });

  it("measures candidates without the overlap check, in as many runs as points lowered", async () => {
    const calls: DetectorArgs[] = [];
    await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 57 }, calls),
    });
    expect(calls.map((call) => call.wrapOnly === true)).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  it("names the slide override line when the warned slide has its own size", async () => {
    const report = await analyze(
      text(
        "---- 晨光之歌", // 1
        "# 晨光之歌", // 2
        "--- Verse", // 3
        "清晨的光", // 4
        "照亮大地", // 5
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":66}}}}', // 6
        LONG, // 7
        "***", // 8
      ),
      { textOverflowDetector: sizeLimitDetector({ [LONG]: 62 }) },
    );
    expect(report.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.text.fontSize",
        scope: "slide",
        slideOverrideLine: 6,
        currentSize: 66,
        fitSize: 62,
        slides: [3],
        fix: expect.any(String),
      },
    ]);
  });

  it("names the slide override line for a line after a metadata line on the override's slide", async () => {
    // Onsite Chinese: 2 textboxes x 1 line. The metadata line does not end the
    // override's slide, so LONG is drawn with the override's size.
    const report = await analyze(
      text(
        "---- 晨光之歌", // 1
        "# 晨光之歌", // 2
        "--- Verse", // 3
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":66}}}}', // 4
        "清晨的光", // 5
        "@author: x", // 6
        LONG, // 7
        "***", // 8
      ),
      { textOverflowDetector: sizeLimitDetector({ [LONG]: 62 }) },
    );
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({
        setting: "content.main.text.fontSize",
        slideOverrideLine: 4,
        currentSize: 66,
        fitSize: 62,
      }),
    ]);
  });

  it("does not carry an override left waiting at a song line into the next song", async () => {
    const report = await analyze(
      text(
        "---- 晨光之歌", // 1
        "# 晨光之歌", // 2
        "--- Verse", // 3
        "清晨的光", // 4
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":66}}}}', // 5: styles nothing
        "---- 晚歌", // 6: no title or section line before the lyric
        LONG, // 7
        "***", // 8
      ),
      { textOverflowDetector: sizeLimitDetector({ [LONG]: 54 }) },
    );
    // One slide warns, but a slide override directly below "---- 晚歌" would
    // be the song's settings: the size goes on the song's line.
    expect(report.fontSuggestions).toEqual([
      {
        song: 2,
        file: "main",
        setting: "content.main.text.fontSize",
        scope: "song",
        currentSize: 60,
        fitSize: 54,
        slides: [3],
        fix: expect.any(String),
      },
    ]);
  });

  it("names textboxFontSize when the textbox has its own size", async () => {
    const report = await analyze(
      text(
        "---- 晨光之歌",
        "# 晨光之歌",
        "--- Verse",
        '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}',
        "清晨的光",
        LONG,
        "***",
      ),
      { textOverflowDetector: sizeLimitDetector({ [LONG]: 45 }) },
    );
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({
        setting: "content.main.textbox.textbox2.textboxFontSize",
        slideOverrideLine: 4,
        currentSize: 50,
        fitSize: 45,
      }),
    ]);
  });

  it("leaves out warnings accepted by @khen-allow", async () => {
    const report = await analyze(
      text(
        "---- 晨光之歌",
        "# 晨光之歌",
        "@khen-allow: TEXT_WRAP -- reads fine",
        "--- Verse",
        LONG,
        "***",
      ),
      { textOverflowDetector: sizeLimitDetector({ [LONG]: 50 }) },
    );
    expect(report.acknowledged).toHaveLength(1);
    expect(report.fontSuggestions).toEqual([]);
  });

  it("leaves out cover lines", async () => {
    const report = await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({ 晨光之歌: 20 }),
    });
    expect(report.warnings.length).toBeGreaterThan(0);
    expect(
      report.warnings.every((warning) => warning.lineType === "cover"),
    ).toBe(true);
    expect(report.fontSuggestions).toEqual([]);
  });
});

/** Applies every distinct fontSuggestions fix, in order, as written. */
const applySuggestions = (content: string, report: CliReport) =>
  report.fontSuggestions
    .filter((entry) => entry.fitSize !== null)
    .reduce((current, entry) => applyFixText(current, entry.fix), content);

const overflowCodes = (report: CliReport) =>
  report.warnings
    .filter((warning) => warning.code.startsWith("TEXT_"))
    .map((warning) => `${warning.code}:${warning.contentType}`);

describe("fontSuggestions fix", () => {
  const PINYIN = "qing chen de guang zhao liang da di wo xin xiang ni";

  it("is a text that, applied as written, clears the warnings, for each way a song can be set", async () => {
    const songLineCases = (
      label: string,
      body: string,
    ): Array<[string, string]> => [
      [`${label}: no settings lines`, body],
      [
        `${label}: a deck line without per-song settings`,
        text('{"general":{"presetChosen":"onsiteChinesePreset"}}', body),
      ],
      [
        `${label}: a song line that uses the deck settings`,
        text(
          '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}',
          body.replace(
            "---- 晨光之歌",
            '---- 晨光之歌\n{"general":{"useMainSectionSettings":true}}',
          ),
        ),
      ],
    ];
    const cases: Array<[string, string]> = [
      ...songLineCases("two slides", TWO_SLIDES),
      ...songLineCases("one slide", SONG),
      [
        "a slide override",
        text(
          "---- 晨光之歌",
          "# 晨光之歌",
          "--- Verse",
          "清晨的光",
          "照亮大地",
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":60}}}}',
          LONG,
          "***",
        ),
      ],
    ];
    const detector = sizeLimitDetector({ [LONG]: 54 });
    for (const [label, content] of cases) {
      const report = await analyze(content, { textOverflowDetector: detector });
      expect([label, report.fontSuggestions.length]).toEqual([label, 1]);
      const fixed = await analyze(applySuggestions(content, report), {
        textOverflowDetector: detector,
      });
      expect([label, fixed.errors, fixed.warnings]).toEqual([label, [], []]);
    }
  });

  it("gives the main and secondary sizes of a song one fix, which can be applied twice", async () => {
    const detector = sizeLimitDetector({ [LONG]: 54, [PINYIN]: 28 });
    const report = await analyze(SONG, {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(report.fontSuggestions.map((entry) => entry.file)).toEqual([
      "main",
      "secondary",
    ]);
    const [main, secondary] = report.fontSuggestions;
    expect(main.fix).toBe(secondary.fix);
    expect(main.fix).toBe(
      'Insert a new line directly above "清晨的光" (line 4) (skip this if the line directly above it is already this exact line), and leave the song\'s settings line unchanged: {"$scope":"slide","content":{"main":{"text":{"fontSize":54}},"secondary":{"text":{"fontSize":28}}}}.',
    );
    expect(applySuggestions(applySuggestions(SONG, report), report)).toBe(
      applySuggestions(SONG, report),
    );
    const fixed = await analyze(applySuggestions(SONG, report), {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(fixed.warnings).toEqual([]);
  });

  it("gives the main and secondary sizes of a song on two slides one song line", async () => {
    const detector = sizeLimitDetector({ [LONG]: 54, [PINYIN]: 28 });
    const report = await analyze(TWO_SLIDES, {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(
      report.fontSuggestions.map(({ file, scope }) => ({ file, scope })),
    ).toEqual([
      { file: "main", scope: "song" },
      { file: "secondary", scope: "song" },
    ]);
    const [main, secondary] = report.fontSuggestions;
    expect(main.fix).toBe(secondary.fix);
    expect(main.fix).toContain(
      '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":54}},"secondary":{"text":{"fontSize":28}}}}',
    );
    const fixed = await analyze(applySuggestions(TWO_SLIDES, report), {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(fixed.warnings).toEqual([]);
  });

  it("keeps the sizes the deck line sets for the rest of the song", async () => {
    const deck =
      '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":40}},"secondary":{"text":{"fontSize":20}}}}';
    const content = text(deck, SONG);
    // The pinyin fits at the deck's 20 and wraps at the preset's 31.
    const detector = sizeLimitDetector({ [LONG]: 38, [PINYIN]: 25 });
    const report = await analyze(content, {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ file: "main", currentSize: 40, fitSize: 38 }),
    ]);
    const fixed = await analyze(applySuggestions(content, report), {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(fixed.warnings).toEqual([]);
  });

  it("says split the line when nothing fits", async () => {
    const report = await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 40 }),
    });
    expect(report.fontSuggestions[0].fitSize).toBeNull();
    expect(report.fontSuggestions[0].fix).toContain("split the line");
    expect(report.warnings[0].suggestion).not.toContain("fontSuggestions");
  });

  it("names fontSuggestions in a warning's fix only when it has an entry", async () => {
    const report = await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 54, 晨光之歌: 20 }),
    });
    const fixOf = (lineType: string) =>
      report.warnings.find((warning) => warning.lineType === lineType)
        ?.suggestion;
    expect(fixOf("normal")).toBe(
      "Lower the font size of this slide only to 54 (the fix of the fontSuggestions entry for song 1 gives the exact line) or split the line into two lines; do not change the words. If the wrap is accepted, add `@khen-allow: TEXT_WRAP -- reason` below the song's title line.",
    );
    expect(fixOf("cover")).not.toContain("fontSuggestions");

    const twoSlides = await analyze(TWO_SLIDES, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 54 }),
    });
    expect(twoSlides.warnings[0].suggestion).toBe(
      "Lower the font size to 54 (the fix of the fontSuggestions entry for song 1 gives the exact line) or split the line into two lines; do not change the words. If the wrap is accepted, add `@khen-allow: TEXT_WRAP -- reason` below the song's title line.",
    );
  });

  it("is not given for a song whose fix is the English preset", async () => {
    const english = text(
      "---- Harbor",
      "# Harbor",
      "--- Verse",
      "The harbor lights are shining tonight",
      "***",
    );
    const detector = sizeLimitDetector({
      "The harbor lights are shining tonight": 50,
    });
    const report = await analyze(english, { textOverflowDetector: detector });
    expect(report.warnings.map((warning) => warning.code)).toEqual([
      "ENGLISH_SONG_CHINESE_PRESET",
      "TEXT_WRAP",
    ]);
    expect(report.fontSuggestions).toEqual([]);

    const accepted = await analyze(
      english.replace(
        "# Harbor",
        "# Harbor\n@khen-allow: ENGLISH_SONG_CHINESE_PRESET -- sung with the Chinese set",
      ),
      { textOverflowDetector: detector },
    );
    expect(accepted.fontSuggestions).toHaveLength(1);
  });

  it("becomes the info FONT_SUGGESTIONS_SKIPPED when the search fails", async () => {
    const warns = sizeLimitDetector({ [LONG]: 54 });
    const report = await analyze(SONG, {
      textOverflowDetector: async (args) => {
        if (args.wrapOnly) throw new Error("browser closed");
        return warns(args);
      },
    });
    expect(report.rendered).toBe(true);
    expect(report.fontSuggestions).toEqual([]);
    expect(report.info).toEqual([
      expect.objectContaining({
        code: "FONT_SUGGESTIONS_SKIPPED",
        message: expect.stringContaining("browser closed"),
      }),
    ]);
    expect(overflowCodes(report)).toEqual(["TEXT_WRAP:main"]);
  });
});

describe("fontSuggestions for one wide slide", () => {
  it("inserts a slide override above the slide's first lyric line and leaves the song line alone", async () => {
    const detector = sizeLimitDetector({ [LONG]: 54 });
    const report = await analyze(SONG, { textOverflowDetector: detector });
    expect(report.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.text.fontSize",
        scope: "slide",
        insertAboveLine: 4,
        currentSize: 60,
        fitSize: 54,
        slides: [2],
        fix: 'Insert a new line directly above "清晨的光" (line 4) (skip this if the line directly above it is already this exact line), and leave the song\'s settings line unchanged: {"$scope":"slide","content":{"main":{"text":{"fontSize":54}}}}.',
      },
    ]);

    const fixedText = applySuggestions(SONG, report);
    expect(fixedText).toBe(
      text(
        "---- 晨光之歌",
        "# 晨光之歌",
        "--- Verse",
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":54}}}}',
        "清晨的光",
        LONG,
        "***",
      ),
    );
    expect(applySuggestions(fixedText, report)).toBe(fixedText);
    const fixed = await analyze(fixedText, { textOverflowDetector: detector });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
    expect(fixed.summary.slideCount).toBe(report.summary.slideCount);
  });
});

describe("fontSuggestions, one wide slide among other fixes", () => {
  it("measures a song after an inserted slide override with its own lines", async () => {
    // The line inserted in song 1 moves every rendered line of song 2 down.
    const other = "主的慈爱比生命更美好";
    const content = text(
      SONG,
      "---- 第二首", // 7
      "# 第二首",
      "--- Verse",
      other, // 10: slide 5 (slide 3 is the empty slide of "***")
      "前我失丧",
      other, // 12: slide 6
      "今被寻回",
      "***",
    );
    const detector = sizeLimitDetector({ [LONG]: 54, [other]: 56 });
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(
      report.fontSuggestions.map(({ song, scope, fitSize, slides }) => ({
        song,
        scope,
        fitSize,
        slides,
      })),
    ).toEqual([
      { song: 1, scope: "slide", fitSize: 54, slides: [2] },
      { song: 2, scope: "song", fitSize: 56, slides: [5, 6] },
    ]);
    const fixed = await analyze(applySuggestions(content, report), {
      textOverflowDetector: detector,
    });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });

  it("inserts a line for the slide without an override and replaces the override of the other", async () => {
    const content = text(
      "---- 晨光之歌", // 1
      "# 晨光之歌", // 2
      "--- Verse", // 3
      "清晨的光", // 4: slide 2
      LONG, // 5
      '{"$scope":"slide","content":{"main":{"text":{"fontSize":66}}}}', // 6
      "照亮大地", // 7: slide 3
      LONG, // 8
      "***", // 9
    );
    const detector = sizeLimitDetector({ [LONG]: 57 });
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({
        scope: "slide",
        insertAboveLine: 4,
        currentSize: 60,
        fitSize: 57,
        slides: [2],
      }),
      expect.objectContaining({
        scope: "slide",
        slideOverrideLine: 6,
        currentSize: 66,
        fitSize: 57,
        slides: [3],
      }),
    ]);
    expect(report.fontSuggestions[1]).not.toHaveProperty("insertAboveLine");
    const fixedText = applySuggestions(content, report);
    expect(fixedText).toBe(
      text(
        "---- 晨光之歌",
        "# 晨光之歌",
        "--- Verse",
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":57}}}}',
        "清晨的光",
        LONG,
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":57}}}}',
        "照亮大地",
        LONG,
        "***",
      ),
    );
    const fixed = await analyze(fixedText, { textOverflowDetector: detector });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });

  it("writes a textbox's own size on the new slide override", async () => {
    const songLine =
      '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}';
    const content = text(
      '{"general":{"useDifferentSettingForEachSection":true}}',
      "---- 晨光之歌",
      songLine,
      "# 晨光之歌",
      "--- Verse",
      "清晨的光", // 6
      LONG,
      "***",
    );
    const detector = sizeLimitDetector({ [LONG]: 45 });
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(report.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.textbox.textbox2.textboxFontSize",
        scope: "slide",
        insertAboveLine: 6,
        currentSize: 50,
        fitSize: 45,
        slides: [2],
        fix: 'Insert a new line directly above "清晨的光" (line 6) (skip this if the line directly above it is already this exact line), and leave the song\'s settings line unchanged: {"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":45}}}}}.',
      },
    ]);
    const fixedText = applySuggestions(content, report);
    expect(fixedText.split("\n")[2]).toBe(songLine);
    const fixed = await analyze(fixedText, { textOverflowDetector: detector });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });

  it("stays on the song line with a --secondary file, which would have to mirror a new slide override", async () => {
    const secondary = path.join(workDir, "secondary.txt");
    await writeFile(
      secondary,
      text(
        "---- 晨光之歌",
        "# 晨光之歌",
        "--- Verse",
        "Morning light",
        "The light of morning shines",
        "***",
      ),
    );
    const detector = sizeLimitDetector({ [LONG]: 54 });
    const report = await analyze(SONG, {
      secondary,
      textOverflowDetector: detector,
    });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ scope: "song", fitSize: 54, slides: [2] }),
    ]);
    expect(report.fontSuggestions[0]).not.toHaveProperty("insertAboveLine");
    const fixed = await analyze(applySuggestions(SONG, report), {
      secondary,
      textOverflowDetector: detector,
    });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });
});

describe("a new slide override", () => {
  /** The font size each given text is drawn with on a slide (1-based). */
  const sizesOn = (args: DetectorArgs, slide: number) =>
    Object.fromEntries(
      (args.previewConfig as any).slides[slide - 1].objects.flatMap(
        (object: any) =>
          (object.text ?? [])
            .filter((part: any) => (part.text ?? "").trim() !== "")
            .map((part: any) => [
              part.text.trim(),
              part.style?.fontSize ?? object.style?.fontSize,
            ]),
      ),
    );

  it("styles its slide only, not the slide before or after", async () => {
    const content = text(
      "---- 晨光之歌",
      "# 晨光之歌",
      "--- Verse",
      "第一行", // slide 2
      "第二行",
      "清晨的光", // slide 3
      LONG,
      "照亮大地", // slide 4
      "第六行",
      "***",
    );
    const calls: DetectorArgs[] = [];
    const detector = sizeLimitDetector({ [LONG]: 54 }, calls);
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ scope: "slide", insertAboveLine: 6 }),
    ]);
    calls.length = 0;
    const fixed = await analyze(applySuggestions(content, report), {
      textOverflowDetector: detector,
    });
    expect(fixed.warnings).toEqual([]);
    expect([2, 3, 4].map((slide) => sizesOn(calls[0], slide))).toEqual([
      { 第一行: 60, 第二行: 60 },
      { 清晨的光: 54, [LONG]: 54 },
      { 照亮大地: 60, 第六行: 60 },
    ]);
  });
});

describe("applyFontSizes", () => {
  const contextOf = (content: string): FontFixContext => {
    const document = parseLyrics(content);
    return {
      document,
      renderedLines: getRenderedLines(document),
      presetBySong: new Map(
        document.songs.map((song) => [song.number, "onsiteChinesePreset"]),
      ),
      songsWithOwnSettings: new Set(),
    };
  };
  const target = (song: number, extra: Partial<FontTarget>): FontTarget => ({
    key: String(song),
    song,
    file: "main",
    setting: "content.main.text.fontSize",
    currentSize: 60,
    slides: [],
    ...extra,
  });

  it("puts a song line, an inserted slide override and a replaced one each on its own line", () => {
    const content = text(
      "---- 甲", // 0
      "# 甲",
      "--- Verse",
      "第一行",
      "***",
      "---- 乙", // 5
      "# 乙",
      "--- Verse",
      "清晨的光", // 8
      LONG,
      "***",
      "---- 丙", // 11
      "# 丙",
      "--- Verse",
      '{"$scope":"slide","content":{"main":{"text":{"fontSize":66}}}}', // 14
      "照亮大地",
      "***",
    );
    const sizes = [
      { target: target(1, {}), size: 50 },
      { target: target(2, { insertAboveIndex: 8 }), size: 51 },
      { target: target(3, { slideOverrideIndex: 14 }), size: 52 },
    ];
    const edited = editFontSizes(content, contextOf(content), sizes);
    expect(edited.text).toBe(
      text(
        '{"general":{"useDifferentSettingForEachSection":true}}',
        "---- 甲",
        '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":50}}}}',
        "# 甲",
        "--- Verse",
        "第一行",
        "***",
        "---- 乙",
        "# 乙",
        "--- Verse",
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":51}}}}',
        "清晨的光",
        LONG,
        "***",
        "---- 丙",
        "# 丙",
        "--- Verse",
        '{"$scope":"slide","content":{"main":{"text":{"fontSize":52}}}}',
        "照亮大地",
        "***",
      ),
    );
    expect(edited.originalIndex).toEqual([
      undefined,
      0,
      undefined,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      undefined,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
    ]);
    expect(applyFontSizes(content, contextOf(content), sizes)).toBe(
      edited.text,
    );
  });

  it("gives an inserted line the file's CRLF, also above a last line without one", () => {
    const content = "---- 乙\r\n# 乙\r\n--- Verse\r\n清晨的光";
    expect(
      applyFontSizes(content, contextOf(content), [
        { target: target(1, { insertAboveIndex: 3 }), size: 51 },
      ]),
    ).toBe(
      '---- 乙\r\n# 乙\r\n--- Verse\r\n{"$scope":"slide","content":{"main":{"text":{"fontSize":51}}}}\r\n清晨的光',
    );
  });
});

describe("preferSlideLines", () => {
  const content = text(
    "---- 甲", // 0
    "# 甲",
    "--- Verse",
    "第一行", // 3
    "第二行", // 4
    "---- 乙", // 5
    "第三行", // 6
    "@author: x", // 7
    "第四行", // 8
    "***",
  );
  const renderedLines = getRenderedLines(parseLyrics(content));
  const planOf = (lineIndices: number[][]) =>
    ({
      slides: lineIndices.map((indices) => ({
        textboxes: [{ isCover: false, lineIndices: indices }],
      })),
    }) as any;
  const target = (song: number, slides: number[]): FontTarget => ({
    key: `${song}`,
    song,
    file: "main",
    setting: "content.main.text.fontSize",
    currentSize: 60,
    slides,
  });

  it("goes above the slide's first line when that is a lyric line of the song", () => {
    const [placed] = preferSlideLines([target(1, [1])], {
      plan: planOf([[4, 3]]),
      renderedLines,
    });
    expect(placed.insertAboveIndex).toBe(3);
  });

  it("stays on the song line when the slide's first line is not a lyric line of the song", () => {
    for (const [song, indices] of [
      [1, [4, 6]], // ends in song 2: fine, its first line is song 1's
      [2, [4, 6]], // starts in song 1
      [2, [7, 8]], // starts with a metadata line
      [2, [6]], // directly below "---- 乙"
    ] as Array<[number, number[]]>) {
      const [placed] = preferSlideLines([target(song, [1])], {
        plan: planOf([indices]),
        renderedLines,
      });
      expect([song, indices, placed.insertAboveIndex]).toEqual([
        song,
        indices,
        song === 1 ? 4 : undefined,
      ]);
    }
  });

  it("stays on the song line for two slides, and leaves a slide override's target alone", () => {
    const placed = preferSlideLines(
      [target(1, [1, 2]), { ...target(2, [3]), slideOverrideIndex: 5 }],
      { plan: planOf([[3], [4], [6]]), renderedLines },
    );
    expect(placed.map((item) => item.insertAboveIndex)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("stillWarningTargets", () => {
  const target = (key: string, song: number) => ({
    key,
    song,
    file: "main" as const,
    setting: "content.main.text.fontSize",
    currentSize: 60,
    slides: [2],
  });

  it("keeps a target open while its own key warns, or while its song has a warning the original run did not have", () => {
    const targets = [
      target("1|main", 1),
      target("2|main", 2),
      target("3|main", 3),
    ];
    const open = stillWarningTargets({
      targets,
      originalWarnings: new Set(["TEXT_WRAP|3|secondary|9|4"]),
      candidateTargetKeys: new Set(["1|main"]),
      candidateWarnings: [
        { key: "TEXT_WRAP|2|secondary|5|3", song: 2 },
        { key: "TEXT_WRAP|3|secondary|9|4", song: 3 },
      ],
    });
    expect([...open].sort()).toEqual(["1|main", "2|main"]);
  });
});

/** The background each slide is drawn with: its own, or its master's. */
function slideBackgrounds(args: DetectorArgs): string[] {
  const config = args.previewConfig as any;
  return config.slides.map((slide: any) => {
    const master = slide.masterName
      ? config.masterSlides[slide.masterName]
      : undefined;
    const image = slide.backgroundImage ?? master?.backgroundImage;
    return JSON.stringify({
      color: slide.backgroundColor ?? master?.backgroundColor ?? null,
      image: image ? JSON.stringify(image).slice(0, 80) : null,
    });
  });
}

describe("fix anchors", () => {
  const AWESOME = "How awesome You are our mighty King";

  it("names which of two identical lyric lines a slide override sits above", async () => {
    const content = text(
      '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}',
      "---- 主祢真伟大 How Awesome You Are",
      "# 主祢真伟大 ## How Awesome You Are",
      "--- Chorus",
      '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":40}}}}}',
      "主祢真伟大",
      AWESOME,
      '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":38}}}}}',
      "主祢真伟大",
      AWESOME,
      "***",
    );
    const detector = sizeLimitDetector({ [AWESOME]: 36 });
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(report.fontSuggestions.map((entry) => entry.fitSize)).toEqual([
      36, 36,
    ]);
    expect(report.fontSuggestions[0].fix).toContain(
      'Replace the slide override line directly above the 1st line "主祢真伟大" (line 5) with: ',
    );
    expect(report.fontSuggestions[1].fix).toContain(
      'Replace the slide override line directly above the 2nd line "主祢真伟大" (line 8) with: ',
    );
    const fixed = await analyze(applySuggestions(content, report), {
      textOverflowDetector: detector,
    });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });

  it("names which of two songs with the same title it means", async () => {
    // The long line on two slides, so the size goes on the song's line.
    const song = (line: string) =>
      text(
        "---- 同名 Same",
        "# 同名 ## Same",
        "--- Verse",
        line,
        "前我失丧",
        line,
        "今被寻回",
        "***",
      );
    const first = "奇异恩典何等甘甜我罪已得赦免";
    const second = "奇异恩典何等甘甜我罪已得赦免主恩";
    const content = text(song(first), song(second));
    const detector = sizeLimitDetector({ [first]: 56, [second]: 52 });
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(report.fontSuggestions.map((entry) => entry.fitSize)).toEqual([
      56, 52,
    ]);
    expect(report.fontSuggestions[1].fix).toContain(
      'Make the line directly below the 2nd line "---- 同名 Same" (line 9) this settings line',
    );
    const fixed = await analyze(applySuggestions(content, report), {
      textOverflowDetector: detector,
    });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });

  it("names which of two identical lyric lines a new slide override goes above", async () => {
    const song = (title: string, line: string) =>
      text(
        `---- ${title}`,
        `# ${title}`,
        "--- Verse",
        "主祢真伟大",
        line,
        "***",
      );
    const wide = "奇异恩典何等甘甜我罪已得赦免主恩";
    const content = text(song("甲", "前我失丧"), song("乙", wide));
    const detector = sizeLimitDetector({ [wide]: 52 });
    const report = await analyze(content, { textOverflowDetector: detector });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({
        song: 2,
        scope: "slide",
        insertAboveLine: 10,
        fitSize: 52,
        fix: 'Insert a new line directly above the 2nd line "主祢真伟大" (line 10) (skip this if the line directly above it is already this exact line), and leave the song\'s settings line unchanged: {"$scope":"slide","content":{"main":{"text":{"fontSize":52}}}}.',
      }),
    ]);
    const fixed = await analyze(applySuggestions(content, report), {
      textOverflowDetector: detector,
    });
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
  });

  it.each([
    ["a new slide override", SONG, "slide"],
    ["a song line", TWO_SLIDES, "song"],
  ])("keeps CRLF line endings when %s is written", async (_, body, scope) => {
    const detector = sizeLimitDetector({ [LONG]: 54 });
    const crlf = body.split("\n").join("\r\n") + "\r\n";
    const report = await analyze(crlf, { textOverflowDetector: detector });
    expect(report.fontSuggestions.map((entry) => entry.scope)).toEqual([scope]);
    const fixedText = applySuggestions(crlf, report);
    expect(fixedText.split("\n").length).toBeGreaterThan(
      crlf.split("\n").length,
    );
    expect(
      fixedText
        .split("\n")
        .slice(0, -1)
        .every((line) => line.endsWith("\r")),
    ).toBe(true);
    const fixed = await analyze(fixedText, { textOverflowDetector: detector });
    expect(fixed.warnings).toEqual([]);
  });
});

describe("applyFixText", () => {
  it("refuses an anchor that names no occurrence when the text is not unique", () => {
    expect(() =>
      applyFixText(
        text("---- A", "# A", "---- A", "# A"),
        'Make the line directly below "---- A" (line 1) this settings line, replacing the settings line there if there is one: {"general":{}}.',
      ),
    ).toThrow(/ambiguous/);
  });
});

describe("deck background", () => {
  it("is not named on a new song line when the deck line sets none", async () => {
    const report = await analyze(
      text(
        '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"liveChinesePreset"}}',
        TWO_SLIDES,
      ),
      {
        preset: "live-chinese",
        autoPinyin: true,
        textOverflowDetector: sizeLimitDetector({
          "qing chen de guang zhao liang da di wo xin xiang ni": 17,
        }),
      },
    );
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({
        fitSize: 17,
        fix: 'Make the line directly below "---- 晨光之歌" (line 2) this settings line, replacing the settings line there if there is one: {"general":{"useMainSectionSettings":false,"presetChosen":"liveChinesePreset"},"content":{"secondary":{"text":{"fontSize":17}}}}.',
      }),
    ]);
  });

  const DECK_WITH_BACKGROUND =
    '{"general":{"presetChosen":"onsiteChinesePreset","mainBackgroundColor":"#203040","lineCountPerTextbox":1},"content":{"main":{"text":{"fontSize":40}},"secondary":{"text":{"fontSize":20}}}}';

  it("a new song line keeps every slide's background", async () => {
    const content = text(DECK_WITH_BACKGROUND, TWO_SLIDES);
    const calls: DetectorArgs[] = [];
    const detector = sizeLimitDetector({ [LONG]: 38 }, calls);
    const report = await analyze(content, {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ fitSize: 38 }),
    ]);
    // The deck line only gets per-song settings turned on; its sizes stay.
    expect(report.fontSuggestions[0].fix).toContain(
      'Replace the first line of the file with: {"general":{"presetChosen":"onsiteChinesePreset","mainBackgroundColor":"#203040","lineCountPerTextbox":1,"useDifferentSettingForEachSection":true},"content":{"main":{"text":{"fontSize":40}},"secondary":{"text":{"fontSize":20}}}}.',
    );
    const before = slideBackgrounds(calls[0]);
    calls.length = 0;
    const fixed = await analyze(applySuggestions(content, report), {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(fixed.warnings).toEqual([]);
    expect(slideBackgrounds(calls[0])).toEqual(before);
  });

  it("a new slide override keeps every slide's background", async () => {
    const content = text(DECK_WITH_BACKGROUND, SONG);
    const calls: DetectorArgs[] = [];
    const detector = sizeLimitDetector({ [LONG]: 38 }, calls);
    const report = await analyze(content, {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(report.fontSuggestions).toEqual([
      expect.objectContaining({ scope: "slide", fitSize: 38 }),
    ]);
    const before = slideBackgrounds(calls[0]);
    calls.length = 0;
    const fixedText = applySuggestions(content, report);
    // Neither the deck line nor a song line is written.
    expect(fixedText.split("\n")[0]).toBe(DECK_WITH_BACKGROUND);
    expect(fixedText.split("\n")[2]).toBe("# 晨光之歌");
    const fixed = await analyze(fixedText, {
      autoPinyin: true,
      textOverflowDetector: detector,
    });
    expect(fixed.warnings).toEqual([]);
    expect(slideBackgrounds(calls[0])).toEqual(before);
  });

  it("the English preset fix keeps a background the deck line sets", async () => {
    const english = text(
      "---- Harbor",
      "# Harbor",
      "--- Verse",
      "The harbor lights are shining",
      "***",
    );
    const content = text(DECK_WITH_BACKGROUND, english);
    const calls: DetectorArgs[] = [];
    const report = await analyze(content, {
      textOverflowDetector: sizeLimitDetector({}, calls),
    });
    const fix = report.warnings.find(
      (warning) => warning.code === "ENGLISH_SONG_CHINESE_PRESET",
    )!.suggestion!;
    expect(fix).toContain('"useMainBackgroundColor":true');
    const before = slideBackgrounds(calls[0]);
    calls.length = 0;
    const fixed = await analyze(applyFixText(content, fix), {
      textOverflowDetector: sizeLimitDetector({}, calls),
    });
    expect(fixed.sections[0].preset).toBe("onsiteEnglishPreset");
    expect(slideBackgrounds(calls[0])).toEqual(before);
  });
});
