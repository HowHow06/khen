/**
 * @jest-environment node
 *
 * The contract of the CLI workflow (check / analyze / generate) as seen by a
 * person or agent reading the report: what is reported, with which line
 * numbers, and when a deck is or is not written.
 *
 * The browser-based overflow detector is always replaced by a stub.
 */

import { mkdtemp, readdir, readFile, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import {
  analyzeWorkflow,
  checkWorkflow,
  generateWorkflow,
  summarizeReport,
} from "../scripts/cli/workflow";
import type { CliReport, WorkflowOptions } from "../scripts/cli/workflow";
import { buildTextOverlapWarnings } from "../scripts/cli/text-overlap";
import { applyFixText } from "./helpers/apply-fix";
import { sizeLimitDetector } from "./helpers/size-limit-detector";
import { buildVariantWorkflowOptions } from "../scripts/cli/batch";

type Detector = NonNullable<WorkflowOptions["textOverflowDetector"]>;
type DetectorArgs = Parameters<Detector>[0];

const DECK_JSON =
  '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}';
const ENGLISH_SONG_JSON =
  '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"}}';

const text = (...lines: string[]) => lines.join("\n");

const noOverflow: Detector = async () => ({
  warnings: [],
  overflowSlideIndices: [],
});

/** A stub that reports one TEXT_WRAP warning on the given rendered line. */
const wrapWarningOn =
  (renderedLineNumber: number, calls: DetectorArgs[] = []): Detector =>
  async (args) => {
    calls.push(args);
    return {
      overflowSlideIndices: [],
      warnings: [
        {
          type: "warning",
          code: "TEXT_WRAP",
          message: `Line ${renderedLineNumber} may wrap on slide 2`,
          lineNumber: renderedLineNumber,
          contentType: "main",
          slideIndex: 2,
        },
      ],
    };
  };

/** A stub for runs that must stop before slides are laid out. */
const mustNotRun: Detector = async () => {
  throw new Error("the overflow detector must not run for this input");
};

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-contract-"));
});

async function writeLyrics(content: string, name = "main.txt") {
  const filePath = path.join(workDir, name);
  await writeFile(filePath, content);
  return filePath;
}

async function options(
  content: string,
  overrides: Partial<WorkflowOptions> = {},
): Promise<WorkflowOptions> {
  return {
    main: await writeLyrics(content),
    autoPinyin: false,
    output: path.join(workDir, "out"),
    sectionPresets: [],
    textOverflowDetector: noOverflow,
    ...overrides,
  };
}

async function pptxFilesIn(dir: string) {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith(".pptx"));
  } catch {
    return [];
  }
}

const codes = (diagnostics: CliReport["errors"]) =>
  diagnostics.map((diagnostic) => diagnostic.code);

/** One English song, with deck and song settings lines above the lyrics. */
const HARBOR = text(
  DECK_JSON, // 1
  "---- Harbor", // 2
  ENGLISH_SONG_JSON, // 3
  "# Harbor", // 4
  "--- Verse", // 5
  "The harbor lights are shining", // 6
  "Guiding every sailor home", // 7
  "***", // 8
);
// Rendered (settings lines removed): 1 "---- Harbor", 2 "# Harbor",
// 3 "--- Verse", 4 "The harbor lights are shining", ...

/** The same song with an @khen-allow line for TEXT_WRAP. */
const HARBOR_ALLOWING_WRAP = text(
  DECK_JSON, // 1
  "---- Harbor", // 2
  ENGLISH_SONG_JSON, // 3
  "# Harbor", // 4
  "@khen-allow: TEXT_WRAP -- the long harbor line is fine", // 5
  "--- Verse", // 6
  "The harbor lights are shining", // 7 (rendered 4: settings and @khen-* lines are not rendered)
  "Guiding every sailor home", // 8
  "***", // 9
);

