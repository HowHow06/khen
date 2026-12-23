import { execFile } from "child_process";
import { mkdir, readFile, stat, writeFile } from "fs/promises";
import path from "path";
import { promisify } from "util";
import { inflateSync } from "zlib";
import { applyFixText } from "../__tests__/helpers/apply-fix";

const execFileAsync = promisify(execFile);

type CliReport = {
  input?: {
    preset?: string | null;
  };
  summary?: {
    slideCount?: number;
  };
  outputs?: {
    pptx?: string;
    previewGrid?: string;
    report?: string;
  };
  overflowSlideIndices?: number[];
  warnings?: Array<Record<string, any>>;
  errors?: Array<Record<string, any>>;
  info?: Array<Record<string, any>>;
  sections?: Array<Record<string, any>>;
};

const rootDir = process.cwd();
const npxBinary = process.platform === "win32" ? "npx.cmd" : "npx";
const runId = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = path.join("tmp", "khen-cli-redo", "test-cli", runId);
const pngSignature = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function runCli(args: string[]) {
  try {
    const result = await execFileAsync(
      npxBinary,
      ["tsx", "scripts/khen-ppt.ts", ...args],
      {
        cwd: rootDir,
        encoding: "utf-8",
        maxBuffer: 20 * 1024 * 1024,
      },
    );

    // With --report the full report goes to the file and stdout carries only
    // the short summary: one object, or one per variant for batch.
    const summary: unknown = JSON.parse(result.stdout);
    const summaries = Array.isArray(summary) ? summary : [summary];
    assert(
      summaries.length > 0 &&
        summaries.every((item) => typeof item?.ok === "boolean"),
      `Expected a JSON summary on stdout when --report is set, but got:\n${result.stdout}`,
    );

    return result;
  } catch (error) {
    const command = `npx tsx scripts/khen-ppt.ts ${args.join(" ")}`;
    if (error && typeof error === "object") {
      const detail = error as {
        message?: string;
        stdout?: string;
        stderr?: string;
      };
      throw new Error(
        [
          `CLI smoke command failed: ${command}`,
          detail.message,
          detail.stdout ? `stdout:\n${detail.stdout}` : "",
          detail.stderr ? `stderr:\n${detail.stderr}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    throw error;
  }
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf-8")) as T;
}

async function assertNonEmptyFile(filePath: string) {
  const fileStat = await stat(filePath);
  assert(fileStat.size > 0, `Expected ${filePath} to be non-empty.`);
}

function paethPredictor(left: number, up: number, upperLeft: number) {
  const estimate = left + up - upperLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceUp = Math.abs(estimate - up);
  const distanceUpperLeft = Math.abs(estimate - upperLeft);

  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpperLeft) {
    return left;
  }
  if (distanceUp <= distanceUpperLeft) {
    return up;
  }
  return upperLeft;
}

function decodePngRgb(buffer: Buffer) {
  assert(
    buffer.subarray(0, pngSignature.length).equals(pngSignature),
    "Expected a PNG file.",
  );

  let offset = pngSignature.length;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }

    offset += length + 12;
  }

  assert(bitDepth === 8, `Unsupported PNG bit depth: ${bitDepth}.`);
  assert(
    colorType === 2 || colorType === 6,
    `Unsupported PNG color type: ${colorType}.`,
  );

  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const stride = width * bytesPerPixel;
  const inflated = inflateSync(Buffer.concat(idatChunks));
  const pixels = Buffer.alloc(width * height * bytesPerPixel);
  let sourceOffset = 0;

  for (let y = 0; y < height; y++) {
    const filter = inflated[sourceOffset++];
    const rowStart = y * stride;
    const previousRowStart = rowStart - stride;

    for (let x = 0; x < stride; x++) {
      const raw = inflated[sourceOffset++];
      const left =
        x >= bytesPerPixel ? pixels[rowStart + x - bytesPerPixel] : 0;
      const up = y > 0 ? pixels[previousRowStart + x] : 0;
      const upperLeft =
        y > 0 && x >= bytesPerPixel
          ? pixels[previousRowStart + x - bytesPerPixel]
          : 0;

      switch (filter) {
        case 0:
          pixels[rowStart + x] = raw;
          break;
        case 1:
          pixels[rowStart + x] = (raw + left) & 0xff;
          break;
        case 2:
          pixels[rowStart + x] = (raw + up) & 0xff;
          break;
        case 3:
          pixels[rowStart + x] = (raw + Math.floor((left + up) / 2)) & 0xff;
          break;
        case 4:
          pixels[rowStart + x] =
            (raw + paethPredictor(left, up, upperLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG filter type: ${filter}.`);
      }
    }
  }

  return {
    width,
    height,
    getPixel: (x: number, y: number) => {
      const pixelOffset = (y * width + x) * bytesPerPixel;
      return {
        r: pixels[pixelOffset],
        g: pixels[pixelOffset + 1],
        b: pixels[pixelOffset + 2],
      };
    },
  };
}

