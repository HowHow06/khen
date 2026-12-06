/**
 * @jest-environment node
 *
 * Characterization ("golden") tests: they pin down which text lands on which
 * slide, at what position and size, for representative service files.
 *
 * A snapshot diff here means pagination or styling changed. If the change is
 * intended, review the diff slide by slide and update with `jest -u`.
 */

import { analyzeFixture, fixturePath } from "./helpers/slide-digest";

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
});