describe("checkWorkflow", () => {
  it("returns rendered: false and no slides for valid input", async () => {
    const report = await checkWorkflow(
      await options(HARBOR, { textOverflowDetector: mustNotRun }),
    );
    expect(report.rendered).toBe(false);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.summary.slideCount).toBe(0);
    expect(report.lineMappings).toEqual([]);
  });

  it("reports input errors with their line numbers without laying out slides", async () => {
    const report = await checkWorkflow(
      await options(text("---- A", "#Title", "--- V", "la", "***"), {
        textOverflowDetector: mustNotRun,
      }),
    );
    expect(report.rendered).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: "MARKER_MALFORMED",
        type: "error",
        lineNumber: 2,
        contentType: "main",
      }),
    ]);
    expect(report.sections).toEqual([
      expect.objectContaining({ index: 1, name: "A", slideIndices: [] }),
    ]);
  });

  it("reports preset null when neither the options nor the file choose one", async () => {
    // CliReport types section and input presets as `string | null`.
    const report = await checkWorkflow(
      await options(text("---- A", "# A", "--- V", "la", "***")),
    );
    expect(report.input.preset).toBeNull();
    expect(report.sections.map((section) => section.preset)).toEqual([null]);
  });

  it.each([
    ["an empty file", ""],
    ["a whitespace-only file", "  \n\n\t\n"],
  ])("reports NO_CONTENT for %s", async (_label, content) => {
    const report = await checkWorkflow(
      await options(content, { textOverflowDetector: mustNotRun }),
    );
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: "NO_CONTENT",
        type: "error",
        suggestion: expect.any(String),
      }),
    ]);
  });

  it("reports the first of two slide overrides in a row as SLIDE_OVERRIDE_UNUSED, with the merge as its fix", async () => {
    const report = await checkWorkflow(
      await options(
        text(
          "---- A", // 1
          "# A", // 2
          "--- V", // 3
          "一", // 4
          '{"$scope":"slide","content":{"main":{"text":{"fontSize":30}}}}', // 5
          '{"$scope":"slide","general":{"lineCountPerTextbox":2}}', // 6
          "二", // 7
          "***", // 8
        ),
        { textOverflowDetector: mustNotRun },
      ),
    );
    expect(summarizeReport(report).warnings).toEqual([
      expect.objectContaining({
        code: "SLIDE_OVERRIDE_UNUSED",
        line: 5,
        fix: "Merge the two slide overrides (lines 5 and 6) into one JSON line above the slide's first lyric line, or delete the one you do not want.",
      }),
    ]);
  });

  it("applies service conventions only when strict is set", async () => {
    const input = text("---- A", "# A", "la", "***");
    const loose = await checkWorkflow(await options(input));
    const strict = await checkWorkflow(await options(input, { strict: true }));
    expect(codes(loose.errors)).toEqual([]);
    expect(codes(strict.errors)).toEqual(["LYRIC_OUTSIDE_SECTION"]);
    expect(strict.input.strict).toBe(true);
  });
});

describe("analyzeWorkflow with input errors", () => {
  it("stops before laying out slides", async () => {
    const report = await analyzeWorkflow(
      await options(text("---- A", "#Title", "--- V", "la", "***"), {
        textOverflowDetector: mustNotRun,
      }),
    );
    expect(report.rendered).toBe(false);
    expect(report.summary.slideCount).toBe(0);
    expect(codes(report.errors)).toEqual(["MARKER_MALFORMED"]);
  });
});

describe("section presets in the report", () => {
  const LIVE_ENGLISH_SONG_JSON =
    '{"general":{"useMainSectionSettings":false,"presetChosen":"liveEnglishPreset"}}';

  const twoSongs = (deckJson: string) =>
    text(
      deckJson, // 1
      "---- 晨光之歌", // 2
      "# 晨光之歌", // 3
      "--- Verse", // 4
      "清晨的光", // 5
      "***", // 6
      "---- Harbor", // 7
      LIVE_ENGLISH_SONG_JSON, // 8
      "# Harbor", // 9
      "--- Verse", // 10
      "The harbor lights are shining", // 11
      "***", // 12
    );

  it("reports the preset from an inline song settings line", async () => {
    const report = await analyzeWorkflow(await options(twoSongs(DECK_JSON)));
    expect(report.errors).toEqual([]);
    expect(report.rendered).toBe(true);
    expect(
      report.sections.map(({ index, name, preset }) => ({
        index,
        name,
        preset,
      })),
    ).toEqual([
      { index: 1, name: "晨光之歌", preset: "onsiteChinesePreset" },
      { index: 2, name: "Harbor", preset: "liveEnglishPreset" },
    ]);
  });

  it("reports the same presets from checkWorkflow", async () => {
    const report = await checkWorkflow(await options(twoSongs(DECK_JSON)));
    expect(report.sections.map((section) => section.preset)).toEqual([
      "onsiteChinesePreset",
      "liveEnglishPreset",
    ]);
  });

  it("reports SONG_SETTINGS_IGNORED when the deck does not enable per-song settings", async () => {
    const report = await checkWorkflow(
      await options(
        twoSongs('{"general":{"presetChosen":"onsiteChinesePreset"}}'),
      ),
    );
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: "SONG_SETTINGS_IGNORED",
        type: "error",
        lineNumber: 8,
        contentType: "main",
      }),
    ]);
    // The song's own preset is not used, and the report says so.
    expect(report.sections[1].preset).toBe("onsiteChinesePreset");
  });
});

describe("song names in the report", () => {
  const UNNUMBERED_SONGS = text(
    '{"general":{"sectionsAutoNumbering":false}}',
    "---- 10000 Reasons",
    "# 10000 Reasons",
    "--- Verse",
    "Bless the Lord O my soul",
    "***",
    "---- Song*",
    "# Song",
    "--- Verse",
    "Worship His holy name",
    "***",
  );

  it("are the names from the file in check and analyze alike", async () => {
    const opts = await options(UNNUMBERED_SONGS, { preset: "onsite-english" });
    const names = (report: CliReport) =>
      report.sections.map((section) => section.name);

    expect(names(await checkWorkflow(opts))).toEqual([
      "10000 Reasons",
      "Song*",
    ]);
    expect(names(await analyzeWorkflow(opts))).toEqual([
      "10000 Reasons",
      "Song*",
    ]);
  });
});

