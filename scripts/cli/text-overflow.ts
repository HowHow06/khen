import { chromium } from "playwright";
import type { Page } from "playwright";
import { CONTENT_BOUNDS_WARNING_THRESHOLD } from "../../lib/constant/content-bounds";
import { DEFAULT_TEXTBOX_SIDE_INSET_PT } from "../../lib/constant/textbox-inset";
import type { InternalPresentation } from "../../lib/react-pptx-preview/normalizer";
import type { LineToSlideMapping } from "../../lib/utils/ppt-generator/line-to-slide-mapper";
import { LineType } from "../../lib/utils/ppt-generator/line-to-slide-mapper";
import type { LyricWarning } from "../../lib/utils/ppt-generator/lyric-validation";
import { loadBundledFontCSS } from "../preview-image-generator";
import { buildTextOverlapWarnings, guardOverlapCheck } from "./text-overlap";
import type { RenderedSlide } from "./text-overlap";

const MEASUREMENT_SLIDE_WIDTH = 800;
const POINTS_TO_INCHES = 1 / 72;

type TextWrapWarning = LyricWarning & {
  code: "TEXT_WRAP";
  slideIndex: number;
  text: string;
  lineType?: string;
  sourceText?: string;
};

type DetectTextOverflowOptions = {
  previewConfig: InternalPresentation;
  lineMappings: LineToSlideMapping[];
  mainLines: string[];
  secondaryLines: string[];
  /** Pre-computed content-box width in px per slide (0-based). null = no constraint. */
  contentWidthPxBySlideIdx?: (number | null)[];
  /** The preset each slide (0-based) is laid out with, for the TEXT_OVERLAP cover suggestion. */
  presetIdBySlideIdx?: Array<string | null | undefined>;
  /** Only TEXT_WRAP and TEXT_NEAR_BOUNDARY: no overlap check, no font notes. */
  wrapOnly?: boolean;
};

type BrowserDetectionResult = {
  warnings: Array<TextWrapWarning | Record<string, unknown>>;
  overflowSlideIndices: number[];
};

/**
 * Helpers shared by the wrap measurement and the ink collector, installed in
 * the measuring page as `window.khenMeasure`. Text positions follow the
 * preview grid (scripts/preview-image-generator.ts), except where noted in
 * scripts/AGENTS.md.
 */
const browserHelpers = `({ layout, measurementSlideWidth, pointsToInches, defaultSideInsetPt }) => {
  const layoutToInches = (layout) => {
    switch (layout) {
      case "16x10":
        return [10, 6.25];
      case "16x9":
        return [10, 5.625];
      case "4x3":
        return [10, 7.5];
      case "wide":
        return [13.3, 7.5];
      default:
        return typeof layout === "object" && layout
          ? [layout.width, layout.height]
          : [10, 5.625];
    }
  };
  const dimensions = layoutToInches(layout);
  const pointsToPx = (points) =>
    ((points * pointsToInches) / dimensions[0]) * measurementSlideWidth;
  /** A position or size in inches, or a percentage string such as "33.5%", as a percentage. */
  const calculatePercentage = (value, total) =>
    typeof value === "number" ? (value / total) * 100 : parseFloat(value);
  /** A text part's style: the part's own value, else the text box's. */
  const partStyle = (object, part) => {
    const base = object.style || {};
    const own = (part && part.style) || {};
    const pick = (key) => own[key] ?? base[key];
    return {
      fontSize: pick("fontSize"),
      fontFace: pick("fontFace"),
      bold: pick("bold"),
      italic: pick("italic"),
      charSpacing: pick("charSpacing"),
      lineSpacing: pick("lineSpacing"),
      lineSpacingMultiple: pick("lineSpacingMultiple"),
    };
  };
  /** The box's insets as CSS padding: its margin, else PowerPoint's default side insets. */
  const boxPadding = (style) => {
    const margin = style.margin ?? defaultSideInsetPt;
    return Array.isArray(margin)
      ? margin.map((value) => pointsToPx(value) + "px").join(" ")
      : "0 " + pointsToPx(margin) + "px";
  };
  const fontShorthand = (style) =>
    (style.italic ? "italic " : "") +
    (style.bold ? "bold " : "") +
    pointsToPx(style.fontSize || 18) + "px " +
    (style.fontFace ? '"' + style.fontFace + '", ' : "") + "sans-serif";
  const textObjectsOf = (slide) =>
    (slide.objects || []).filter(
      (object) => object.kind === "text" && Array.isArray(object.text),
    );
  /** Loads every face the slides use, with the characters they show, before anything is measured. */
  const loadFonts = async (slides) => {
    const samples = new Map();
    slides.forEach((slide) =>
      textObjectsOf(slide).forEach((object) =>
        object.text.forEach((part) => {
          const font = fontShorthand(partStyle(object, part)).replace(/[0-9.]+px/, "16px");
          samples.set(font, (samples.get(font) || "") + (part.text || ""));
        }),
      ),
    );
    await Promise.all(
      Array.from(samples, ([font, sample]) =>
        document.fonts.load(font, sample.slice(0, 4000)).catch(() => []),
      ),
    );
    await document.fonts.ready;
  };
  return {
    dimensions,
    pointsToPx,
    calculatePercentage,
    partStyle,
    boxPadding,
    fontShorthand,
    textObjectsOf,
    loadFonts,
  };
}`;