async function assertLivePreviewHasBlackBand(filePath: string) {
  const png = decodePngRgb(await readFile(filePath));
  let firstGreenX = Number.POSITIVE_INFINITY;
  let firstGreenY = Number.POSITIVE_INFINITY;

  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const pixel = png.getPixel(x, y);
      if (pixel.r < 10 && pixel.g > 240 && pixel.b < 10) {
        firstGreenX = Math.min(firstGreenX, x);
        firstGreenY = Math.min(firstGreenY, y);
      }
    }
  }

  assert(
    Number.isFinite(firstGreenX) && Number.isFinite(firstGreenY),
    "Expected live preview to contain green-screen slide pixels.",
  );

  const blackBandPixel = png.getPixel(firstGreenX + 80, firstGreenY + 220);
  assert(
    blackBandPixel.r < 20 && blackBandPixel.g < 20 && blackBandPixel.b < 20,
    "Expected live preview to render the black lower-band background image.",
  );
}

function hasTextWrapWarning(
  report: CliReport,
  expected: {
    lineNumber?: number;
    contentType?: string;
    lineType?: string;
    slideIndex?: number;
    text?: string;
  },
) {
  return (report.warnings ?? []).some((warning) => {
    return (
      warning.code === "TEXT_WRAP" &&
      (expected.lineNumber === undefined ||
        warning.lineNumber === expected.lineNumber) &&
      (expected.contentType === undefined ||
        warning.contentType === expected.contentType) &&
      (expected.lineType === undefined ||
        warning.lineType === expected.lineType) &&
      (expected.slideIndex === undefined ||
        warning.slideIndex === expected.slideIndex) &&
      (expected.text === undefined || warning.text === expected.text)
    );
  });
}

const OVERFLOW_CODES = ["TEXT_WRAP", "TEXT_NEAR_BOUNDARY"];

/**
 * What every rendered report must satisfy: each slide flagged in
 * overflowSlideIndices has a warning naming a line on it, and a line wraps
 * at most once per file, slide and code.
 */
function assertOverflowWarningsComplete(report: CliReport, name: string) {
  const overflow = [
    ...(report.warnings ?? []),
    ...((report as { acknowledged?: Array<Record<string, any>> })
      .acknowledged ?? []),
  ].filter((warning) => OVERFLOW_CODES.includes(warning.code));
  const unexplained = (report.overflowSlideIndices ?? []).filter(
    (slideIndex) =>
      !overflow.some(
        (warning) =>
          warning.slideIndex === slideIndex &&
          typeof warning.lineNumber === "number",
      ),
  );
  assert(
    unexplained.length === 0,
    `${name}: slides ${unexplained.join(", ")} are in overflowSlideIndices but no TEXT_WRAP or TEXT_NEAR_BOUNDARY warning names a line on them.`,
  );
  const keys = overflow.map(
    (warning) =>
      `${warning.code}:${warning.contentType}:${warning.lineNumber}:${warning.slideIndex}`,
  );
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  assert(
    duplicates.length === 0,
    `${name}: repeated overflow warnings for ${[...new Set(duplicates)].join(", ")}.`,
  );
}