describe("--section-preset selectors", () => {
  const REPEATED_NAMES = text(
    "---- Amazing Grace", // song 1
    "# Amazing Grace",
    "--- Verse",
    "Amazing grace how sweet the sound",
    "***",
    "---- Amazing Grace", // song 2
    "# Amazing Grace",
    "--- Verse",
    "Was blind but now I see",
    "***",
    "---- Harbor", // song 3
    "# Harbor",
    "--- Verse",
    "The harbor lights are shining",
    "***",
  );

  it("reports SECTION_PRESET_NO_MATCH for a selector that matches no song", async () => {
    const report = await checkWorkflow(
      await options(REPEATED_NAMES, {
        preset: "onsite-chinese",
        sectionPresets: ["River of Peace=onsite-english"],
      }),
    );
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: "SECTION_PRESET_NO_MATCH",
        type: "error",
      }),
    ]);
    expect(report.errors[0].suggestion).toContain(
      "1=Amazing Grace, 2=Amazing Grace, 3=Harbor",
    );
  });

  it("reports SECTION_PRESET_NO_MATCH for a song number that does not exist", async () => {
    const report = await checkWorkflow(
      await options(REPEATED_NAMES, {
        preset: "onsite-chinese",
        sectionPresets: ["4=onsite-english"],
      }),
    );
    expect(codes(report.errors)).toEqual(["SECTION_PRESET_NO_MATCH"]);
  });

  it("reports SECTION_PRESET_AMBIGUOUS for a name shared by two songs", async () => {
    const report = await checkWorkflow(
      await options(REPEATED_NAMES, {
        preset: "onsite-chinese",
        sectionPresets: ["Amazing Grace=onsite-english"],
      }),
    );
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: "SECTION_PRESET_AMBIGUOUS",
        type: "error",
      }),
    ]);
    expect(report.errors[0].message).toContain("songs 1, 2");
  });

  it("selects one of two songs with the same name by number", async () => {
    const report = await analyzeWorkflow(
      await options(REPEATED_NAMES, {
        preset: "onsite-chinese",
        sectionPresets: ["2=onsite-english"],
      }),
    );
    expect(report.errors).toEqual([]);
    expect(report.sections.map((section) => section.preset)).toEqual([
      "onsiteChinesePreset",
      "onsiteEnglishPreset",
      "onsiteChinesePreset",
    ]);
  });

  it("selects a song by name, ignoring case", async () => {
    const report = await checkWorkflow(
      await options(REPEATED_NAMES, {
        preset: "onsite-chinese",
        sectionPresets: ["harbor=live-english"],
      }),
    );
    expect(report.errors).toEqual([]);
    expect(report.sections[2].preset).toBe("liveEnglishPreset");
  });
});

describe("overflow warnings", () => {
  it("passes rendered lines, without settings lines, to the detector", async () => {
    const calls: DetectorArgs[] = [];
    await analyzeWorkflow(
      await options(HARBOR, { textOverflowDetector: wrapWarningOn(4, calls) }),
    );
    // Later calls measure candidate font sizes (wrapOnly) for fontSuggestions.
    expect(calls.filter((call) => !call.wrapOnly)).toHaveLength(1);
    expect(calls[0].mainLines).toEqual([
      "---- Harbor",
      "# Harbor",
      "--- Verse",
      "The harbor lights are shining",
      "Guiding every sailor home",
      "***",
    ]);
  });

  it("reports the warning with the line number in the original file", async () => {
    const report = await analyzeWorkflow(
      await options(HARBOR, { textOverflowDetector: wrapWarningOn(4) }),
    );
    expect(report.warnings).toEqual([
      expect.objectContaining({
        code: "TEXT_WRAP",
        type: "warning",
        lineNumber: 6,
        message: "Line 6 may wrap on slide 2",
        contentType: "main",
        slideIndex: 2,
      }),
    ]);
  });

  it("gives TEXT_WRAP and TEXT_NEAR_BOUNDARY a suggestion", async () => {
    const detector: Detector = async () => ({
      overflowSlideIndices: [],
      warnings: [
        {
          type: "warning",
          code: "TEXT_WRAP",
          message: "Line 4 may wrap on slide 2",
          lineNumber: 4,
          contentType: "main",
          slideIndex: 2,
        },
        {
          type: "warning",
          code: "TEXT_NEAR_BOUNDARY",
          message: "Line 5 may exceed the visible content boundary on slide 2",
          lineNumber: 5,
          contentType: "main",
          slideIndex: 2,
        },
      ],
    });
    const report = await analyzeWorkflow(
      await options(HARBOR, { textOverflowDetector: detector }),
    );
    expect(
      summarizeReport(report).warnings.map(({ code, fix }) => ({ code, fix })),
    ).toEqual([
      {
        code: "TEXT_WRAP",
        fix: "Lower the font size or split the line into two lines; do not change the words. If the wrap is accepted, add `@khen-allow: TEXT_WRAP -- reason` below the song's title line.",
      },
      {
        code: "TEXT_NEAR_BOUNDARY",
        fix: "Lower the font size or split the line into two lines; do not change the words. If the line is accepted this close to the edge, add `@khen-allow: TEXT_NEAR_BOUNDARY -- reason` below the song's title line.",
      },
    ]);
  });

  it("keeps a suggestion the detector supplied", async () => {
    const detector: Detector = async () => ({
      overflowSlideIndices: [],
      warnings: [
        {
          type: "warning",
          code: "TEXT_WRAP",
          message: "Line 4 may wrap on slide 2",
          suggestion: "Use a smaller font.",
          lineNumber: 4,
          contentType: "main",
          slideIndex: 2,
        },
      ],
    });
    const report = await analyzeWorkflow(
      await options(HARBOR, { textOverflowDetector: detector }),
    );
    expect(report.warnings[0].suggestion).toBe("Use a smaller font.");
  });

  it("reports line mappings with original file line numbers", async () => {
    const report = await analyzeWorkflow(await options(HARBOR));
    // Lines 1 and 3 are settings lines and produce no slide content.
    expect(report.lineMappings.map((mapping) => mapping.lineNumber)).toEqual([
      2, 4, 5, 6, 7, 8,
    ]);
  });

  it("keeps an unacknowledged warning out of ok unless failOnWarning is set", async () => {
    const lenient = await analyzeWorkflow(
      await options(HARBOR, { textOverflowDetector: wrapWarningOn(4) }),
    );
    const strict = await analyzeWorkflow(
      await options(HARBOR, {
        textOverflowDetector: wrapWarningOn(4),
        failOnWarning: true,
      }),
    );
    expect(lenient.ok).toBe(true);
    expect(strict.ok).toBe(false);
  });

  it("moves a warning accepted by @khen-allow from warnings to acknowledged", async () => {
    const report = await analyzeWorkflow(
      await options(HARBOR_ALLOWING_WRAP, {
        textOverflowDetector: wrapWarningOn(4),
        failOnWarning: true,
      }),
    );
    expect(report.warnings).toEqual([]);
    expect(report.acknowledged).toEqual([
      expect.objectContaining({
        code: "TEXT_WRAP",
        lineNumber: 7,
        message: "Line 7 may wrap on slide 2",
        acknowledged: {
          reason: "the long harbor line is fine",
          lineNumber: 5,
        },
      }),
    ]);
    expect(report.ok).toBe(true);
  });
});

