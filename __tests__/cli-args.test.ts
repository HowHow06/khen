import { parseCliArgs } from "../scripts/cli/args";

describe("khen-ppt CLI args", () => {
  it("parses the mixed preset analyze command", () => {
    const parsed = parseCliArgs([
      "analyze",
      "--main",
      "__tests__/fixtures/cli/mixed-input.txt",
      "--preset",
      "Default Onsite Chinese",
      "--section-preset",
      "2=Default Onsite English",
      "--auto-pinyin",
      "--preview-grid",
      "/private/tmp/khen-cli-redo/preview.png",
      "--report",
      "/private/tmp/khen-cli-redo/analyze-report.json",
      "--json",
    ]);

    expect(parsed).toMatchObject({
      command: "analyze",
      main: "__tests__/fixtures/cli/mixed-input.txt",
      preset: "Default Onsite Chinese",
      sectionPresets: ["2=Default Onsite English"],
      autoPinyin: true,
      previewGrid: "/private/tmp/khen-cli-redo/preview.png",
      report: "/private/tmp/khen-cli-redo/analyze-report.json",
      json: true,
    });
  });

  it("defaults to generate when command is omitted", () => {
    const parsed = parseCliArgs(["--main", "lyrics.txt"]);

    expect(parsed.command).toBe("generate");
    expect(parsed.main).toBe("lyrics.txt");
    expect(parsed.output).toBe(".");
  });

  it("parses the override-schema command without a main file", () => {
    const parsed = parseCliArgs([
      "override-schema",
      "--report",
      "tmp/override-schema.json",
    ]);

    expect(parsed.command).toBe("override-schema");
    expect(parsed.report).toBe("tmp/override-schema.json");
    expect(parsed.main).toBeUndefined();
    expect(parsed.detail).toBe(false);
  });

  it("rejects --config, which was removed in favour of presets and inline JSON", () => {
    expect(() =>
      parseCliArgs([
        "check",
        "--main",
        "lyrics.txt",
        "--config",
        "settings.json",
      ]),
    ).toThrow(/Unknown option '--config'/);
    expect(() =>
      parseCliArgs(["check", "--main", "lyrics.txt", "-c", "settings.json"]),
    ).toThrow(/Unknown option '-c'/);
  });

  it("parses override-schema --detail flag", () => {
    const parsed = parseCliArgs(["override-schema", "--detail"]);

    expect(parsed.command).toBe("override-schema");
    expect(parsed.detail).toBe(true);
  });
});

describe("--preview-slides", () => {
  it("parses the slide list", () => {
    const parsed = parseCliArgs([
      "analyze",
      "--main",
      "lyrics.txt",
      "--preview-grid",
      "zoom.png",
      "--preview-slides",
      "3,7-9",
    ]);
    expect(parsed.previewSlides).toEqual([3, 7, 8, 9]);
  });

  it("is undefined when not given", () => {
    expect(parseCliArgs(["analyze", "--main", "a.txt"]).previewSlides).toBe(
      undefined,
    );
  });

  it("needs --preview-grid for the image path", () => {
    expect(() =>
      parseCliArgs(["analyze", "--main", "a.txt", "--preview-slides", "3"]),
    ).toThrow("--preview-slides needs --preview-grid <path>");
  });

  it("rejects a malformed list", () => {
    expect(() =>
      parseCliArgs([
        "analyze",
        "--main",
        "a.txt",
        "--preview-grid",
        "z.png",
        "--preview-slides",
        "3-x",
      ]),
    ).toThrow(/--preview-slides/);
  });
});

describe("--preview-slides with batch", () => {
  it("is rejected, because each variant numbers its slides differently", () => {
    expect(() =>
      parseCliArgs([
        "batch",
        "--main",
        "a.txt",
        "--variant",
        "onsite=onsite-chinese",
        "--preview-grid",
        "z.png",
        "--preview-slides",
        "3",
      ]),
    ).toThrow("--preview-slides does not work with batch");
  });
});
