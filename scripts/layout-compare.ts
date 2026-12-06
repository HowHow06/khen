#!/usr/bin/env npx tsx
/**
 * Old-vs-new layout comparison for refactors that must not change output.
 *
 * Runs every lyric file of a lyrics shelf (and the lyric fixtures of this
 * repo, including __tests__/fixtures/layout-edge-cases) through two checkouts of Khen (a
 * reference checkout and this one) and compares, per file and preset:
 *
 * - the CLI path (`generateWorkflow`): report (ok, rendered, summary, sections,
 *   lineMappings, diagnostic codes), the preview config and overflow inputs
 *   handed to the overflow detector, and every part of the written PPTX;
 * - the web path (`generatePreviewConfig` and `createPptInstance` after the
 *   same preprocessing as `generatePpt`): preview config, line mappings,
 *   sections info and every part of the PPTX.
 *
 * Nothing is rendered in a browser; the overflow detector is a stub that only
 * records its inputs.
 *
 *   npx tsx scripts/layout-compare.ts --base ../planner-base --shelf ~/Projects/lyrics-shelf
 *   npx tsx scripts/layout-compare.ts --base ../planner-base --only "version-3/2026" --full
 *
 * `--only` keeps files whose shelf path contains the text. `--full` keeps long
 * entries (slide XML) in full instead of as a hash, to see what differs.
 * `--keep` keeps the digests (JSON lines) in the temp directory.
 *
 * `--base` and `--head` default to this checkout, so running with neither
 * compares this checkout with itself (a determinism check). Exit code 1 when
 * anything differs.
 *
 * Internally each checkout is digested by a child process started in that
 * checkout (`--digest`), so each one resolves its own `@/` imports and
 * node_modules.
 */
import { spawn } from "child_process";
import { createHash } from "crypto";
import { createWriteStream, existsSync, readdirSync, statSync } from "fs";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { createRequire } from "module";
import os from "os";
import path from "path";

type Combination = {
  key: string;
  main: string;
  secondary?: string;
  autoPinyin: boolean;
  preset: string;
  presetExport: string;
};

const PRESETS = [
  { name: "Default Onsite Chinese", exportName: "onsiteChinesePreset", chinese: true },
  { name: "Default Live Chinese", exportName: "liveChinesePreset", chinese: true },
  { name: "Default Onsite English", exportName: "onsiteEnglishPreset", chinese: false },
  { name: "Default Live English", exportName: "liveEnglishPreset", chinese: false },
];

const SHELF_DIRS = ["version-3", "version-2", "version-1", "legacy-version"];
/** Fixtures of this repo that are compared too: edge cases the shelf lacks. */
const REPO_FIXTURE_DIRS = [
  "__tests__/fixtures/lyrics",
  "__tests__/fixtures/cli",
  "__tests__/fixtures/layout-edge-cases",
];
/** `a_secondary.txt` (shelf) or `a-secondary.txt` (fixtures) is the secondary file of `a.txt`. */
const SECONDARY_SUFFIXES = ["_secondary.txt", "-secondary.txt"];

function listLyricFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return listLyricFiles(full);
      if (name.endsWith(".md") || name.endsWith(".json")) return [];
      if (SECONDARY_SUFFIXES.some((suffix) => name.endsWith(suffix))) return [];
      return [full];
    });
}

function listCombinations(shelf: string, repo: string, only?: string): Combination[] {
  const combinations: Combination[] = [];
  const sources = [
    ...SHELF_DIRS.map((dir) => ({ root: shelf, dir: path.join(shelf, dir) })),
    ...REPO_FIXTURE_DIRS.map((dir) => ({ root: repo, dir: path.join(repo, dir) })),
  ];
  for (const source of sources) {
    for (const main of listLyricFiles(source.dir)) {
      const rel = path.relative(source.root, main);
      if (only && !rel.includes(only)) continue;
      const sibling = SECONDARY_SUFFIXES.map((suffix) =>
        main.replace(/\.txt$/, suffix),
      ).find((candidate) => main.endsWith(".txt") && existsSync(candidate));
      for (const preset of PRESETS) {
        const modes: Array<{ label: string; secondary?: string; autoPinyin: boolean }> =
          [{ label: preset.chinese ? "pinyin" : "plain", autoPinyin: preset.chinese }];
        if (sibling) modes.push({ label: "secondary", secondary: sibling, autoPinyin: false });
        for (const mode of modes) {
          combinations.push({
            key: `${rel} | ${preset.name} | ${mode.label}`,
            main,
            secondary: mode.secondary,
            autoPinyin: mode.autoPinyin,
            preset: preset.name,
            presetExport: preset.exportName,
          });
        }
      }
    }
  }
  return combinations;
}