describe("TEXT_OVERLAP warnings", () => {
  /**
   * A detector that reports what the real one reports when the two cover
   * titles of slide 1 run into each other: the glyph rectangles are made up,
   * the warning is built by the real code from the real line mappings.
   */
  const coverOverlap: Detector = async (args) => ({
    overflowSlideIndices: [],
    warnings: buildTextOverlapWarnings({
      slides: [
        {
          slideIndex: 1,
          boxes: [
            {
              objectIndex: 0,
              parts: ["Harbor"],
              glyphs: [
                {
                  x0: 100,
                  y0: 100,
                  x1: 150,
                  y1: 150,
                  fontSizePx: 50,
                  partIndex: 0,
                },
              ],
            },
            {
              objectIndex: 1,
              parts: ["Lights"],
              glyphs: [
                {
                  x0: 100,
                  y0: 120,
                  x1: 150,
                  y1: 170,
                  fontSizePx: 50,
                  partIndex: 0,
                },
              ],
            },
          ],
        },
      ],
      lineMappings: args.lineMappings,
      mainLines: args.mainLines,
      secondaryLines: args.secondaryLines,
    }),
  });

  const HARBOR_ALLOWING_OVERLAP = text(
    DECK_JSON, // 1
    "---- Harbor", // 2
    ENGLISH_SONG_JSON, // 3
    "# Harbor", // 4
    "@khen-allow: TEXT_OVERLAP -- the titles touch but read fine", // 5
    "--- Verse", // 6
    "The harbor lights are shining", // 7
    "***", // 8
  );

  it("reports the overlap on the cover line of the file, with a cover suggestion", async () => {
    const report = await analyzeWorkflow(
      await options(HARBOR, { textOverflowDetector: coverOverlap }),
    );
    expect(report.warnings).toEqual([
      expect.objectContaining({
        type: "warning",
        code: "TEXT_OVERLAP",
        lineNumber: 4,
        mainLineNumber: 4,
        contentType: "main",
        slideIndex: 1,
        lineType: "cover",
        message:
          'Line 4: on slide 1 the text "Harbor" overlaps the text "Lights".',
        suggestion: expect.stringContaining("cover.main.coverTitlePositionY"),
      }),
    ]);
    expect(summarizeReport(report).warnings).toEqual([
      expect.objectContaining({ code: "TEXT_OVERLAP", line: 4, slide: 1 }),
    ]);
  });

  it("blocks with failOnWarning and is accepted by @khen-allow: TEXT_OVERLAP", async () => {
    const strict = await analyzeWorkflow(
      await options(HARBOR, {
        textOverflowDetector: coverOverlap,
        failOnWarning: true,
      }),
    );
    const allowed = await analyzeWorkflow(
      await options(HARBOR_ALLOWING_OVERLAP, {
        textOverflowDetector: coverOverlap,
        failOnWarning: true,
      }),
    );

    expect(strict.ok).toBe(false);
    expect(allowed.ok).toBe(true);
    expect(allowed.warnings).toEqual([]);
    expect(allowed.acknowledged).toEqual([
      expect.objectContaining({
        code: "TEXT_OVERLAP",
        lineNumber: 4,
        acknowledged: {
          reason: "the titles touch but read fine",
          lineNumber: 5,
        },
      }),
    ]);
  });
});

