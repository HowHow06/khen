import {
  buildVariantWorkflowOptions,
  parseVariant,
  suffixPath,
} from "../scripts/cli/batch";
import type { WorkflowOptions } from "../scripts/cli/workflow";

describe("khen-ppt batch helpers", () => {
  it("parses variant names and preset aliases", () => {
    expect(parseVariant("onsite=onsite-chinese")).toEqual({
      name: "onsite",
      preset: "onsite-chinese",
    });
    expect(parseVariant(" live = Default Live Chinese ")).toEqual({
      name: "live",
      preset: "Default Live Chinese",
    });
  });

  it("rejects invalid variant syntax", () => {
    expect(() => parseVariant("onsite")).toThrow(/Expected format/);
  });

  it.each(["x/../../escaped", "a\\b", "", "  ", ".", "..", "a\tb"])(
    "rejects the variant name %p, which would leave the output folder or is not a file name part",
    (name) => {
      expect(() => parseVariant(`${name}=onsite-chinese`)).toThrow(
        /^Invalid --variant /,
      );
    },
  );

  it("says what is wrong with a variant name", () => {
    expect(() => parseVariant("x/../../escaped=onsite-chinese")).toThrow(
      'Invalid --variant "x/../../escaped=onsite-chinese": the name "x/../../escaped" cannot contain "/" or "\\".',
    );
  });

  it.each(["live v2", "现场", "live.v2", "(live)"])("keeps the variant name %p", (name) => {
    expect(parseVariant(`${name}=onsite-chinese`).name).toBe(name);
  });

  it("suffixes preview-grid paths for each variant", () => {
    expect(suffixPath("tmp/preview.png", "onsite")).toBe(
      "tmp/preview-onsite.png",
    );
    expect(suffixPath(undefined, "onsite")).toBeUndefined();
  });

  it("builds variant workflow options without per-variant report paths", () => {
    const workflowOptions: WorkflowOptions = {
      main: "lyrics.txt",
      autoPinyin: true,
      output: "out",
      filename: "sunday",
      preset: "onsite-chinese",
      previewGrid: "tmp/preview.png",
      report: "tmp/batch-report.json",
      sectionPresets: ["2=onsite-english"],
    };

    expect(
      buildVariantWorkflowOptions(workflowOptions, {
        name: "live",
        preset: "live-chinese",
      }),
    ).toEqual({
      ...workflowOptions,
      preset: "live-chinese",
      variantName: "live",
      previewGrid: "tmp/preview-live.png",
      report: undefined,
    });
  });
});
