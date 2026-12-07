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

type Detector = NonNullable<WorkflowOptions["textOverflowDetector"]>;
type DetectorArgs = Parameters<Detector>[0];

const text = (...lines: string[]) => lines.join("\n");

/** A rendered line as drawn: a cover line without its `# `. */
const lineText = (line: string | undefined) =>
  line?.replace(/^#\s+/, "").trim();

/** Warns TEXT_WRAP for every line whose text is drawn larger than its limit. */
const sizeLimitDetector =
  (limits: Record<string, number>, calls: DetectorArgs[] = []): Detector =>
  async (args) => {
    calls.push(args);
    const warnings: Array<Record<string, unknown>> = [];
    args.previewConfig.slides.forEach((slide: any, slideIdx: number) => {
      for (const object of slide.objects ?? []) {
        for (const part of object.text ?? []) {
          const partText = (part.text ?? "").trim();
          const size = part.style?.fontSize ?? object.style?.fontSize;
          if (!(partText in limits) || !(size > limits[partText])) continue;
          const mapping = args.lineMappings.find(
            (item) =>
              item.slideIndex === slideIdx + 1 &&
              [args.mainLines, args.secondaryLines].some(
                (lines) => lineText(lines[item.lineNumber]) === partText,
              ),
          );
          if (!mapping) continue;
          warnings.push({
            type: "warning",
            code: "TEXT_WRAP",
            message: `Line ${mapping.lineNumber + 1} may wrap on slide ${slideIdx + 1}`,
            lineNumber: mapping.lineNumber + 1,
            contentType:
              lineText(args.mainLines[mapping.lineNumber]) === partText
                ? "main"
                : "secondary",
            slideIndex: slideIdx + 1,
            lineType: mapping.lineType,
          });
        }
      }
    });
    return {
      warnings,
      overflowSlideIndices: [
        ...new Set(warnings.map((warning) => warning.slideIndex as number)),
      ],
    };
  };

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

  it("gives the largest song-level size that clears the warning", async () => {
    const report = await analyze(SONG, {
      textOverflowDetector: sizeLimitDetector({ [LONG]: 54 }),
    });
    expect(report.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.text.fontSize",
        currentSize: 60,
        fitSize: 54,
        slides: [2],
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
        currentSize: 31,
        fitSize: 28,
        slides: [2],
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
        slideOverrideLine: 6,
        currentSize: 66,
        fitSize: 62,
        slides: [3],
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