/**
 * The second lyric line of a slide is mapped as "skipped" (merged onto the
 * first line's slide). When it wraps, the warning must still name it.
 */
async function runMergedLineWrapSmoke() {
  const reportPath = path.join(outputDir, "wrap-merged-line-report.json");
  await runCli([
    "analyze",
    "--main",
    "__tests__/fixtures/cli/wrap-merged-line.txt",
    "--preset",
    "Default Onsite Chinese",
    "--auto-pinyin",
    "--report",
    reportPath,
    "--json",
  ]);
  const report = await readJson<CliReport>(reportPath);
  assertOverflowWarningsComplete(report, "wrap-merged-line");
  assert(
    hasTextWrapWarning(report, {
      lineNumber: 7,
      contentType: "main",
      slideIndex: 2,
      text: "Our hearts will cry these bones will sing",
    }),
    `Expected TEXT_WRAP for line 7 on slide 2, but got:\n${JSON.stringify(report.warnings, null, 2)}`,
  );
}

/**
 * PowerPoint wraps inside the text box's 0.1in side insets. At 56pt line 7
 * is narrower than the 10in box but wider than the 9.8in inside the insets,
 * so PowerPoint breaks it after 降; the check must say so.
 */
async function runTextboxInsetWrapSmoke() {
  const reportPath = path.join(outputDir, "wrap-textbox-inset-report.json");
  await runCli([
    "analyze",
    "--main",
    "__tests__/fixtures/cli/wrap-textbox-inset.txt",
    "--preset",
    "Default Onsite Chinese",
    "--auto-pinyin",
    "--report",
    reportPath,
    "--json",
  ]);
  const report = await readJson<CliReport>(reportPath);
  assertOverflowWarningsComplete(report, "wrap-textbox-inset");
  assert(
    fontWarnings(report).length === 1 &&
      hasTextWrapWarning(report, {
        lineNumber: 7,
        contentType: "main",
        slideIndex: 2,
        text: "耶稣基督我们的神 今日降生",
      }),
    `Expected one TEXT_WRAP, for line 7 on slide 2, but got:\n${JSON.stringify(report.warnings, null, 2)}`,
  );
}

/**
 * Auto pinyin separates phrases with three spaces, and the slide shows all
 * three. The single-line width must count them: this pinyin line fills the
 * live lyric bar from edge to edge, although with the spaces collapsed it
 * would measure under the threshold.
 */
async function runPinyinSpacingNearBoundarySmoke() {
  const reportPath = path.join(outputDir, "near-boundary-pinyin-report.json");
  await runCli([
    "analyze",
    "--main",
    "__tests__/fixtures/cli/near-boundary-pinyin-spacing.txt",
    "--preset",
    "Default Live Chinese",
    "--auto-pinyin",
    "--report",
    reportPath,
    "--json",
  ]);
  const report = await readJson<CliReport>(reportPath);
  assertOverflowWarningsComplete(report, "near-boundary-pinyin-spacing");
  const flagged = (report.warnings ?? []).filter(
    (warning) => warning.code === "TEXT_NEAR_BOUNDARY",
  );
  assert(
    flagged.length === 1 &&
      flagged[0].lineNumber === 4 &&
      flagged[0].contentType === "secondary" &&
      flagged[0].slideIndex === 2,
    `Expected one TEXT_NEAR_BOUNDARY, for the pinyin of line 4 on slide 2, but got:\n${JSON.stringify(report.warnings, null, 2)}`,
  );
}

/**
 * English covers are drawn in Candara Bold. This all-caps title fits on one
 * line in Candara Bold, but the default font a machine without Candara falls
 * back to (Times on macOS) draws it about 18% wider and it wraps. With Candara
 * bundled the result must be the same on every machine: no warning.
 */