describe("generateWorkflow", () => {
  // pptxgenjs loads node:fs with a dynamic import() when it detects Node,
  // which jest rejects unless run with --experimental-vm-modules. These decks
  // embed no media files, so its browser code path writes the same buffer.
  // This only changes how pptxgenjs reaches its own output, not the workflow.
  const realRelease = process.release;
  beforeAll(() => {
    Object.defineProperty(process, "release", {
      value: { ...realRelease, name: "jest-without-vm-modules" },
      configurable: true,
    });
  });
  afterAll(() => {
    Object.defineProperty(process, "release", {
      value: realRelease,
      configurable: true,
    });
  });

  it("writes a pptx when the report is ok", async () => {
    const opts = await options(HARBOR);
    const report = await generateWorkflow(opts);
    expect(report.ok).toBe(true);
    expect(report.outputs.pptx).toEqual(expect.stringMatching(/\.pptx$/));
    expect(path.dirname(report.outputs.pptx!)).toBe(opts.output);
    expect(await pptxFilesIn(opts.output)).toEqual([
      path.basename(report.outputs.pptx!),
    ]);
  });

  describe("file name", () => {
    // No deck settings line, so --preset decides the preset. The live presets
    // carry the web app's "(live)" file name suffix.
    const PLAIN_HARBOR = text(
      "---- Harbor",
      "# Harbor",
      "--- Verse",
      "The harbor lights are shining",
      "***",
    );

    it("is exactly --filename, without the preset's suffix", async () => {
      const opts = await options(PLAIN_HARBOR, {
        preset: "Default Live English",
        filename: "20261129_pnw_live",
      });
      const report = await generateWorkflow(opts);
      expect(report.ok).toBe(true);
      expect(report.outputs.pptx).toBe(
        path.join(opts.output, "20261129_pnw_live.pptx"),
      );
      expect(await pptxFilesIn(opts.output)).toEqual([
        "20261129_pnw_live.pptx",
      ]);
    });

    it("has no preset suffix when --filename is omitted", async () => {
      const opts = await options(PLAIN_HARBOR, {
        preset: "Default Live English",
      });
      const report = await generateWorkflow(opts);
      expect(report.outputs.pptx).toBe(
        path.join(opts.output, "Sample Presentation.pptx"),
      );
      expect(await pptxFilesIn(opts.output)).toEqual([
        "Sample Presentation.pptx",
      ]);
    });

    it("is --filename even when the deck settings line names a file", async () => {
      const opts = await options(
        text('{"file":{"filename":"from-the-file"}}', PLAIN_HARBOR),
        { preset: "Default Live English", filename: "from-the-option" },
      );
      const report = await generateWorkflow(opts);
      expect(report.outputs.pptx).toBe(
        path.join(opts.output, "from-the-option.pptx"),
      );
    });

    it("is --filename-<variant> for a batch variant, without the preset's suffix", async () => {
      const opts = await options(PLAIN_HARBOR, { filename: "sunday" });
      const report = await generateWorkflow(
        buildVariantWorkflowOptions(opts, {
          name: "live",
          preset: "live-english",
        }),
      );
      expect(report.outputs.pptx).toBe(
        path.join(opts.output, "sunday-live.pptx"),
      );
      expect(await pptxFilesIn(opts.output)).toEqual(["sunday-live.pptx"]);
    });

    it("keeps batch variants apart when --filename is omitted", async () => {
      const opts = await options(PLAIN_HARBOR);
      const reports = [];
      for (const variant of [
        { name: "onsite", preset: "onsite-english" },
        { name: "live", preset: "live-english" },
      ]) {
        reports.push(
          await generateWorkflow(buildVariantWorkflowOptions(opts, variant)),
        );
      }
      expect(reports.map((report) => report.outputs.pptx)).toEqual([
        path.join(opts.output, "Sample Presentation-onsite.pptx"),
        path.join(opts.output, "Sample Presentation-live.pptx"),
      ]);
      expect((await pptxFilesIn(opts.output)).sort()).toEqual([
        "Sample Presentation-live.pptx",
        "Sample Presentation-onsite.pptx",
      ]);
    });
  });

  it("writes no pptx when the input has an error", async () => {
    const opts = await options(text("---- A", "#Title", "--- V", "la", "***"), {
      textOverflowDetector: mustNotRun,
    });
    const report = await generateWorkflow(opts);
    expect(report.ok).toBe(false);
    expect(report.outputs.pptx).toBeUndefined();
    expect(await pptxFilesIn(opts.output)).toEqual([]);
  });

  it("writes no pptx for a file with nothing to put on a slide", async () => {
    const opts = await options("\n \n", { textOverflowDetector: mustNotRun });
    const report = await generateWorkflow(opts);
    expect(report.ok).toBe(false);
    expect(codes(report.errors)).toEqual(["NO_CONTENT"]);
    expect(report.outputs.pptx).toBeUndefined();
    expect(await pptxFilesIn(opts.output)).toEqual([]);
  });

  it("writes no pptx with failOnWarning and an unacknowledged warning", async () => {
    const opts = await options(HARBOR, {
      textOverflowDetector: wrapWarningOn(4),
      failOnWarning: true,
    });
    const report = await generateWorkflow(opts);
    expect(report.ok).toBe(false);
    expect(report.outputs.pptx).toBeUndefined();
    expect(await pptxFilesIn(opts.output)).toEqual([]);
  });

  it("writes a pptx with failOnWarning when the only warning is acknowledged", async () => {
    const opts = await options(HARBOR_ALLOWING_WRAP, {
      textOverflowDetector: wrapWarningOn(4),
      failOnWarning: true,
    });
    const report = await generateWorkflow(opts);
    expect(report.ok).toBe(true);
    expect(await pptxFilesIn(opts.output)).toHaveLength(1);
  });
});

