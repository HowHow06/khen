/**
 * @jest-environment node
 *
 * Pins the slide plan of every file in __tests__/fixtures/layout-edge-cases
 * (pagination corners and the layout quirks listed in scripts/AGENTS.md) for
 * the four default presets. The snapshots were generated from code that
 * scripts/layout-compare.ts showed to give the same output as the generator
 * before the slide planner, so a snapshot diff here is a layout change.
 *
 * Update only for an intended layout change: `npm test -- __tests__/layout-edge-cases.test.ts -u`.
 */
import { readdirSync, readFileSync, existsSync } from "fs";
import path from "path";
import "@/lib/constant";
import { getRenderedLines, parseLyrics } from "@/lib/lyrics/parse";
import * as presets from "@/lib/presets/ppt-generator";
import { PptSettingsStateType } from "@/lib/types";
import { getPinyin } from "@/lib/utils/pinyin";
import { mergeOverwritesFromLyrics } from "@/lib/utils/ppt-generator/settings-diff";
import { combineWithDefaultSettings } from "@/lib/utils/ppt-generator/settings-generator";
import {
  planSlides,
  PlannedTextbox,
  SlidePlan,
} from "@/lib/utils/ppt-generator/slide-planner";

const DIR = path.join(__dirname, "fixtures", "layout-edge-cases");
const PRESETS = [
  ["onsiteChinesePreset", true],
  ["liveChinesePreset", true],
  ["onsiteEnglishPreset", false],
  ["liveEnglishPreset", false],
] as const;

function listFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const full = path.join(dir, name);
      if (!name.includes(".")) return listFiles(full);
      return name.endsWith(".txt") && !name.endsWith("_secondary.txt") ? [full] : [];
    });
}

/** Font size of the main text as drawn (see slide-writer.ts). */
function mainFontSize(box: PlannedTextbox) {
  const style = box.settings;
  if (box.isCover) return style.mainCoverOption.coverTitleFontSize;
  const textbox = (style.mainContentOption.textbox as Record<string, { textboxFontSize?: unknown }>)[
    `textbox${box.textboxNumber}`
  ];
  const own = textbox?.textboxFontSize;
  return typeof own === "number" && own > 0 ? own : style.mainContentOption.text?.fontSize;
}

/** One line per slide and textbox, then the role and slide of every line. */
function digest(result: SlidePlan): string {
  const slides = result.slides.map((slide, index) => {
    const background = `${slide.background.fill}${slide.background.songNumber === null ? "" : `@${slide.background.songNumber}`}`;
    const boxes = slide.textboxes.map((box) => {
      const secondary = box.secondaryLines === null ? "" : ` // ${box.secondaryLines.join(" | ")}`;
      return `  tb${box.textboxNumber}${box.isCover ? " cover" : ""} ${mainFontSize(box)}pt: ${box.mainLines.join(" | ")}${secondary}`;
    });
    return [`slide ${index + 1} ${slide.reason} [${slide.sectionTitle}] ${background}`, ...boxes].join("\n");
  });
  const lines = result.lines.map((line) => `${line.role}@${line.slideNumber}`).join(" ");
  return [...slides, `sections: ${result.sections.map((s) => `${s.title}@${s.slidesBefore}`).join(", ")}`, `lines: ${lines}`].join("\n");
}

describe("layout edge cases", () => {
  for (const file of listFiles(DIR)) {
    it(path.relative(DIR, file), () => {
      const main = readFileSync(file, "utf-8");
      const siblingPath = file.replace(/\.txt$/, "_secondary.txt");
      const sibling = existsSync(siblingPath) ? readFileSync(siblingPath, "utf-8") : undefined;
      const rendered = (text: string) => getRenderedLines(parseLyrics(text));

      const digests = PRESETS.map(([presetName, isChinese]) => {
        const secondary =
          sibling ?? (isChinese ? getPinyin({ text: main, hasTone: false }) : main);
        try {
          const settings = mergeOverwritesFromLyrics(
            combineWithDefaultSettings(
              (presets as Record<string, PptSettingsStateType>)[presetName],
            ),
            main,
          );
          const result = planSlides({
            lines: rendered(main),
            secondaryLines: rendered(secondary).map((line) => line.raw),
            settings,
          });
          return `${presetName}\n${digest(result)}`;
        } catch (error) {
          return `${presetName}\nERROR ${(error as Error).message}`;
        }
      });
      expect(digests.join("\n\n")).toMatchSnapshot();
    });
  }
});