async function runBundledCandaraCoverSmoke() {
  const reportPath = path.join(outputDir, "cover-candara-caps-report.json");
  await runCli([
    "analyze",
    "--main",
    "__tests__/fixtures/cli/cover-candara-caps.txt",
    "--preset",
    "Default Onsite English",
    "--report",
    reportPath,
    "--json",
  ]);
  const report = await readJson<CliReport>(reportPath);
  assert(
    fontWarnings(report).length === 0,
    `Expected no TEXT_WRAP / TEXT_NEAR_BOUNDARY for a cover title that fits in Candara Bold, but got:\n${JSON.stringify(fontWarnings(report), null, 2)}`,
  );
  const missing = (report.info ?? []).filter(
    (item) => item.code === "TEXT_FONT_MISSING",
  );
  assert(
    missing.length === 0,
    `Expected every bundled font to load, but got:\n${JSON.stringify(missing, null, 2)}`,
  );
}

/**
 * The font CSS the measurement page and the preview grid embed must carry
 * Candara regular and bold, served from the files in public/fonts.
 */
async function runBundledCandaraFontCssSmoke() {
  const { loadBundledFontCSS } = await import("./preview-image-generator");
  const { css, missing } = await loadBundledFontCSS();
  assert(
    missing.length === 0,
    `Expected every bundled font file to be readable, missing: ${missing.join(", ")}`,
  );
  const faces = css.match(/@font-face\s*{[^}]*}/g) ?? [];
  for (const { weight, file } of [
    { weight: /font-weight:\s*(400|normal)\s*;/, file: "Candara.woff2" },
    { weight: /font-weight:\s*(700|bold)\s*;/, file: "Candara_Bold.woff2" },
  ]) {
    const expected = (
      await readFile(path.join(rootDir, "public", "fonts", file))
    ).toString("base64");
    const face = faces.find(
      (candidate) =>
        /font-family:\s*"Candara"\s*;/.test(candidate) &&
        weight.test(candidate),
    );
    assert(face, `Expected an embedded @font-face for Candara (${file}).`);
    assert(
      face.includes(`url("data:font/woff2;base64,${expected}")`),
      `Expected the Candara @font-face to embed public/fonts/${file}.`,
    );
  }
}

/**
 * This pinyin line fills 96% of the live lyric bar, just under the 97%
 * threshold. With Linux font hinting left on it measures 97.6% and warns, so
 * the same file would pass on one machine and fail on another.
 */
async function runHintingIndependentWidthSmoke() {
  const reportPath = path.join(outputDir, "near-boundary-hinting-report.json");
  await runCli([
    "analyze",
    "--main",
    "__tests__/fixtures/cli/near-boundary-just-under.txt",
    "--preset",
    "Default Live Chinese",
    "--auto-pinyin",
    "--report",
    reportPath,
    "--json",
  ]);
  const report = await readJson<CliReport>(reportPath);
  assert(
    (report.warnings ?? []).length === 0,
    `Expected no warnings for a line at 96% of the bar, but got:\n${JSON.stringify(report.warnings, null, 2)}`,
  );
}

