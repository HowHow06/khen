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

describe("--filename", () => {
  const parseFilename = (filename: string) =>
    parseCliArgs(["generate", "--main", "a.txt", "--filename", filename])
      .filename;

  it.each([
    "20261108_pnw_onsite.v2",
    "20240101 PNW",
    "Christmas (live)",
    "圣诞崇拜 2026",
    "deck.pptx",
  ])("keeps %p as it is", (filename) => {
    expect(parseFilename(filename)).toBe(filename);
  });

  it.each([
    ["", /--filename/],
    ["   ", /--filename/],
    [".", /--filename/],
    ["..", /--filename/],
    [" .. ", /--filename/],
    ["out/deck", /--filename/],
    ["../deck", /--filename/],
    ["..\\deck", /--filename/],
    ["/tmp/deck", /--filename/],
    ["deck\nname", /--filename/],
    ["deck\tname", /--filename/],
    ["deck\u0000", /--filename/],
    ["deck\u007f", /--filename/],
    [".pptx", /--filename/],
    ["  .PPTX", /--filename/],
    ["..pptx", /--filename/],
    ["...pptx", /--filename/],
  ])("rejects %p", (filename, message) => {
    expect(() => parseFilename(filename)).toThrow(message);
  });

  it("says what is wrong and that --output picks the folder", () => {
    expect(() => parseFilename("out/deck")).toThrow(
      'Invalid --filename "out/deck": a file name cannot contain "/" or "\\". Put the folder in --output.',
    );
    expect(() => parseFilename("  ")).toThrow(
      'Invalid --filename "  ": the name is empty.',
    );
    expect(() => parseFilename("..")).toThrow(
      'Invalid --filename "..": "." and ".." are not file names.',
    );
    expect(() => parseFilename(".pptx")).toThrow(
      'Invalid --filename ".pptx": the name is empty once the ".pptx" ending is taken off.',
    );
    expect(() => parseFilename("a\tb")).toThrow(
      'Invalid --filename "a\\tb": the name contains a control character (such as a tab or a line break).',
    );
  });

  it("allows a name of up to 200 UTF-8 bytes and rejects a longer one", () => {
    const longest = "长".repeat(66) + "ab"; // 200 bytes
    expect(parseFilename(longest)).toBe(longest);
    expect(() => parseFilename(longest + "c")).toThrow(
      `Invalid --filename "${longest}c": the name is 201 bytes long (UTF-8); at most 200 are allowed.`,
    );
  });

  it("counts the batch variant suffix towards the 200 bytes", () => {
    const name = "a".repeat(194); // "-onsite" makes 201
    expect(() =>
      parseCliArgs([
        "batch",
        "--main",
        "a.txt",
        "--filename",
        name,
        "--variant",
        "live=live-chinese",
        "--variant",
        "onsite=onsite-chinese",
      ]),
    ).toThrow(
      `Invalid --filename "${name}": the name is 201 bytes long (UTF-8) with "-onsite"; at most 200 are allowed.`,
    );
  });
});
