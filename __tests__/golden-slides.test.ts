/**
 * @jest-environment node
 *
 * Characterization ("golden") tests: they pin down which text lands on which
 * slide, at what position and size, for representative service files.
 *
 * A snapshot diff here means pagination or styling changed. If the change is
 * intended, review the diff slide by slide and update with `jest -u`.
 */

import { mkdtemp, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import {
  analyzeFixture,
  digestSlides,
  fixturePath,
  readFixture,
} from "./helpers/slide-digest";

const lyrics = (name: string) => fixturePath("lyrics", name);

describe("golden slide output", () => {
  it("onsite service: Chinese songs with auto pinyin and an English song", async () => {
    const { report, slides } = await analyzeFixture({
      main: lyrics("service-onsite.txt"),
      autoPinyin: true,
      preset: "Default Onsite Chinese",
    });
    expect(report.summary.slideCount).toBe(slides.length);
    expect(slides).toMatchSnapshot();
    expect(report.lineMappings).toMatchSnapshot("line mappings");
  });

  it("live service: section override with a smaller secondary font", async () => {
    const { slides } = await analyzeFixture({
      main: lyrics("service-live.txt"),
      autoPinyin: true,
      preset: "Default Live Chinese",
    });
    expect(slides).toMatchSnapshot();
  });

  it("main with a mirrored custom secondary file", async () => {
    const { slides } = await analyzeFixture({
      main: lyrics("pair-onsite.txt"),
      secondary: lyrics("pair-onsite-secondary.txt"),
      preset: "Default Onsite Chinese",
    });
    expect(slides).toMatchSnapshot();
  });

  it("slide-scope font override applies to one slide only", async () => {
    const { slides } = await analyzeFixture({
      main: lyrics("slide-override.txt"),
      autoPinyin: true,
      preset: "Default Onsite Chinese",
    });
    expect(slides).toMatchSnapshot();
  });

  it("section presets chosen on the command line", async () => {
    const { slides } = await analyzeFixture({
      main: fixturePath("cli", "mixed-input.txt"),
      autoPinyin: true,
      preset: "Default Onsite Chinese",
      sectionPresets: ["2=Default Onsite English"],
    });
    expect(slides).toMatchSnapshot();
  });

  it("a @khen-* line in the main file only changes no slide and keeps the secondary file paired", async () => {
    const main = readFixture("lyrics", "pair-onsite.txt").split("\n");
    // Below the first song's "# Title" line (line 3), where directives go.
    main.splice(3, 0, "@khen-allow: TEXT_WRAP -- fine");
    const dir = await mkdtemp(path.join(os.tmpdir(), "khen-golden-"));
    const mainWithDirective = path.join(dir, "pair-onsite-allow.txt");
    await writeFile(mainWithDirective, main.join("\n"));

    const plain = await analyzeFixture({
      main: lyrics("pair-onsite.txt"),
      secondary: lyrics("pair-onsite-secondary.txt"),
      preset: "Default Onsite Chinese",
    });
    const withDirective = await analyzeFixture({
      main: mainWithDirective,
      secondary: lyrics("pair-onsite-secondary.txt"),
      preset: "Default Onsite Chinese",
    });

    expect(withDirective.report.errors).toEqual([]);
    expect(withDirective.report.rendered).toBe(true);
    expect(withDirective.slides).toEqual(plain.slides);
  });

  it("the web path lays out the same slides as the CLI path", async () => {
    // Loaded in the CLI's order: static imports of the generator modules
    // fail with initialization-order errors.
    await import("../lib/constant/ppt-generator");
    const { generatePreviewConfig } =
      await import("../lib/utils/ppt-generator/ppt-preview");
    const { getPinyin } = await import("../lib/utils/pinyin");
    const { combineWithDefaultSettings } =
      await import("../lib/utils/ppt-generator/settings-generator");
    const { onsiteChinesePreset } =
      await import("../lib/presets/ppt-generator");

    const rawText = readFixture("lyrics", "service-onsite.txt");
    const web = await generatePreviewConfig({
      settingValues: combineWithDefaultSettings(onsiteChinesePreset),
      primaryLyric: rawText,
      secondaryLyric: getPinyin({ text: rawText, hasTone: false }),
    });
    const cli = await analyzeFixture({
      main: lyrics("service-onsite.txt"),
      autoPinyin: true,
      preset: "Default Onsite Chinese",
    });

    expect(cli.slides.length).toBeGreaterThan(0);
    expect(
      digestSlides(web.slides as Parameters<typeof digestSlides>[0]),
    ).toEqual(cli.slides);
  });

  it("the web path also leaves @khen-* lines out of pairing with a secondary file", async () => {
    await import("../lib/constant/ppt-generator");
    const { generatePreviewConfig } =
      await import("../lib/utils/ppt-generator/ppt-preview");
    const { combineWithDefaultSettings } =
      await import("../lib/utils/ppt-generator/settings-generator");
    const { onsiteChinesePreset } =
      await import("../lib/presets/ppt-generator");

    const main = readFixture("lyrics", "pair-onsite.txt").split("\n");
    main.splice(3, 0, "@khen-allow: TEXT_WRAP -- fine");
    const web = await generatePreviewConfig({
      settingValues: combineWithDefaultSettings(onsiteChinesePreset),
      primaryLyric: main.join("\n"),
      secondaryLyric: readFixture("lyrics", "pair-onsite-secondary.txt"),
    });
    const cli = await analyzeFixture({
      main: lyrics("pair-onsite.txt"),
      secondary: lyrics("pair-onsite-secondary.txt"),
      preset: "Default Onsite Chinese",
    });

    expect(
      digestSlides(web.slides as Parameters<typeof digestSlides>[0]),
    ).toEqual(cli.slides);
  });
});