async function runAnalyzeSmoke() {
  const previewPath = path.join(outputDir, "preview.png");
  const reportPath = path.join(outputDir, "analyze-report.json");

  await runCli([
    "analyze",
    "--main",
    "__tests__/fixtures/cli/wrap-error.txt",
    "--preset",
    "Default Onsite Chinese",
    "--section-preset",
    "2=Default Onsite English",
    "--auto-pinyin",
    "--preview-grid",
    previewPath,
    "--report",
    reportPath,
    "--json",
  ]);

  await assertNonEmptyFile(previewPath);
  await assertNonEmptyFile(reportPath);

  const report = await readJson<CliReport>(reportPath);
  assert((report.errors ?? []).length === 0, "Analyze report has errors.");
  assertOverflowWarningsComplete(report, "wrap-error");
  assert(
    report.outputs?.previewGrid === previewPath,
    "Analyze report did not record the preview grid path.",
  );
  assert(
    report.outputs?.report === reportPath,
    "Analyze report did not record the report path.",
  );
  assert(
    hasTextWrapWarning(report, {
      lineNumber: 4,
      contentType: "main",
      slideIndex: 2,
    }),
    "Expected TEXT_WRAP warning for line 4 main lyrics.",
  );
  assert(
    hasTextWrapWarning(report, {
      lineNumber: 4,
      contentType: "secondary",
      slideIndex: 2,
    }),
    "Expected TEXT_WRAP warning for line 4 secondary lyrics.",
  );
  assert(
    hasTextWrapWarning(report, {
      contentType: "main",
      lineType: "cover",
      text: "What a friend we have in Jesus",
    }),
    "Expected TEXT_WRAP warning for the English cover text.",
  );
  assert(
    (report.overflowSlideIndices ?? []).includes(2) &&
      (report.overflowSlideIndices ?? []).some((slideIndex) => slideIndex > 2),
    "Expected overflowSlideIndices to include slide 2 and a later wrapped slide.",
  );
}

const textOverlapWarnings = (report: CliReport) =>
  (report.warnings ?? []).filter((warning) => warning.code === "TEXT_OVERLAP");

type ExpectedOverlap = {
  lineNumber: number;
  slideIndex: number;
  contentType: "main" | "secondary";
  lineType: "cover" | "normal";
};

/**
 * Rendered TEXT_OVERLAP cases. Each fixture is analyzed with the onsite
 * Chinese preset; the warnings must be exactly the expected ones.
 */
const TEXT_OVERLAP_CASES: Array<{
  name: string;
  args: string[];
  expected: ExpectedOverlap[];
}> = [
  {
    // A 19-character title at 80pt on a 10in slide wraps under any font.
    name: "cover-overlap",
    args: [
      "--main",
      "__tests__/fixtures/cli/cover-overlap.txt",
      "--auto-pinyin",
    ],
    expected: [
      { lineNumber: 2, slideIndex: 1, contentType: "main", lineType: "cover" },
    ],
  },
  {
    name: "cover-no-overlap",
    args: [
      "--main",
      "__tests__/fixtures/cli/cover-no-overlap.txt",
      "--auto-pinyin",
    ],
    expected: [],
  },
  {
    // Split at a phrase boundary, but two lines at the preset's sizes still
    // reach the secondary title.
    name: "cover-overlap-split",
    args: [
      "--main",
      "__tests__/fixtures/cli/cover-overlap-split.txt",
      "--auto-pinyin",
    ],
    expected: [
      { lineNumber: 3, slideIndex: 1, contentType: "main", lineType: "cover" },
    ],
  },
  {
    // The same split title with the cover override the suggestion gives.
    name: "cover-overlap-split-override",
    args: [
      "--main",
      "__tests__/fixtures/cli/cover-overlap-split-override.txt",
      "--auto-pinyin",
    ],
    expected: [],
  },
  {
    // A long translation wraps up into the short main line: the secondary
    // file's line is the one to change.
    name: "overlap-secondary-wraps",
    args: [
      "--main",
      "__tests__/fixtures/cli/overlap-secondary-wraps.txt",
      "--secondary",
      "__tests__/fixtures/cli/overlap-secondary-wraps_secondary.txt",
    ],
    expected: [
      {
        lineNumber: 5,
        slideIndex: 2,
        contentType: "secondary",
        lineType: "normal",
      },
    ],
  },
  {
    // Line 5 wraps into its own pinyin; on slide 3, line 8 wraps into its own
    // pinyin and the pinyin of line 7 above it: one warning per wrapping line.
    name: "overlap-content-wrap",
    args: [
      "--main",
      "__tests__/fixtures/cli/overlap-content-wrap.txt",
      "--auto-pinyin",
    ],
    expected: [
      { lineNumber: 5, slideIndex: 2, contentType: "main", lineType: "normal" },
      { lineNumber: 8, slideIndex: 3, contentType: "main", lineType: "normal" },
    ],
  },
];

