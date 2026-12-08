/**
 * @jest-environment node
 */

import { mkdtemp, readFile, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { analyzeWorkflow, generateWorkflow } from "../scripts/cli/workflow";

const noOverflowDetector = async () => ({
  warnings: [],
  overflowSlideIndices: [],
});

describe("khen-ppt analyze workflow", () => {
  it("analyzes the mixed Chinese and English fixture with section preset override", async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-test-"));
    const reportPath = path.join(outputDir, "report.json");

    const report = await analyzeWorkflow({
      main: path.join(
        process.cwd(),
        "__tests__/fixtures/cli/mixed-input.txt",
      ),
      autoPinyin: true,
      output: outputDir,
      preset: "Default Onsite Chinese",
      report: reportPath,
      sectionPresets: ["2=Default Onsite English"],
      textOverflowDetector: noOverflowDetector,
    });

    expect(report.summary.slideCount).toBe(35);
    expect(report.warnings).toHaveLength(0);
    expect(report.errors).toHaveLength(0);
    expect(report.outputs.report).toBe(reportPath);
    expect(report.sections).toHaveLength(4);
    expect(report.sections.slice(0, 2)).toEqual([
      expect.objectContaining({
        index: 1,
        name: "奇异恩典",
        preset: "onsiteChinesePreset",
      }),
      expect.objectContaining({
        index: 2,
        name: "What a friend we have in Jesus",
        preset: "onsiteEnglishPreset",
      }),
    ]);

    const savedReport = JSON.parse(await readFile(reportPath, "utf-8"));
    expect(savedReport.outputs.report).toBe(reportPath);
    expect(savedReport.summary.slideCount).toBe(35);
  });

  it("reports wrapped lyric lines for the error fixture", async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-test-"));
    const reportPath = path.join(outputDir, "report.json");

    const report = await analyzeWorkflow({
      main: path.join(
        process.cwd(),
        "__tests__/fixtures/cli/wrap-error.txt",
      ),
      autoPinyin: true,
      output: outputDir,
      preset: "Default Onsite Chinese",
      report: reportPath,
      sectionPresets: ["2=Default Onsite English"],
      textOverflowDetector: async () => ({
        overflowSlideIndices: [2, 9],
        warnings: [
          {
            type: "warning",
            code: "TEXT_WRAP",
            message: "Line 4 may wrap on slide 2",
            lineNumber: 4,
            contentType: "main",
            slideIndex: 2,
            text: "奇异恩典 何等甘甜 我罪已得赦免 前我失丧 今被寻回",
          },
          {
            type: "warning",
            code: "TEXT_WRAP",
            message: "Line 4 may wrap on slide 2",
            lineNumber: 4,
            contentType: "secondary",
            slideIndex: 2,
            text: "qi yi en dian   he deng gan tian   wo zui yi de she mian   qian wo shi sang   jin bei xun hui",
          },
          {
            type: "warning",
            code: "TEXT_WRAP",
            message: "Line 21 may wrap on slide 9",
            lineNumber: 21,
            contentType: "main",
            slideIndex: 9,
            lineType: "cover",
            text: "What a friend we have in Jesus",
            sourceText: "# What a friend we have in Jesus",
          },
        ],
      }),
    });

    expect(report.summary.slideCount).toBe(21);
    expect(report.overflowSlideIndices).toContain(2);
    expect(report.overflowSlideIndices).toContain(9);
    expect(report.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "TEXT_WRAP",
          lineNumber: 4,
          contentType: "main",
          slideIndex: 2,
          text: "奇异恩典 何等甘甜 我罪已得赦免 前我失丧 今被寻回",
        }),
        expect.objectContaining({
          code: "TEXT_WRAP",
          lineNumber: 4,
          contentType: "secondary",
          slideIndex: 2,
        }),
        expect.objectContaining({
          code: "TEXT_WRAP",
          lineNumber: 21,
          contentType: "main",
          slideIndex: 9,
          lineType: "cover",
          text: "What a friend we have in Jesus",
        }),
      ]),
    );

    const savedReport = JSON.parse(await readFile(reportPath, "utf-8"));
    expect(savedReport.warnings).toEqual(report.warnings);
  });

  it("reports inline slide override directives without counting them as rendered lyrics", async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-test-"));
    const lyricPath = path.join(outputDir, "lyrics.txt");
    const reportPath = path.join(outputDir, "report.json");
    await writeFile(
      lyricPath,
      `---- Song
# Song ## Test
--- Verse
第一行
{"$scope":"slide","preset":"onsiteEnglishPreset"}
So we say
"Merry Christmas" Today
第二行
***`,
    );

    const report = await analyzeWorkflow({
      main: lyricPath,
      autoPinyin: true,
      output: outputDir,
      preset: "Default Onsite Chinese",
      report: reportPath,
      sectionPresets: [],
      textOverflowDetector: noOverflowDetector,
    });

    expect(report.warnings).toHaveLength(0);
    expect(report.lineMappings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lineNumber: 5,
          lineType: "slide_override",
          isSpecialLine: true,
        }),
      ]),
    );
    expect(report.summary.mainLineCount).toBe(8);

    const savedReport = JSON.parse(await readFile(reportPath, "utf-8"));
    expect(savedReport.lineMappings).toEqual(report.lineMappings);
  });

  it("writes no PPTX when the deck file.filename names a folder", async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-test-"));
    const lyricPath = path.join(outputDir, "lyrics.txt");
    await writeFile(
      lyricPath,
      `{"file":{"filename":"../escape"}}
---- Song
# Song ## Test
--- Verse
第一行
***`,
    );

    const report = await generateWorkflow({
      main: lyricPath,
      autoPinyin: false,
      output: path.join(outputDir, "out"),
      preset: "Default Onsite Chinese",
      sectionPresets: [],
      textOverflowDetector: noOverflowDetector,
    });

    expect(report.ok).toBe(false);
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: "INLINE_OVERRIDE_VALUE_INVALID",
        lineNumber: 1,
        path: "file.filename",
      }),
    ]);
    expect(report.outputs.pptx).toBeUndefined();
  });

  it("stops before the analysis when the deck file name with the variant is over 200 bytes", async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-test-"));
    const lyricPath = path.join(outputDir, "lyrics.txt");
    const deckName = "a".repeat(195);
    await writeFile(
      lyricPath,
      `{"file":{"filename":"${deckName}"}}
---- Song
# Song ## Test
--- Verse
第一行
***`,
    );

    await expect(
      generateWorkflow({
        main: lyricPath,
        autoPinyin: false,
        output: path.join(outputDir, "out"),
        preset: "Default Onsite Chinese",
        sectionPresets: [],
        variantName: "onsite",
        textOverflowDetector: async () => {
          throw new Error("the analysis must not run");
        },
      }),
    ).rejects.toThrow(
      `The PPTX file name "${deckName}-onsite" is 202 bytes long (UTF-8); at most 200 are allowed.`,
    );
  });
});
