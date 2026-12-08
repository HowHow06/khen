/**
 * A stub for the browser text overflow detector, for tests of font sizes:
 * it reports TEXT_WRAP for every line whose text is drawn larger than the
 * limit given for that text.
 */
import type { WorkflowOptions } from "../../scripts/cli/workflow";

type Detector = NonNullable<WorkflowOptions["textOverflowDetector"]>;
type DetectorArgs = Parameters<Detector>[0];

/** A rendered line as drawn: a cover line without its `# `. */
const lineText = (line: string | undefined) =>
  line?.replace(/^#\s+/, "").trim();

/** Warns TEXT_WRAP for every line whose text is drawn larger than its limit. */
export const sizeLimitDetector =
  (limits: Record<string, number>, calls: DetectorArgs[] = []): Detector =>
  async (args) => {
    calls.push(args);
    const warnings: Array<Record<string, unknown>> = [];
    args.previewConfig.slides.forEach((slide: any, slideIdx: number) => {
      for (const object of slide.objects ?? []) {
        for (const part of object.text ?? []) {
          const partText = (part.text ?? "").trim();
          const size = part.style?.fontSize ?? object.style?.fontSize;
          if (!(partText in limits) || !(size > limits[partText])) continue;
          const mapping = args.lineMappings.find(
            (item) =>
              item.slideIndex === slideIdx + 1 &&
              [args.mainLines, args.secondaryLines].some(
                (lines) => lineText(lines[item.lineNumber]) === partText,
              ),
          );
          if (!mapping) continue;
          warnings.push({
            type: "warning",
            code: "TEXT_WRAP",
            message: `Line ${mapping.lineNumber + 1} may wrap on slide ${slideIdx + 1}`,
            lineNumber: mapping.lineNumber + 1,
            contentType:
              lineText(args.mainLines[mapping.lineNumber]) === partText
                ? "main"
                : "secondary",
            slideIndex: slideIdx + 1,
            lineType: mapping.lineType,
          });
        }
      }
    });
    return {
      warnings,
      overflowSlideIndices: [
        ...new Set(warnings.map((warning) => warning.slideIndex as number)),
      ],
    };
  };