async function runTextOverlapSmoke() {
  for (const { name, args, expected } of TEXT_OVERLAP_CASES) {
    const reportPath = path.join(outputDir, `${name}-report.json`);
    await runCli([
      "analyze",
      ...args,
      "--preset",
      "Default Onsite Chinese",
      "--report",
      reportPath,
      "--json",
    ]);
    const report = await readJson<CliReport>(reportPath);
    assertOverflowWarningsComplete(report, name);
    const actual = textOverlapWarnings(report).map(
      ({ lineNumber, slideIndex, contentType, lineType }) => ({
        lineNumber,
        slideIndex,
        contentType,
        lineType,
      }),
    );
    assert(
      JSON.stringify(actual) === JSON.stringify(expected),
      `${name}: expected TEXT_OVERLAP warnings\n${JSON.stringify(expected)}\nbut got\n${JSON.stringify(textOverlapWarnings(report), null, 2)}`,
    );
    assert(
      textOverlapWarnings(report).every(
        (warning) => typeof warning.suggestion === "string",
      ),
      `${name}: every TEXT_OVERLAP warning needs a suggestion.`,
    );
    const measurementProblems = (report.info ?? []).filter((item) =>
      ["TEXT_FONT_MISSING", "TEXT_OVERLAP_SKIPPED"].includes(item.code),
    );
    assert(
      measurementProblems.length === 0,
      `${name}: the text measurement reported a problem:\n${JSON.stringify(measurementProblems, null, 2)}`,
    );
  }
}

/** Number of green (live preset) slides crossed by the vertical line at x. */
function countGreenSlidesAt(png: ReturnType<typeof decodePngRgb>, x: number) {
  let runs = 0;
  let inGreen = false;
  for (let y = 0; y < png.height; y++) {
    const pixel = png.getPixel(x, y);
    const green = pixel.r < 10 && pixel.g > 240 && pixel.b < 10;
    if (green && !inGreen) runs++;
    inGreen = green;
  }
  return runs;
}

/**
 * --preview-slides draws only the chosen slides, 960px wide, two to a row
 * (one column for a single slide).
 */
async function runPreviewSlidesSmoke() {
  const cases = [
    { slides: "1,3-4", width: 2 * 960 + 20 + 80, perColumn: [2, 1] },
    { slides: "2", width: 960 + 80, perColumn: [1] },
  ];
  for (const { slides, width, perColumn } of cases) {
    const previewPath = path.join(outputDir, `preview-slides-${slides}.png`);
    await runCli([
      "analyze",
      "--main",
      "__tests__/fixtures/cli/near-boundary-pinyin-spacing.txt",
      "--preset",
      "Default Live Chinese",
      "--auto-pinyin",
      "--preview-grid",
      previewPath,
      "--preview-slides",
      slides,
      "--report",
      path.join(outputDir, `preview-slides-${slides}.json`),
    ]);
    const png = decodePngRgb(await readFile(previewPath));
    assert(
      png.width === width,
      `--preview-slides ${slides}: expected an image ${width}px wide, got ${png.width}px.`,
    );
    // 10px inside the left edge of each column, left of the live lyric bar.
    const counted = perColumn.map((_, column) =>
      countGreenSlidesAt(png, 40 + column * (960 + 20) + 10),
    );
    assert(
      JSON.stringify(counted) === JSON.stringify(perColumn),
      `--preview-slides ${slides}: expected slides per column ${JSON.stringify(perColumn)}, got ${JSON.stringify(counted)}.`,
    );
    assert(
      png.height > 540 * perColumn[0] && png.height < 640 * perColumn[0] + 300,
      `--preview-slides ${slides}: unexpected image height ${png.height}px.`,
    );
  }
}

type FontSuggestion = {
  song: number;
  file: string;
  setting: string;
  scope: "song" | "slide";
  slideOverrideLine?: number;
  insertAboveLine?: number;
  currentSize: number;
  fitSize: number | null;
  slides: number[];
  fix: string;
};