/**
 * Lays every slide out the way the preview grid and PowerPoint place text
 * (box position, vertical anchor, wrapping, line spacing) and returns the ink
 * rectangle of every glyph of every text box, and which parts wrapped: the
 * input of TEXT_OVERLAP.
 */
const browserInkCollector = `({
  previewConfig,
  measurementSlideWidth,
  lineHeightPerLineSpacingMultiple,
  minimumVisibleFontSizePt,
}) => {
  const {
    dimensions,
    pointsToPx,
    calculatePercentage,
    partStyle,
    boxPadding,
    fontShorthand,
    textObjectsOf,
  } = window.khenMeasure;
  const slideWidth = measurementSlideWidth;
  const slideHeight = (measurementSlideWidth * dimensions[1]) / dimensions[0];

  const root = document.getElementById("overlap-root");
  root.style.cssText =
    "position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;" +
    "width:" + slideWidth + "px;height:" + slideHeight + "px;";

  const context = document.createElement("canvas").getContext("2d");
  const justifyByAnchor = { top: "flex-start", middle: "center", bottom: "flex-end" };
  const anchorToAlign = { t: "top", ctr: "middle", b: "bottom" };

  return previewConfig.slides.map((slide, slideIdx) => {
    root.innerHTML = "";
    const boxes = [];

    textObjectsOf(slide).forEach((object) => {
      const base = object.style;
      const left = (calculatePercentage(base.x || 0, dimensions[0]) / 100) * slideWidth;
      const top = (calculatePercentage(base.y || 0, dimensions[1]) / 100) * slideHeight;
      const width = (calculatePercentage(base.w || 0, dimensions[0]) / 100) * slideWidth;
      const height = base.h ? (calculatePercentage(base.h, dimensions[1]) / 100) * slideHeight : 0;
      const verticalAlign =
        base.verticalAlign ||
        anchorToAlign[base._bodyProp && base._bodyProp.anchor] ||
        "top";

      // A box shorter than its text keeps the text anchored: centred text
      // runs out above and below, as in PowerPoint.
      const outer = document.createElement("div");
      outer.style.cssText =
        "position:absolute;display:flex;flex-direction:column;" +
        "left:" + left + "px;top:" + top + "px;width:" + width + "px;height:" + height + "px;" +
        "justify-content:" + (justifyByAnchor[verticalAlign] || "flex-start") + ";";

      const inner = document.createElement("div");
      inner.style.whiteSpace = "pre-wrap";
      inner.style.wordBreak = "break-word";
      inner.style.boxSizing = "border-box";
      inner.style.width = "100%";
      inner.style.textAlign = base.align || "left";
      inner.style.fontSize = "0";
      inner.style.padding = boxPadding(base);

      const spans = [];
      object.text.forEach((part, partIndex) => {
        const style = partStyle(object, part);
        const span = document.createElement("span");
        span.style.font = fontShorthand(style);
        span.style.lineHeight = style.lineSpacing
          ? pointsToPx(style.lineSpacing) + "px"
          : String(lineHeightPerLineSpacingMultiple * (style.lineSpacingMultiple || 1));
        if (style.charSpacing) {
          span.style.letterSpacing = pointsToPx(style.charSpacing) + "px";
        }
        span.textContent = part.text || "";
        inner.appendChild(span);
        const breakLine =
          part.breakLine === true || (part.style && part.style.breakLine === true);
        if (breakLine) inner.appendChild(document.createElement("br"));
        spans.push({ span, style, partIndex, text: part.text || "" });
      });

      outer.appendChild(inner);
      root.appendChild(outer);
      boxes.push({ object, spans });
    });

    const rootRect = root.getBoundingClientRect();
    const rendered = boxes.map(({ object, spans }) => {
      const glyphs = [];
      const wrappedParts = [];
      spans.forEach(({ span, style, partIndex, text: partText }) => {
        if ((style.fontSize || 18) < minimumVisibleFontSizePt) return;
        const node = span.firstChild;
        if (!node) return;
        context.font = fontShorthand(style);
        const fontSizePx = pointsToPx(style.fontSize || 18);
        const lineTops = [];
        const text = node.textContent;
        for (let index = 0; index < text.length; ) {
          const codePoint = text.codePointAt(index);
          const length = codePoint > 0xffff ? 2 : 1;
          const character = text.slice(index, index + length);
          const start = index;
          index += length;
          if (/\\s/.test(character)) continue;

          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + length);
          const rect = Array.from(range.getClientRects()).find((r) => r.width > 0);
          if (!rect) continue;
          if (!lineTops.some((lineTop) => Math.abs(lineTop - rect.top) < fontSizePx / 2)) {
            lineTops.push(rect.top);
          }

          const metrics = context.measureText(character);
          const inkHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
          const inkWidth = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
          if (inkHeight <= 0 || inkWidth <= 0) continue;

          // The rect is the font's content area; its top is the font ascent above the baseline.
          const x = rect.left - rootRect.left;
          const baseline = rect.top - rootRect.top + metrics.fontBoundingBoxAscent;
          glyphs.push({
            x0: x - metrics.actualBoundingBoxLeft,
            x1: x + metrics.actualBoundingBoxRight,
            y0: baseline - metrics.actualBoundingBoxAscent,
            y1: baseline + metrics.actualBoundingBoxDescent,
            fontSizePx,
            partIndex,
          });
        }
        const ownLines = partText.split("\\n").filter((line) => line.trim()).length;
        if (lineTops.length > Math.max(1, ownLines)) {
          wrappedParts.push(partIndex);
        }
      });
      return {
        objectIndex: slide.objects.indexOf(object),
        parts: object.text.map((part) => part.text || ""),
        glyphs,
        wrappedParts,
      };
    });

    root.innerHTML = "";
    return {
      slideIndex: slideIdx + 1,
      boxes: rendered.filter((box) => box.glyphs.length > 0),
    };
  });
}`;