describe("summarizeReport", () => {
  it("summarizes songs, diagnostics, notes and outputs", async () => {
    const input = text(
      DECK_JSON, // 1
      "---- Harbor", // 2
      ENGLISH_SONG_JSON, // 3
      "# Harbor", // 4
      "@khen-allow: TEXT_WRAP -- the long harbor line is fine", // 5
      "@khen-note: Sing the verse twice", // 6
      "--- Verse", // 7
      "The harbor lights are shining", // 8 (rendered 4)
      "***", // 9
    );
    const report = await analyzeWorkflow(
      await options(input, { textOverflowDetector: wrapWarningOn(4) }),
    );
    const summary = summarizeReport(report);

    expect(Object.keys(summary).sort()).toEqual(
      [
        "acknowledged",
        "errors",
        "fontSuggestions",
        "notes",
        "ok",
        "outputs",
        "rendered",
        "slideCount",
        "songs",
        "warnings",
      ].sort(),
    );
    expect(summary).toMatchObject({
      ok: true,
      rendered: true,
      slideCount: report.summary.slideCount,
      errors: [],
      warnings: [],
      outputs: {},
    });
    expect(summary.songs).toEqual([
      {
        index: 1,
        name: "Harbor",
        preset: "onsiteEnglishPreset",
        slides: `1-${report.summary.slideCount}`,
      },
    ]);
    expect(summary.acknowledged).toEqual([
      {
        code: "TEXT_WRAP",
        file: "main",
        line: 8,
        slide: 2,
        message: "Line 8 may wrap on slide 2",
        fix: undefined,
        reason: "the long harbor line is fine",
      },
    ]);
    expect(summary.notes).toEqual([
      {
        songIndex: 1,
        songName: "Harbor",
        key: "khen-note",
        text: "Sing the verse twice",
        lineNumber: 6,
      },
    ]);
  });

  it("gives errors code, file, line, message and fix, and null slides when not rendered", async () => {
    const report = await checkWorkflow(
      await options(text("---- A", "#Title", "--- V", "la", "***")),
    );
    const summary = summarizeReport(report);
    expect(summary.rendered).toBe(false);
    expect(summary.songs).toEqual([
      { index: 1, name: "A", preset: report.sections[0].preset, slides: null },
    ]);
    expect(summary.errors).toEqual([
      {
        code: "MARKER_MALFORMED",
        file: "main",
        line: 2,
        slide: undefined,
        message: expect.stringMatching(/^Line 2 /),
        fix: expect.any(String),
      },
    ]);
  });

  describe("--preset against the file's own deck preset", () => {
    const deck = (preset: string) =>
      `{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"${preset}"}}\n---- A\n# A\n--- Verse\n清晨的光\n***`;

    it("warns when the file names a different preset, because the file wins", async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "khen-preset-"));
      const main = path.join(dir, "main.txt");
      await writeFile(main, deck("onsiteChinesePreset"));

      const report = await checkWorkflow({
        main,
        autoPinyin: true,
        output: dir,
        preset: "live-chinese",
        sectionPresets: [],
      });

      expect(report.warnings).toEqual([
        expect.objectContaining({
          code: "PRESET_OVERRIDDEN_BY_FILE",
          lineNumber: 1,
        }),
      ]);
      expect(report.sections[0].preset).toBe("onsiteChinesePreset");
    });

    it("stays quiet when --preset and the file agree", async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "khen-preset-"));
      const main = path.join(dir, "main.txt");
      await writeFile(main, deck("onsiteChinesePreset"));

      const report = await checkWorkflow({
        main,
        autoPinyin: true,
        output: dir,
        preset: "Default Onsite Chinese",
        sectionPresets: [],
      });

      expect(report.warnings).toEqual([]);
    });
  });
});