const fontWarnings = (report: CliReport) =>
  (report.warnings ?? []).filter((warning) =>
    OVERFLOW_CODES.includes(warning.code),
  );

/**
 * fontSuggestions must agree with a real run: the lyrics with the entry's
 * `fix` applied as written give no TEXT_WRAP / TEXT_NEAR_BOUNDARY, and with
 * one point more they still do. One slide too wide gets a new slide
 * override line (`scope: "slide"`), two or more the song's line.
 */
const FONT_SUGGESTION_CASES: Array<{
  name: string;
  main: string;
  preset: string;
  expected: Omit<FontSuggestion, "fitSize" | "slides" | "fix">;
}> = [
  {
    // Pinyin near the edge of the live lyric bar; shares its slide with a
    // second line. The song has no settings line yet.
    name: "near-boundary-pinyin-spacing",
    main: "__tests__/fixtures/cli/near-boundary-pinyin-spacing.txt",
    preset: "Default Live Chinese",
    expected: {
      song: 1,
      file: "secondary",
      setting: "content.secondary.text.fontSize",
      scope: "slide",
      insertAboveLine: 4,
      currentSize: 18,
    },
  },
  {
    // An English line that wraps as the second line of a slide; the song
    // already has a settings line with the English preset.
    name: "wrap-merged-line",
    main: "__tests__/fixtures/cli/wrap-merged-line.txt",
    preset: "Default Onsite Chinese",
    expected: {
      song: 1,
      file: "main",
      setting: "content.main.text.fontSize",
      scope: "slide",
      insertAboveLine: 6,
      currentSize: 44,
    },
  },
  {
    // The same wrapping line on two slides: the song's line.
    name: "wrap-merged-line-two-slides",
    main: "__tests__/fixtures/cli/wrap-merged-line-two-slides.txt",
    preset: "Default Onsite Chinese",
    expected: {
      song: 1,
      file: "main",
      setting: "content.main.text.fontSize",
      scope: "song",
      insertAboveLine: undefined,
      currentSize: 44,
    },
  },
];

async function runFontSuggestionSmoke() {
  for (const { name, main, preset, expected } of FONT_SUGGESTION_CASES) {
    const analyze = async (mainPath: string, label: string) => {
      const reportPath = path.join(outputDir, `font-${name}-${label}.json`);
      await runCli([
        "analyze",
        "--main",
        mainPath,
        "--preset",
        preset,
        "--auto-pinyin",
        "--report",
        reportPath,
      ]);
      return readJson<CliReport & { fontSuggestions?: FontSuggestion[] }>(
        reportPath,
      );
    };

    const report = await analyze(main, "original");
    const suggestions = report.fontSuggestions ?? [];
    const suggestion = suggestions[0];
    assert(
      suggestions.length === 1 &&
        Object.entries(expected).every(
          ([key, value]) => suggestion[key as keyof FontSuggestion] === value,
        ) &&
        typeof suggestion.fitSize === "number",
      `${name}: expected one font suggestion like ${JSON.stringify(expected)} with a fitSize, got ${JSON.stringify(suggestions)}`,
    );
    const fitSize = suggestion.fitSize as number;
    const fixed = applyFixText(await readFile(main, "utf-8"), suggestion.fix);
    const sizeIn = `"fontSize":${fitSize}}`;
    assert(
      fixed.includes(sizeIn),
      `${name}: the fix does not write ${sizeIn}: ${suggestion.fix}`,
    );

    // One point more, written where the fix wrote the size: on a new slide
    // override that is the inserted line, directly above `insertAboveLine`.
    const oneMore = (() => {
      const sizeOneMore = `"fontSize":${fitSize + 1}}`;
      if (suggestion.insertAboveLine === undefined) {
        return fixed.replace(sizeIn, sizeOneMore);
      }
      const lines = fixed.split("\n");
      const index = suggestion.insertAboveLine - 1;
      assert(
        lines[index]?.startsWith('{"$scope":"slide"') &&
          lines[index].includes(sizeIn),
        `${name}: no inserted slide override with ${sizeIn} above line ${suggestion.insertAboveLine}: ${lines[index]}`,
      );
      lines[index] = lines[index].replace(sizeIn, sizeOneMore);
      return lines.join("\n");
    })();

    for (const [size, text, shouldWarn] of [
      [fitSize, fixed, false],
      [fitSize + 1, oneMore, true],
    ] as const) {
      const mainPath = path.join(outputDir, `font-${name}-${size}.txt`);
      await writeFile(mainPath, text);
      const rerun = await analyze(mainPath, String(size));
      assert(
        fontWarnings(rerun).length > 0 === shouldWarn &&
          (rerun.errors ?? []).length === 0,
        `${name}: at ${size}pt (fitSize ${fitSize}) expected ${shouldWarn ? "a" : "no"} TEXT_WRAP / TEXT_NEAR_BOUNDARY and no errors, got ${JSON.stringify([...(rerun.errors ?? []), ...fontWarnings(rerun)])}`,
      );
    }
  }
}