const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

/** Canonical JSON: sorted keys, long strings (image data) replaced by a hash. */
function canonical(value: unknown): unknown {
  if (typeof value === "string") {
    return value.length > 300 ? `<${value.length} chars sha=${sha(value)}>` : value;
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** One canonical JSON string per slide, plus the master slides. */
function digestPreview(preview: any): string[] {
  if (!preview) return [];
  return [
    `layout ${JSON.stringify(canonical(preview.layout))}`,
    `masters ${JSON.stringify(canonical(preview.masterSlides))}`,
    ...(preview.slides ?? []).map(
      (slide: unknown, index: number) => `slide ${index + 1} ${JSON.stringify(canonical(slide))}`,
    ),
  ];
}

/** Every part of the PPTX: XML in full (timestamps removed), media by hash. */
async function digestPptx(JSZip: any, buffer: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files)
    .filter((name) => !zip.files[name].dir)
    .sort();
  const parts: string[] = [];
  for (const name of names) {
    if (/\.(xml|rels)$/.test(name)) {
      const xml = (await zip.file(name).async("string"))
        .replace(/<dcterms:created[^>]*>[^<]*<\/dcterms:created>/, "")
        .replace(/<dcterms:modified[^>]*>[^<]*<\/dcterms:modified>/, "")
        // pptxgenjs gives every section a random GUID.
        .replace(/(<p14:section [^>]*id=")\{[0-9a-f-]+\}/g, "$1{section}");
      parts.push(`${name}\n${xml}`);
    } else {
      parts.push(`${name} sha=${sha(await zip.file(name).async("uint8array"))}`);
    }
  }
  return parts;
}

function errorText(error: unknown) {
  return `ERROR ${error instanceof Error ? error.message : String(error)}`;
}

/** Runs inside a checkout (cwd) and writes the digest of every combination. */
async function runDigest(combinationsPath: string, outPath: string, full: boolean) {
  const root = process.cwd();
  const requireFromRoot = createRequire(path.join(root, "package.json"));
  const JSZip = requireFromRoot("jszip");
  const load = (relative: string) => import(path.join(root, relative));

  // Same order as loadRuntimeModules in scripts/cli/workflow.ts.
  await load("lib/constant/ppt-generator.ts");
  const { parseLyrics } = await load("lib/lyrics/index.ts");
  void parseLyrics;
  const { createPptInstance } = await load("lib/utils/ppt-generator/ppt-generation.ts");
  const { generatePreviewConfig } = await load("lib/utils/ppt-generator/ppt-preview.ts");
  const { getPinyin } = await load("lib/utils/pinyin.ts");
  const { LineToSlideMapper } = await load("lib/utils/ppt-generator/line-to-slide-mapper.ts");
  const { mergeOverwritesFromLyrics } = await load("lib/utils/ppt-generator/settings-diff.ts");
  const { combineWithDefaultSettings } = await load("lib/utils/ppt-generator/settings-generator.ts");
  const { removeLinesNotRendered } = await load("lib/lyrics/parse.ts");
  const presets = await load("lib/presets/ppt-generator.ts");
  const { generateWorkflow } = await load("scripts/cli/workflow.ts");

  const combinations: Combination[] = JSON.parse(await readFile(combinationsPath, "utf-8"));
  const stream = createWriteStream(outPath);
  // Long entries (slide XML) are kept as a hash unless --full is given, so a
  // sweep over every file stays small. Rerun one file with --full to see them.
  const compact = (entry: string) =>
    full || entry.length <= 600
      ? entry
      : `${entry.slice(0, 200)} ... <${entry.length} chars sha=${sha(entry)}>`;
  const tmp = await mkdtemp(path.join(os.tmpdir(), "khen-layout-compare-"));

  // Silence console noise from the generator; errors are recorded per run.
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalLog = console.log;
  console.error = console.warn = console.log = () => {};

  try {
    let done = 0;
    for (const combo of combinations) {
      const out: string[] = [];

      // CLI path.
      try {
        let detectorInput: any = null;
        const outputDir = path.join(tmp, String(done));
        const report = await generateWorkflow({
          main: combo.main,
          secondary: combo.secondary,
          autoPinyin: combo.autoPinyin,
          preset: combo.preset,
          output: outputDir,
          filename: "out",
          sectionPresets: [],
          textOverflowDetector: async (input: any) => {
            detectorInput = input;
            return { warnings: [], overflowSlideIndices: [] };
          },
        });
        const codes = (list: any[]) =>
          list.map((d) => `${d.type}:${d.code}:${d.contentType ?? ""}:${d.lineNumber ?? ""}`);
        out.push(
          `cli.rendered ${report.rendered} written=${Boolean(report.outputs.pptx)}`,
          `cli.report ${JSON.stringify(
            canonical({
              ok: report.ok,
              rendered: report.rendered,
              summary: report.summary,
              errors: codes(report.errors),
              warnings: codes(report.warnings),
              acknowledged: codes(report.acknowledged),
              info: codes(report.info),
            }),
          )}`,
          `cli.sections ${JSON.stringify(canonical(report.sections))}`,
          ...report.lineMappings.map((m: unknown) => `cli.lineMapping ${JSON.stringify(canonical(m))}`),
        );
        if (detectorInput) {
          out.push(
            ...digestPreview(detectorInput.previewConfig).map((line) => `cli.preview ${line}`),
            ...detectorInput.lineMappings.map(
              (m: unknown) => `cli.detector.lineMapping ${JSON.stringify(canonical(m))}`,
            ),
            `cli.detector.mainLines ${JSON.stringify(detectorInput.mainLines)}`,
            `cli.detector.secondaryLines ${JSON.stringify(detectorInput.secondaryLines)}`,
            `cli.detector.contentWidth ${JSON.stringify(detectorInput.contentWidthPxBySlideIdx)}`,
          );
        }
        if (report.outputs.pptx) {
          const buffer = await readFile(report.outputs.pptx);
          out.push(...(await digestPptx(JSZip, buffer)).map((p) => `cli.pptx ${p}`));
        }
        await rm(outputDir, { recursive: true, force: true });
      } catch (error) {
        out.push(`cli ${errorText(error)}`);
      }

      // Web path.
      try {
        const mainText = await readFile(combo.main, "utf-8");
        const secondaryText = combo.secondary
          ? await readFile(combo.secondary, "utf-8")
          : combo.autoPinyin
            ? getPinyin({ text: mainText, hasTone: false })
            : mainText;
        const settingValues = combineWithDefaultSettings(presets[combo.presetExport]);

        try {
          const lineMapper = new LineToSlideMapper();
          const preview = await generatePreviewConfig({
            settingValues,
            primaryLyric: mainText,
            secondaryLyric: secondaryText,
            lineMapper,
          });
          out.push(
            ...digestPreview(preview).map((line) => `web.preview ${line}`),
            ...lineMapper
              .getAllMappings()
              .map((m: unknown) => `web.lineMapping ${JSON.stringify(canonical(m))}`),
          );
        } catch (error) {
          out.push(`web.preview ${errorText(error)}`);
        }

        try {
          // What generatePpt does before writing the file.
          const merged = mergeOverwritesFromLyrics(settingValues, mainText);
          const { pres, sectionsInfo } = await createPptInstance({
            settingValues: merged,
            primaryLyric: removeLinesNotRendered(mainText),
            secondaryLyric: removeLinesNotRendered(secondaryText),
          });
          out.push(`web.sectionsInfo ${JSON.stringify(canonical(sectionsInfo))}`);
          const buffer = await pres.write({ outputType: "nodebuffer" });
          out.push(...(await digestPptx(JSZip, buffer)).map((p) => `web.pptx ${p}`));
        } catch (error) {
          out.push(`web.pptx ${errorText(error)}`);
        }
      } catch (error) {
        out.push(`web ${errorText(error)}`);
      }

      stream.write(`${JSON.stringify({ key: combo.key, out: out.map(compact) })}\n`);
      done++;
      if (done % 50 === 0) {
        process.stderr.write(`  ${path.basename(root)}: ${done}/${combinations.length}\n`);
      }
    }
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
    console.log = originalLog;
    await rm(tmp, { recursive: true, force: true });
  }

  await new Promise((resolve) => stream.end(resolve));
}

async function readDigest(file: string): Promise<Record<string, string[]>> {
  const results: Record<string, string[]> = {};
  for (const line of (await readFile(file, "utf-8")).split("\n")) {
    if (!line) continue;
    const { key, out } = JSON.parse(line);
    results[key] = out;
  }
  return results;
}

function runChild(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tsx = path.join(cwd, "node_modules", ".bin", "tsx");
    const child = spawn(tsx, [__filename, ...args], {
      cwd,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`digest in ${cwd} exited with ${code}`)),
    );
  });
}