describe("ENGLISH_SONG_CHINESE_PRESET", () => {
  const ENGLISH_ONLY = text(
    "---- 晨光之歌", // 1
    "# 晨光之歌", // 2
    "--- Verse", // 3
    "清晨的光", // 4
    "***", // 5
    "---- Harbor", // 6
    "# Harbor", // 7
    "--- Verse", // 8
    "The harbor lights are shining", // 9
    "***", // 10
  );

  const englishWarnings = (report: CliReport) =>
    report.warnings.filter(
      (warning) => warning.code === "ENGLISH_SONG_CHINESE_PRESET",
    );

  /** Applies every ENGLISH_SONG_CHINESE_PRESET fix, one after another, as written. */
  const applyAll = (content: string, report: CliReport) =>
    englishWarnings(report).reduce(
      (current, warning) => applyFixText(current, warning.suggestion!),
      content,
    );

  it("warns on the song line of an all-English song laid out with a Chinese preset", async () => {
    const report = await checkWorkflow(
      await options(ENGLISH_ONLY, {
        preset: "onsite-chinese",
        textOverflowDetector: mustNotRun,
      }),
    );
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([
      expect.objectContaining({
        type: "warning",
        code: "ENGLISH_SONG_CHINESE_PRESET",
        lineNumber: 6,
        contentType: "main",
      }),
    ]);
    const { message, suggestion } = report.warnings[0];
    expect(message).toContain("Harbor");
    expect(message).toContain("onsiteChinesePreset");
    expect(suggestion).toContain(
      'Make the line directly below "---- Harbor" (line 6) this settings line, replacing the settings line there if there is one: {"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"}}',
    );
    expect(suggestion).toContain(
      'If the first line of the file is not a settings line, add this as its first line: {"general":{"useDifferentSettingForEachSection":true}}',
    );
  });

  it.each([
    ["no deck line", ENGLISH_ONLY, "onsite-chinese"],
    [
      "a deck line without per-song settings",
      text('{"general":{"presetChosen":"liveChinesePreset"}}', ENGLISH_ONLY),
      undefined,
    ],
    [
      "a song settings line that uses the deck settings",
      text(
        DECK_JSON,
        "---- Harbor",
        '{"general":{"useMainSectionSettings":true}}',
        "# Harbor",
        "--- Verse",
        "The harbor lights are shining",
        "***",
      ),
      undefined,
    ],
    [
      "a song with its own Chinese settings",
      text(
        DECK_JSON,
        "---- Harbor",
        '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":50}}}}',
        "# Harbor",
        "--- Verse",
        "The harbor lights are shining",
        "***",
      ),
      undefined,
    ],
  ])(
    "gives a fix that, applied as written, switches the song to the English preset (%s)",
    async (_label, content, preset) => {
      const report = await checkWorkflow(await options(content, { preset }));
      expect(englishWarnings(report)).toHaveLength(1);
      const fixed = await checkWorkflow(
        await options(applyAll(content, report), { preset }),
      );
      expect(fixed.errors).toEqual([]);
      expect(fixed.warnings).toEqual([]);
      expect(
        fixed.sections.find((section) => section.name === "Harbor")?.preset,
      ).toMatch(/EnglishPreset$/);
    },
  );

  it("keeps the song's other settings when it rewrites its settings line", async () => {
    const report = await checkWorkflow(
      await options(
        text(
          DECK_JSON,
          "---- Harbor",
          '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":50}}}}',
          "# Harbor",
          "--- Verse",
          "The harbor lights are shining",
          "***",
        ),
      ),
    );
    expect(report.warnings[0].suggestion).toContain(
      ': {"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"},"content":{"main":{"text":{"fontSize":50}}}}',
    );
    expect(report.warnings[0].suggestion).not.toContain("first line");
  });

  it("gives fixes for several songs that can be applied one after another", async () => {
    const content = text(
      ENGLISH_ONLY,
      "---- Sea",
      "# Sea",
      "--- Verse",
      "The sea is calm tonight",
      "***",
    );
    const report = await checkWorkflow(
      await options(content, { preset: "live-chinese" }),
    );
    expect(englishWarnings(report)).toHaveLength(2);
    const fixed = await checkWorkflow(
      await options(applyAll(content, report), { preset: "live-chinese" }),
    );
    expect(fixed.errors).toEqual([]);
    expect(fixed.warnings).toEqual([]);
    expect(fixed.sections.map((section) => section.preset)).toEqual([
      "liveChinesePreset",
      "liveEnglishPreset",
      "liveEnglishPreset",
    ]);
  });

  it("names the --section-preset option when that is what chose the Chinese preset", async () => {
    const report = await checkWorkflow(
      await options(ENGLISH_ONLY, {
        preset: "onsite-english",
        sectionPresets: ["Harbor=onsite-chinese"],
      }),
    );
    expect(englishWarnings(report)).toHaveLength(1);
    expect(englishWarnings(report)[0].suggestion).toContain(
      '--section-preset "Harbor=onsite-chinese"',
    );
  });

  it.each([
    ["a Chinese song", text("---- A", "# A", "--- V", "清晨的光", "***")],
    [
      "a song with one Chinese line",
      text("---- A", "# A", "--- V", "Hosanna", "和散那", "***"),
    ],
    ["a song without lyric lines", text("---- A", "# A", "***")],
    [
      "a song of digits and punctuation only",
      text("---- A", "# A", "--- V", "1 2 3 4", "!!! ...", "***"),
    ],
  ])("does not warn for %s", async (_label, content) => {
    const report = await checkWorkflow(
      await options(content, { preset: "onsite-chinese" }),
    );
    expect(codes(report.warnings)).toEqual([]);
  });

  it("does not warn for a song whose settings are already reported as ignored", async () => {
    const report = await checkWorkflow(
      await options(
        text(
          '{"general":{"presetChosen":"onsiteChinesePreset"}}',
          "---- Harbor",
          '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"},"content":{"main":{"text":{"fontSize":40}}}}',
          "# Harbor",
          "--- Verse",
          "The harbor lights are shining",
          "***",
        ),
      ),
    );
    expect(codes(report.errors)).toEqual(["SONG_SETTINGS_IGNORED"]);
    expect(codes(report.warnings)).toEqual([]);
  });

  it("does not warn for an English song on an English preset", async () => {
    const report = await checkWorkflow(await options(HARBOR));
    expect(codes(report.warnings)).toEqual([]);
    const english = await checkWorkflow(
      await options(ENGLISH_ONLY, {
        preset: "onsite-chinese",
        sectionPresets: ["2=onsite-english"],
      }),
    );
    expect(codes(english.warnings)).toEqual([]);
  });

  it("blocks with failOnWarning and is accepted by @khen-allow", async () => {
    const blocked = await checkWorkflow(
      await options(ENGLISH_ONLY, {
        preset: "live-chinese",
        failOnWarning: true,
      }),
    );
    expect(blocked.ok).toBe(false);

    const accepted = await checkWorkflow(
      await options(
        text(
          "---- Hallelujah",
          "# Hallelujah",
          "@khen-allow: ENGLISH_SONG_CHINESE_PRESET -- one word, sung with the Chinese set",
          "--- Verse",
          "Hallelujah",
          "***",
        ),
        { preset: "live-chinese", failOnWarning: true },
      ),
    );
    expect(accepted.ok).toBe(true);
    expect(codes(accepted.acknowledged)).toEqual([
      "ENGLISH_SONG_CHINESE_PRESET",
    ]);
  });
});

