import { mkdtemp, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import {
  buildInlineOverrideSchema,
  validateInlineOverrides,
} from "../scripts/cli/inline-overrides";
import { analyzeWorkflow } from "../scripts/cli/workflow";

const noOverflowDetector = async () => ({
  warnings: [],
  overflowSlideIndices: [],
});

describe("khen-ppt inline override validation", () => {
  it("reports invalid inline override keys and preset ids", () => {
    const warnings = validateInlineOverrides(`---- Song
{"general":{"presetChosen":"Default Onsite English"},"nonsense":true}
# Song ## Test
--- Verse
Line one`);

    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "INLINE_OVERRIDE_PRESET_INVALID",
          lineNumber: 2,
          path: "general.presetChosen",
        }),
        expect.objectContaining({
          code: "INLINE_OVERRIDE_KEY_UNKNOWN",
          lineNumber: 2,
          path: "nonsense",
        }),
      ]),
    );
  });

  it("leaves misplaced JSON to the lyrics validator (JSON_MISPLACED)", () => {
    const warnings = validateInlineOverrides(`---- Song
# Song ## Test
{"general":{"presetChosen":"onsiteChinesePreset"}}
--- Verse
Line one`);

    expect(warnings).toEqual([]);
  });

  it("keeps valid slide overrides quiet in the middle of lyrics", () => {
    const warnings = validateInlineOverrides(`---- Song
# Song ## Test
--- Verse
第一行
{"$scope":"slide","preset":"onsiteEnglishPreset"}
So we say
"Merry Christmas" Today`);

    expect(warnings).toHaveLength(0);
  });

  it("validates slide override preset ids and keys", () => {
    const warnings = validateInlineOverrides(`---- Song
# Song ## Test
--- Verse
第一行
{"$scope":"slide","preset":"Default Onsite English","nonsense":true}
So we say`);

    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "INLINE_OVERRIDE_PRESET_INVALID",
          lineNumber: 5,
          path: "preset",
          scope: "slide",
        }),
        expect.objectContaining({
          code: "INLINE_OVERRIDE_KEY_UNKNOWN",
          lineNumber: 5,
          path: "nonsense",
          scope: "slide",
        }),
      ]),
    );
  });

  it("warns when section override is missing useMainSectionSettings key", () => {
    const cases = [
      // No general key at all
      '{"cover":{"main":{"coverTitleFontSize":58}}}',
      // general present but useMainSectionSettings key is absent
      '{"general":{"presetChosen":"onsiteChinesePreset"}}',
    ];

    for (const json of cases) {
      const warnings = validateInlineOverrides(`---- Song\n${json}\n# Song ## Test\n--- Verse\nLine one`);
      expect(warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "INLINE_OVERRIDE_MISSING_REQUIRED_FIELD",
            path: "general.useMainSectionSettings",
          }),
        ]),
      );
    }
  });

  it("does not warn when useMainSectionSettings is explicitly set regardless of value", () => {
    const cases = [
      '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"}}',
      '{"general":{"useMainSectionSettings":true,"presetChosen":"onsiteChinesePreset"}}',
    ];

    for (const json of cases) {
      const warnings = validateInlineOverrides(`---- Song\n${json}\n# Song ## Test\n--- Verse\nLine one`);
      expect(warnings).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "INLINE_OVERRIDE_MISSING_REQUIRED_FIELD" }),
        ]),
      );
    }
  });

  it("keeps valid section overrides quiet", () => {
    const warnings = validateInlineOverrides(`---- Song
{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"cover":{"main":{"coverTitlePositionY":33,"coverTitleFontSize":74}}}
# Song ## Test
--- Verse
Line one`);

    expect(warnings).toHaveLength(0);
  });

  it("reports invalid inline overrides as errors in analyze reports", async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), "khen-cli-test-"));
    const lyricPath = path.join(outputDir, "lyrics.txt");
    await writeFile(
      lyricPath,
      `---- Song
{"general":{"presetChosen":"Default Onsite English"},"nonsense":true}
# Song ## Test
--- Verse
Line one
***`,
    );

    const report = await analyzeWorkflow({
      main: lyricPath,
      autoPinyin: false,
      output: outputDir,
      preset: "Default Onsite Chinese",
      report: path.join(outputDir, "report.json"),
      sectionPresets: [],
      textOverflowDetector: noOverflowDetector,
    });

    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "INLINE_OVERRIDE_PRESET_INVALID",
          lineNumber: 2,
        }),
        expect.objectContaining({
          code: "INLINE_OVERRIDE_KEY_UNKNOWN",
          lineNumber: 2,
          path: "nonsense",
        }),
      ]),
    );
  });

  it("rejects a deck file.filename that is not a plain file name, and keeps the others", () => {
    const deckLine = (filename: string) =>
      validateInlineOverrides(
        `${JSON.stringify({ file: { filename } })}\n---- Song\n# Song ## Test\n--- Verse\nLine one`,
      );

    for (const filename of ["", "Christmas (live)", "20261108_pnw_onsite.v2", "圣诞崇拜"]) {
      expect(deckLine(filename)).toEqual([]);
    }
    for (const filename of ["  ", ".", "..", "out/deck", "..\\deck", "a\tb", ".pptx", "..pptx", "x".repeat(201)]) {
      expect(deckLine(filename)).toEqual([
        expect.objectContaining({
          type: "error",
          code: "INLINE_OVERRIDE_VALUE_INVALID",
          lineNumber: 1,
          path: "file.filename",
        }),
      ]);
    }
    expect(deckLine("out/deck")[0].message).toBe(
      'Inline override "file.filename" "out/deck": a file name cannot contain "/" or "\\". Put the folder in --output.',
    );
  });

  it("dumps a simplified inline override schema by default", () => {
    const schema = buildInlineOverrideSchema() as any;

    expect(schema.presetChosen.enum).toContain("onsiteChinesePreset");
    expect(schema.sectionOverride.general.useMainSectionSettings).toBe(
      "boolean",
    );
    expect(schema.sectionOverride.cover.main.coverTitleFontSize).toBe("number");
    expect(schema.sectionOverride.content.main.text.fontSize).toBe("number");
    expect(schema.slideOverride.$scope).toBe("slide");
    expect(schema.slideOverride.preset).toContain("onsiteEnglishPreset");
    expect(schema.slideOverride.content.main.text.fontSize).toBe("number");
    expect(
      schema.sectionOverride.content.main.textbox["textbox<number>"]
        .textboxPositionY,
    ).toBe("percentage");
  });

  it("dumps detailed field metadata when detail flag is set", () => {
    const schema = buildInlineOverrideSchema({ detailed: true }) as any;

    expect(schema.presetChosen.enum).toContain("onsiteChinesePreset");
    expect(schema.sectionOverride.general.useMainSectionSettings.type).toBe(
      "boolean",
    );
    expect(schema.sectionOverride.cover.main.coverTitleFontSize.type).toBe(
      "number",
    );
    expect(schema.sectionOverride.content.main.text.fontSize.type).toBe(
      "number",
    );
    expect(schema.slideOverride.$scope.const).toBe("slide");
    expect(schema.slideOverride.preset.enum).toContain("onsiteEnglishPreset");
    expect(schema.slideOverride.content.main.text.fontSize.type).toBe("number");
    expect(
      schema.sectionOverride.content.main.textbox["textbox<number>"]
        .textboxPositionY.type,
    ).toBe("percentage");
  });
});