async function runBatchSmoke() {
  const reportPath = path.join(outputDir, "batch-report.json");
  const previewPath = path.join(outputDir, "batch-preview.png");

  await runCli([
    "batch",
    "--main",
    "__tests__/fixtures/cli/mixed-input.txt",
    "--auto-pinyin",
    "--section-preset",
    "2=Default Onsite English",
    "--variant",
    "onsite=onsite-chinese",
    "--variant",
    "live=live-chinese",
    "--output",
    outputDir,
    "--filename",
    "batch-fixture",
    "--preview-grid",
    previewPath,
    "--report",
    reportPath,
    "--json",
  ]);

  await assertNonEmptyFile(reportPath);

  const reports = await readJson<CliReport[]>(reportPath);
  assert(Array.isArray(reports), "Batch report should be an array.");
  assert(reports.length === 2, "Batch report should contain two variants.");

  reports.forEach((report, index) => {
    assert(
      (report.errors ?? []).length === 0,
      `Batch variant ${index + 1} has errors.`,
    );
    assert(
      report.outputs?.pptx,
      `Batch variant ${index + 1} did not record a PPTX output path.`,
    );
    assert(
      report.outputs?.previewGrid,
      `Batch variant ${index + 1} did not record a preview grid output path.`,
    );
    assert(
      (report.summary?.slideCount ?? 0) > 0,
      `Batch variant ${index + 1} should generate at least one slide.`,
    );
  });

  for (const report of reports) {
    await assertNonEmptyFile(report.outputs!.pptx!);
    await assertNonEmptyFile(report.outputs!.previewGrid!);
  }

  const pptxNames = reports.map((report) =>
    path.basename(report.outputs!.pptx!),
  );
  assert(
    pptxNames.join(" ") === "batch-fixture-onsite.pptx batch-fixture-live.pptx",
    `Expected the PPTX files to be named --filename-<variant>.pptx with no preset suffix, got ${pptxNames.join(", ")}.`,
  );

  const liveReport = reports.find(
    (report) => report.input?.preset === "liveChinesePreset",
  );
  assert(liveReport?.outputs?.previewGrid, "Expected a live variant report.");
  await assertLivePreviewHasBlackBand(liveReport.outputs.previewGrid);
}

async function main() {
  await mkdir(outputDir, { recursive: true });
  await runAnalyzeSmoke();
  await runTextOverlapSmoke();
  await runMergedLineWrapSmoke();
  await runTextboxInsetWrapSmoke();
  await runPinyinSpacingNearBoundarySmoke();
  await runHintingIndependentWidthSmoke();
  await runBundledCandaraFontCssSmoke();
  await runBundledCandaraCoverSmoke();
  await runPreviewSlidesSmoke();
  await runFontSuggestionSmoke();
  await runBatchSmoke();
  console.log(`CLI smoke tests passed. Outputs: ${outputDir}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
