import { parseArgs } from "util";
import { pptxFilenameProblem } from "./output";
import { parseSlideList } from "./preview";

export type CliCommand =
  | "check"
  | "analyze"
  | "generate"
  | "batch"
  | "presets"
  | "override-schema"
  | "derive-live";

export type ParsedCliArgs = {
  command: CliCommand;
  main?: string;
  secondary?: string;
  autoPinyin: boolean;
  output: string;
  out?: string;
  filename?: string;
  preset?: string;
  previewGrid?: string;
  /** Slides the preview image shows, enlarged, instead of the whole deck. */
  previewSlides?: number[];
  report?: string;
  sectionPresets: string[];
  variants: string[];
  json: boolean;
  failOnWarning: boolean;
  strict: boolean;
  summary: boolean;
  detail: boolean;
  help: boolean;
};

const commands = new Set<CliCommand>([
  "check",
  "analyze",
  "generate",
  "batch",
  "presets",
  "override-schema",
  "derive-live",
]);

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const [maybeCommand, ...rest] = argv;
  const command = commands.has(maybeCommand as CliCommand)
    ? (maybeCommand as CliCommand)
    : "generate";
  const args = commands.has(maybeCommand as CliCommand) ? rest : argv;

  const { values } = parseArgs({
    args,
    options: {
      main: { type: "string", short: "m" },
      secondary: { type: "string", short: "s" },
      "auto-pinyin": { type: "boolean", short: "y", default: false },
      output: { type: "string", short: "o", default: "." },
      out: { type: "string" },
      filename: { type: "string", short: "f" },
      preset: { type: "string" },
      "preview-grid": { type: "string" },
      "preview-slides": { type: "string" },
      report: { type: "string" },
      "section-preset": { type: "string", multiple: true, default: [] },
      variant: { type: "string", multiple: true, default: [] },
      json: { type: "boolean", default: false },
      "fail-on-warning": { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      summary: { type: "boolean", default: false },
      detail: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });

  const previewSlides = values["preview-slides"] as string | undefined;
  if (previewSlides !== undefined && command === "batch") {
    throw new Error(
      "--preview-slides does not work with batch: each variant numbers its slides differently. Run analyze once per variant with --preview-slides.",
    );
  }
  if (previewSlides !== undefined && !values["preview-grid"]) {
    throw new Error(
      "--preview-slides needs --preview-grid <path> for the image to write.",
    );
  }

  const filename = values.filename as string | undefined;
  if (filename !== undefined) {
    // batch appends "-<variant>" to the name.
    const suffixes =
      command === "batch"
        ? (values.variant as string[]).map(
            (variant) => `-${variant.split("=")[0].trim()}`,
          )
        : [];
    for (const suffix of ["", ...suffixes]) {
      const problem = pptxFilenameProblem(filename, suffix);
      if (problem) {
        throw new Error(
          `Invalid --filename ${JSON.stringify(filename)}: ${problem}`,
        );
      }
    }
  }

  return {
    command,
    main: values.main as string | undefined,
    secondary: values.secondary as string | undefined,
    autoPinyin: values["auto-pinyin"] as boolean,
    output: values.output as string,
    out: values.out as string | undefined,
    filename,
    preset: values.preset as string | undefined,
    previewGrid: values["preview-grid"] as string | undefined,
    previewSlides:
      previewSlides === undefined ? undefined : parseSlideList(previewSlides),
    report: values.report as string | undefined,
    sectionPresets: values["section-preset"] as string[],
    variants: values.variant as string[],
    json: values.json as boolean,
    failOnWarning: values["fail-on-warning"] as boolean,
    strict: values.strict as boolean,
    summary: values.summary as boolean,
    detail: values.detail as boolean,
    help: values.help as boolean,
  };
}

export function showHelp(): void {
  console.log(`
Khen PPT Generator CLI

Usage:
  npx tsx scripts/khen-ppt.ts <command> [options]

Commands:
  check       Validate the lyric files only: fast, lays out no slides
  analyze     Lay out the slides and report on them, without PPTX output
  generate    Analyze, then write the PPTX only if the report is ok
  batch       Generate multiple preset variants from the same lyrics
  presets     List available preset aliases
  override-schema
              Print the inline JSON override schema
  derive-live Derive a live lyrics baseline from the onsite file given by --main

Options:
  --main, -m              Path to main lyrics file
  --secondary, -s         Path to secondary lyrics file
  --auto-pinyin, -y       Auto-generate secondary pinyin from main lyrics
  --preset                Preset for all sections, e.g. "Default Onsite Chinese"
  --section-preset        Section override, e.g. 2=Default Onsite English
  --output, -o            Output directory (default: current directory)
  --filename, -f          Output filename without extension and without a folder
  --out                   (derive-live) File to write the live lyrics to (default: stdout)
  --preview-grid          Path to write preview PNG
  --preview-slides        Only these slides, enlarged, in the --preview-grid PNG,
                          e.g. 3,7-9 (numbers as "slide" in warnings)
  --report                Path to write report JSON
  --json                  Print report JSON to stdout only when --report is not set
  --summary               Print the short summary to stdout instead of the full report
  --strict                Also enforce the service-file conventions (cover per song,
                          lyrics inside sections, no blank lines, file ends with ***)
  --fail-on-warning       Treat warnings as blocking: exit 2 and write no PPTX.
                          Warnings accepted with "@khen-allow: CODE -- reason" in the
                          song do not count.

Output:
  Without --report the full report is printed. With --report the full report goes
  to the file and a short summary is printed. Exit code 0 = ok, 1 = errors,
  2 = warnings with --fail-on-warning.
  --detail                (override-schema) Print full field metadata instead of the simplified summary
  --help, -h              Show this help

Examples:
  npx tsx scripts/khen-ppt.ts analyze \\
    --main lyrics.txt \\
    --preset "Default Onsite Chinese" \\
    --section-preset "2=Default Onsite English" \\
    --auto-pinyin \\
    --report out/report.json

  npx tsx scripts/khen-ppt.ts generate \\
    --main lyrics.txt \\
    --preset onsite-chinese \\
    --section-preset 2=onsite-english \\
    --auto-pinyin \\
    --output out \\
    --filename "20240101 PNW"
`);
}