describe("fontSuggestions: song line or slide line", () => {
  const FIXTURE = "__tests__/fixtures/cli/font-one-wide-slide.txt";
  const WIDE = "前我失丧今被寻回瞎眼今得看见"; // line 9, slide 3
  const ALSO_WIDE = "初信之时即蒙恩惠"; // line 14, slide 5

  async function analyzeText(content: string, limits: Record<string, number>) {
    return analyzeWorkflow(
      await options(content, {
        preset: "onsite-chinese",
        textOverflowDetector: sizeLimitDetector(limits),
      }),
    );
  }

  it("styles the one slide that is too wide with a new slide override above its first lyric line", async () => {
    const content = await readFile(FIXTURE, "utf-8");
    const limits = { [WIDE]: 44 };
    const summary = summarizeReport(await analyzeText(content, limits));
    expect(summary.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.text.fontSize",
        scope: "slide",
        insertAboveLine: 8,
        currentSize: 48,
        fitSize: 44,
        slides: [3],
        fix: 'Insert a new line directly above "我罪已得赦免" (line 8) (skip this if the line directly above it is already this exact line), and leave the song\'s settings line unchanged: {"$scope":"slide","content":{"main":{"text":{"fontSize":44}}}}.',
      },
    ]);

    const fixedText = applyFixText(content, summary.fontSuggestions[0].fix);
    const before = content.split("\n");
    const after = fixedText.split("\n");
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3)); // deck and song lines
    expect(after.slice(6, 10)).toEqual([
      "何等甘甜",
      '{"$scope":"slide","content":{"main":{"text":{"fontSize":44}}}}',
      "我罪已得赦免",
      WIDE,
    ]);
    const rerun = summarizeReport(await analyzeText(fixedText, limits));
    expect(rerun.errors).toEqual([]);
    expect(rerun.warnings).toEqual([]);
    expect(rerun.fontSuggestions).toEqual([]);
  });

  it("lowers the size on the song line when two slides are too wide", async () => {
    const content = await readFile(FIXTURE, "utf-8");
    const limits = { [WIDE]: 44, [ALSO_WIDE]: 46 };
    const summary = summarizeReport(await analyzeText(content, limits));
    expect(summary.fontSuggestions).toEqual([
      {
        song: 1,
        file: "main",
        setting: "content.main.text.fontSize",
        scope: "song",
        currentSize: 48,
        fitSize: 44,
        slides: [3, 5],
        fix: 'Make the line directly below "---- 奇异恩典" (line 2) this settings line, replacing the settings line there if there is one: {"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"text":{"fontSize":44}}}}.',
      },
    ]);

    const fixedText = applyFixText(content, summary.fontSuggestions[0].fix);
    expect(fixedText).not.toContain('"$scope"');
    const rerun = summarizeReport(await analyzeText(fixedText, limits));
    expect(rerun.errors).toEqual([]);
    expect(rerun.warnings).toEqual([]);
  });
});