/** First differing entry of two digests, for the report. */
function firstDifference(a: string[], b: string[]): string {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) {
      const clip = (s: string | undefined) => {
        if (s === undefined) return "(missing)";
        if (s.length <= 400) return s;
        // Show the region around the first differing character.
        const other = s === a[i] ? (b[i] ?? "") : (a[i] ?? "");
        let at = 0;
        while (at < s.length && s[at] === other[at]) at++;
        return `${s.slice(0, 80)} ... ${s.slice(Math.max(0, at - 150), at + 150)}`;
      };
      return `    entry ${i}\n    base: ${clip(a[i])}\n    head: ${clip(b[i])}`;
    }
  }
  return "    (identical)";
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };

  if (args[0] === "--digest") {
    await runDigest(args[1], args[2], args[3] === "--full");
    return;
  }

  const here = path.resolve(__dirname, "..");
  const base = path.resolve(option("--base") ?? here);
  const head = path.resolve(option("--head") ?? here);
  const shelf = path.resolve(
    option("--shelf") ?? path.join(os.homedir(), "Projects", "lyrics-shelf"),
  );
  const combinations = listCombinations(shelf, here, option("--only"));
  const files = new Set(combinations.map((c) => c.main)).size;
  console.log(
    `Comparing ${combinations.length} file x preset combinations (${files} files)\n  base: ${base}\n  head: ${head}`,
  );

  const tmp = await mkdtemp(path.join(os.tmpdir(), "khen-layout-compare-"));
  const combinationsPath = path.join(tmp, "combinations.json");
  await writeFile(combinationsPath, JSON.stringify(combinations));
  const baseOut = path.join(tmp, "base.jsonl");
  const headOut = path.join(tmp, "head.jsonl");
  const fullFlag = args.includes("--full") ? ["--full"] : [];
  const started = Date.now();
  await Promise.all([
    runChild(base, ["--digest", combinationsPath, baseOut, ...fullFlag]),
    runChild(head, ["--digest", combinationsPath, headOut, ...fullFlag]),
  ]);

  const baseResults = await readDigest(baseOut);
  const headResults = await readDigest(headOut);
  const differing = combinations.filter(
    (c) => JSON.stringify(baseResults[c.key]) !== JSON.stringify(headResults[c.key]),
  );
  const failing = combinations.filter((c) =>
    baseResults[c.key]?.some((line) => line.includes(" ERROR ")),
  );

  const blocked = combinations.filter((c) =>
    baseResults[c.key]?.includes("cli.rendered false written=false"),
  );
  console.log(
    `Done in ${Math.round((Date.now() - started) / 1000)}s. ${combinations.length - differing.length}/${combinations.length} identical; ${failing.length} combinations throw on base (compared by error); the CLI blocks ${blocked.length} on input errors (web path and report still compared).`,
  );
  for (const combo of differing.slice(0, 20)) {
    console.log(`DIFF ${combo.key}\n${firstDifference(baseResults[combo.key], headResults[combo.key])}`);
  }
  if (differing.length > 20) console.log(`... and ${differing.length - 20} more`);
  if (args.includes("--keep")) {
    console.log(`Digests kept in ${tmp}`);
  } else {
    await rm(tmp, { recursive: true, force: true });
  }
  process.exitCode = differing.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