/** In PowerPoint, single line spacing is about 1.2 times the font size; the preview grid uses the same. */
const LINE_HEIGHT_PER_LINE_SPACING_MULTIPLE = 1.2;
/** Presets hide a text they do not use by giving it a 1pt font. */
const MINIMUM_VISIBLE_FONT_SIZE_PT = 4;

const browserDetector = `({
  previewConfig,
  lineMappings,
  mainLines,
  secondaryLines,
  measurementSlideWidth,
  reportableLineTypes,
  contentWidthPxBySlideIdx,
  contentBoundsThreshold,
}) => {
  const { dimensions, pointsToPx, calculatePercentage, partStyle, boxPadding } =
    window.khenMeasure;
  const root = document.getElementById("overflow-root");
  if (!root) {
    return { warnings: [], overflowSlideIndices: [] };
  }

  root.style.position = "absolute";
  root.style.left = "-9999px";
  root.style.top = "0";
  root.style.visibility = "hidden";
  root.style.pointerEvents = "none";

  const warnings = [];
  const overflowSlideIndices = new Set();
  const seenWarnings = new Set();

  const lineMatchesWrappedText = (sourceLine, wrappedText) => {
    if (!sourceLine || !wrappedText) return false;
    const source = sourceLine.trim();
    const markerStrippedSource = source
      .replace(/^#+\\s*/, "")
      .replace(/^---+\\s*/, "")
      .trim();
    return (
      source === wrappedText ||
      markerStrippedSource === wrappedText ||
      source.includes(wrappedText) ||
      markerStrippedSource.includes(wrappedText)
    );
  };

  // One TEXT_WRAP per file, line and slide, even when several parts of the
  // line wrap (a cover line holds the main and the secondary title).
  const addWarning = ({ mapping, contentType, sourceLine, wrappedText }) => {
    const key =
      "wrap:" + contentType + ":" + mapping.lineNumber + ":" + mapping.slideIndex;
    if (seenWarnings.has(key)) return;

    warnings.push({
      type: "warning",
      code: "TEXT_WRAP",
      message:
        "Line " +
        (mapping.lineNumber + 1) +
        " may wrap on slide " +
        mapping.slideIndex,
      lineNumber: mapping.lineNumber + 1,
      contentType,
      slideIndex: mapping.slideIndex,
      lineType: mapping.lineType,
      text: wrappedText,
      sourceText: sourceLine,
    });
    seenWarnings.add(key);
  };

  previewConfig.slides.forEach((slide, slideIdx) => {
    const slideIndex = slideIdx + 1;
    const slideLineMappings = lineMappings
      .filter(
        (mapping) =>
          mapping.slideIndex === slideIndex &&
          reportableLineTypes.includes(mapping.lineType),
      )
      .sort((a, b) => a.lineNumber - b.lineNumber);
    const textObjects = slide.objects.filter((object) => object.kind === "text");
    const wrappingTexts = new Set();
    const nearBoundaryTexts = new Set();
    const slideContentWidthPx = contentWidthPxBySlideIdx[slideIdx] ?? null;

    textObjects.forEach((textObject) => {
      const wPercentage = calculatePercentage(textObject.style.w, dimensions[0]);
      const textboxPxWidth = (wPercentage / 100) * measurementSlideWidth;
      const baseStyle = textObject.style;

      textObject.text.forEach((part) => {
        const text = part.text && part.text.trim();
        if (!text) return;

        const measurer = document.createElement("div");
        measurer.style.width = textboxPxWidth + "px";
        measurer.style.whiteSpace = "pre-wrap";
        measurer.style.wordBreak = "break-word";
        measurer.style.position = "absolute";
        measurer.style.visibility = "hidden";

        const { fontSize, fontFace, bold, italic, charSpacing, lineSpacing } =
          partStyle(textObject, part);

        if (fontSize) {
          measurer.style.fontSize = pointsToPx(fontSize) + "px";
        }
        if (fontFace) {
          measurer.style.fontFamily = fontFace;
        }
        if (bold) {
          measurer.style.fontWeight = "bold";
        }
        if (italic) {
          measurer.style.fontStyle = "italic";
        }
        if (charSpacing) {
          measurer.style.letterSpacing = pointsToPx(charSpacing) + "px";
        }
        if (lineSpacing) {
          measurer.style.lineHeight = pointsToPx(lineSpacing) + "px";
        }
        measurer.style.boxSizing = "border-box";
        measurer.style.padding = boxPadding(baseStyle);
        measurer.style.paddingTop = "0";
        measurer.style.paddingBottom = "0";

        measurer.textContent = part.text;
        root.appendChild(measurer);

        const singleLineMeasurer = document.createElement("div");
        singleLineMeasurer.style.cssText = measurer.style.cssText;
        // "pre", not "nowrap": the slide keeps runs of spaces (auto pinyin puts
        // three between phrases), so the single-line width must count them too.
        singleLineMeasurer.style.whiteSpace = "pre";
        singleLineMeasurer.style.width = "auto";
        // The width of the text alone, for the content boundary.
        singleLineMeasurer.style.padding = "0";
        singleLineMeasurer.textContent = part.text;
        root.appendChild(singleLineMeasurer);

        const multiLineHeight = measurer.offsetHeight;
        const singleLineHeight = singleLineMeasurer.offsetHeight;
        const singleLineWidth = singleLineMeasurer.offsetWidth;

        if (
          singleLineHeight > 0 &&
          multiLineHeight > singleLineHeight * 1.1
        ) {
          wrappingTexts.add(text);
          overflowSlideIndices.add(slideIndex);
        } else if (
          slideContentWidthPx !== null &&
          singleLineWidth > slideContentWidthPx * contentBoundsThreshold
        ) {
          nearBoundaryTexts.add(text);
          overflowSlideIndices.add(slideIndex);
        }

        root.removeChild(measurer);
        root.removeChild(singleLineMeasurer);
      });
    });

    slideLineMappings.forEach((mapping) => {
      const mainLine = mainLines[mapping.lineNumber]?.trim();
      // Text found in the main line is reported there only, not again for a
      // secondary line that repeats it (the English title of a cover line).
      const foundInMain = new Set();
      if (mainLine) {
        for (const wrappingText of wrappingTexts) {
          if (lineMatchesWrappedText(mainLine, wrappingText)) {
            foundInMain.add(wrappingText);
            addWarning({
              mapping,
              contentType: "main",
              sourceLine: mainLine,
              wrappedText: wrappingText,
            });
          }
        }
        for (const boundaryText of nearBoundaryTexts) {
          if (lineMatchesWrappedText(mainLine, boundaryText)) {
            foundInMain.add(boundaryText);
            const key = "boundary:main:" + mapping.lineNumber + ":" + mapping.slideIndex;
            if (!seenWarnings.has(key)) {
              warnings.push({
                type: "warning",
                code: "TEXT_NEAR_BOUNDARY",
                message:
                  "Line " +
                  (mapping.lineNumber + 1) +
                  " may exceed the visible content boundary on slide " +
                  mapping.slideIndex,
                lineNumber: mapping.lineNumber + 1,
                contentType: "main",
                slideIndex: mapping.slideIndex,
                lineType: mapping.lineType,
                text: boundaryText,
                sourceText: mainLine,
              });
              seenWarnings.add(key);
            }
          }
        }
      }

      const secondaryLine = secondaryLines[mapping.lineNumber]?.trim();
      if (secondaryLine && secondaryLine !== mainLine) {
        for (const wrappingText of wrappingTexts) {
          if (
            !foundInMain.has(wrappingText) &&
            lineMatchesWrappedText(secondaryLine, wrappingText)
          ) {
            addWarning({
              mapping,
              contentType: "secondary",
              sourceLine: secondaryLine,
              wrappedText: wrappingText,
            });
          }
        }
        for (const boundaryText of nearBoundaryTexts) {
          if (
            !foundInMain.has(boundaryText) &&
            lineMatchesWrappedText(secondaryLine, boundaryText)
          ) {
            const key = "boundary:secondary:" + mapping.lineNumber + ":" + mapping.slideIndex;
            if (!seenWarnings.has(key)) {
              warnings.push({
                type: "warning",
                code: "TEXT_NEAR_BOUNDARY",
                message:
                  "Line " +
                  (mapping.lineNumber + 1) +
                  " may exceed the visible content boundary on slide " +
                  mapping.slideIndex,
                lineNumber: mapping.lineNumber + 1,
                contentType: "secondary",
                slideIndex: mapping.slideIndex,
                lineType: mapping.lineType,
                text: boundaryText,
                sourceText: secondaryLine,
              });
              seenWarnings.add(key);
            }
          }
        }
      }
    });
  });

  root.innerHTML = "";

  return {
    warnings,
    overflowSlideIndices: Array.from(overflowSlideIndices).sort(
      (a, b) => a - b,
    ),
  };
}`;

