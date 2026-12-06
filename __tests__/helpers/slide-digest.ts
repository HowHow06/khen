import { readFileSync } from "fs";
import path from "path";
import { analyzeWorkflow } from "../../scripts/cli/workflow";
import type { CliReport, WorkflowOptions } from "../../scripts/cli/workflow";

export const FIXTURE_DIR = path.join(__dirname, "..", "fixtures");

export const fixturePath = (...parts: string[]) =>
  path.join(FIXTURE_DIR, ...parts);

export const readFixture = (...parts: string[]) =>
  readFileSync(fixturePath(...parts), "utf-8");

export const noOverflowDetector = async () => ({
  warnings: [],
  overflowSlideIndices: [],
});

type PreviewTextObject = {
  text: Array<{ text: string }>;
  style: Record<string, unknown>;
};

type PreviewSlide = {
  masterName: string | null;
  sectionName?: string;
  objects?: PreviewTextObject[];
};

/**
 * One line per text box: what is on the slide, where, and at what size.
 * Deliberately excludes background image data so snapshots stay readable.
 */
export function digestSlides(slides: PreviewSlide[]): string[] {
  return slides.map((slide, index) => {
    const boxes = (slide.objects ?? []).map((object) => {
      const text = object.text.map((part) => part.text).join(" / ");
      const { x, y, fontSize, fontFace, color, bold, align } = object.style;
      return `  [x=${x} y=${y} ${fontSize}pt ${fontFace} #${color} ${bold ? "bold" : "regular"} ${align}] ${text}`;
    });
    return [
      `slide ${index + 1} | section=${slide.sectionName ?? "-"} | master=${slide.masterName}`,
      ...boxes,
    ].join("\n");
  });
}

/**
 * Runs the same pipeline as `khen-ppt analyze` with the browser-based
 * overflow detector stubbed out, and returns the report plus a slide digest.
 */
export async function analyzeFixture(
  options: Partial<WorkflowOptions> & { main: string },
): Promise<{ report: CliReport; slides: string[] }> {
  let captured: PreviewSlide[] = [];
  const report = await analyzeWorkflow({
    autoPinyin: false,
    output: ".",
    sectionPresets: [],
    ...options,
    textOverflowDetector: async ({ previewConfig }) => {
      captured = previewConfig.slides;
      return noOverflowDetector();
    },
  });
  return { report, slides: digestSlides(captured) };
}