/**
 * The page both measurements run in: the fonts from public/fonts embedded,
 * without `local()` sources, so Microsoft YaHei, Ebrima and Candara are the
 * same files on every machine.
 */
async function measuringPageHtml(): Promise<{
  html: string;
  missingFonts: string[];
}> {
  const { css, missing } = await loadBundledFontCSS();
  const bundledOnly = css.replace(/local\([^)]*\)\s*,\s*/g, "");
  return {
    html: `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>${bundledOnly}</style></head><body><div id="overflow-root"></div><div id="overlap-root"></div></body></html>`,
    missingFonts: missing,
  };
}

/**
 * A measuring page that stays open, so that several layouts of one deck (the
 * font size search in workflow.ts) are measured without starting Chromium
 * again. Close it when done.
 */
export async function openTextMeasurer(): Promise<{
  detect: (
    options: DetectTextOverflowOptions,
  ) => Promise<BrowserDetectionResult>;
  close: () => Promise<void>;
}> {
  const { html, missingFonts } = await measuringPageHtml();
  // Without this, Chromium on Linux hints glyphs and text comes out up to
  // 1.6% wider or narrower than on macOS and in PowerPoint.
  const browser = await chromium.launch({
    args: ["--font-render-hinting=none"],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    return {
      detect: (options) => detectInPage(page, missingFonts, options),
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

export async function detectTextOverflowWarnings(
  options: DetectTextOverflowOptions,
): Promise<BrowserDetectionResult> {
  const measurer = await openTextMeasurer();
  try {
    return await measurer.detect(options);
  } finally {
    await measurer.close();
  }
}

async function detectInPage(
  page: Page,
  missingFonts: string[],
  {
    previewConfig,
    lineMappings,
    mainLines,
    secondaryLines,
    contentWidthPxBySlideIdx,
    presetIdBySlideIdx,
    wrapOnly,
  }: DetectTextOverflowOptions,
): Promise<BrowserDetectionResult> {
  const helperInput = JSON.stringify({
    layout: previewConfig.layout,
    measurementSlideWidth: MEASUREMENT_SLIDE_WIDTH,
    pointsToInches: POINTS_TO_INCHES,
    defaultSideInsetPt: DEFAULT_TEXTBOX_SIDE_INSET_PT,
  });
  await page.evaluate(
    `(async () => {
      window.khenMeasure = (${browserHelpers})(${helperInput});
      await window.khenMeasure.loadFonts(${JSON.stringify(previewConfig.slides)});
    })()`,
  );

  const detectorInput = JSON.stringify({
    previewConfig,
    lineMappings,
    mainLines,
    secondaryLines,
    measurementSlideWidth: MEASUREMENT_SLIDE_WIDTH,
    // A "skipped" line is a lyric line merged onto the previous line's
    // slide: it is on the slide and can wrap like any other.
    reportableLineTypes: [LineType.NORMAL, LineType.SKIPPED, LineType.COVER],
    contentWidthPxBySlideIdx,
    contentBoundsThreshold: CONTENT_BOUNDS_WARNING_THRESHOLD,
  });
  const overflow = (await page.evaluate(
    `(${browserDetector})(${detectorInput})`,
  )) as BrowserDetectionResult;
  if (wrapOnly) {
    return overflow;
  }

  const overlapWarnings = await guardOverlapCheck(async () => {
    const inkInput = JSON.stringify({
      previewConfig,
      measurementSlideWidth: MEASUREMENT_SLIDE_WIDTH,
      lineHeightPerLineSpacingMultiple: LINE_HEIGHT_PER_LINE_SPACING_MULTIPLE,
      minimumVisibleFontSizePt: MINIMUM_VISIBLE_FONT_SIZE_PT,
    });
    const slides = (await page.evaluate(
      `(${browserInkCollector})(${inkInput})`,
    )) as RenderedSlide[];
    return buildTextOverlapWarnings({
      slides,
      lineMappings,
      mainLines,
      secondaryLines,
      presetIdBySlideIdx,
    });
  });

  return {
    warnings: [
      ...overflow.warnings,
      ...overlapWarnings,
      ...missingFonts.map((font) => ({
        type: "info",
        code: "TEXT_FONT_MISSING",
        message: `The bundled font file ${font} could not be read, so text in that font was measured with a font installed on this machine. TEXT_WRAP, TEXT_NEAR_BOUNDARY and TEXT_OVERLAP may differ from the preview grid and from PowerPoint.`,
        suggestion:
          "Restore the file under public/fonts (it is part of the repository).",
      })),
    ],
    overflowSlideIndices: overflow.overflowSlideIndices,
  };
}
