"use client";

import { CONTENT_BOUNDS_WARNING_THRESHOLD } from "@/lib/constant/content-bounds";
import { DEFAULT_TEXTBOX_SIDE_INSET_PT } from "@/lib/constant/textbox-inset";
import { InternalPresentation } from "@/lib/react-pptx-preview/normalizer";
import {
  calculatePercentage,
  layoutToInches,
  POINTS_TO_INCHES,
} from "@/lib/react-pptx-preview/util";
import {
  LineToSlideMapper,
  LineType,
} from "@/lib/utils/ppt-generator/line-to-slide-mapper";
import { LyricWarning } from "@/lib/utils/ppt-generator/lyric-validation";
import { useCallback, useEffect, useRef, useState } from "react";

const MEASUREMENT_SLIDE_WIDTH = 800; // Fixed reference width in pixels

/**
 * Shared "nothing found" values. Resetting state to a fresh `[]` or `new Set()`
 * is a state change every time, which re-renders the form and can loop until
 * React stops it ("Maximum update depth exceeded"). Reusing one instance makes
 * a repeated reset a no-op.
 */
export const NO_OVERFLOW_WARNINGS: LyricWarning[] = [];
export const NO_OVERFLOW_SLIDES: Set<number> = new Set();

/**
 * Measures text objects in a previewConfig for horizontal overflow (text wrapping).
 * Uses a hidden off-screen container to render text with matching styles
 * and checks if any single text part wraps to multiple lines.
 */
export const useTextOverflowDetection = ({
  previewConfig,
  lineMapper,
  mainLines,
  secondaryLines,
  contentWidthPxBySlideIdx,
}: {
  previewConfig: InternalPresentation | undefined;
  lineMapper: LineToSlideMapper;
  mainLines: string[];
  secondaryLines: string[];
  /** Pre-computed content-box width in px per slide (0-based). null = no constraint. */
  contentWidthPxBySlideIdx?: (number | null)[];
}) => {
  const [overflowWarnings, setOverflowWarnings] =
    useState<LyricWarning[]>(NO_OVERFLOW_WARNINGS);
  const [overflowSlideIndices, setOverflowSlideIndices] =
    useState<Set<number>>(NO_OVERFLOW_SLIDES);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Create hidden container on mount
  useEffect(() => {
    const container = document.createElement("div");
    container.id = "overflow-detection-container";
    container.style.position = "absolute";
    container.style.left = "-9999px";
    container.style.top = "0";
    container.style.visibility = "hidden";
    container.style.pointerEvents = "none";
    document.body.appendChild(container);
    containerRef.current = container;

    return () => {
      document.body.removeChild(container);
      containerRef.current = null;
    };
  }, []);

  const measureOverflow = useCallback(() => {
    if (!previewConfig || !containerRef.current) {
      setOverflowWarnings(NO_OVERFLOW_WARNINGS);
      setOverflowSlideIndices(NO_OVERFLOW_SLIDES);
      return;
    }

    const container = containerRef.current;
    const dimensions = layoutToInches(previewConfig.layout);
    const slideWidth = MEASUREMENT_SLIDE_WIDTH;

    const pointsToPx = (points: number) =>
      ((points * POINTS_TO_INCHES) / dimensions[0]) * slideWidth;

    const warnings: LyricWarning[] = [];
    const overflowSlides = new Set<number>();

    // Clear previous measurement elements
    container.innerHTML = "";

    for (let slideIdx = 0; slideIdx < previewConfig.slides.length; slideIdx++) {
      const slide = previewConfig.slides[slideIdx];
      const slideIndex = slideIdx + 1; // 1-based

      // Get line mappings for this slide (only NORMAL lines)
      const lineMappings = lineMapper
        .getLinesForSlide(slideIndex)
        .filter((m) => m.lineType === LineType.NORMAL)
        .sort((a, b) => a.lineNumber - b.lineNumber);

      // Filter text objects only
      const textObjects = slide.objects.filter((o) => o.kind === "text");

      const slideContentWidthPx =
        contentWidthPxBySlideIdx?.[slideIdx] ?? null;

      // Build sets of problematic text strings for this slide
      const wrappingTexts = new Set<string>();
      const nearBoundaryTexts = new Set<string>();

      for (let objIdx = 0; objIdx < textObjects.length; objIdx++) {
        const textObj = textObjects[objIdx];
        if (textObj.kind !== "text") continue;

        // Compute textbox pixel width from percentage/inches
        const wPercentage = calculatePercentage(textObj.style.w, dimensions[0]);
        const textboxPxWidth = (wPercentage / 100) * slideWidth;

        // Get the base text object style (parent-level styles)
        const baseStyle = textObj.style;

        // Check each text part
        for (let partIdx = 0; partIdx < textObj.text.length; partIdx++) {
          const part = textObj.text[partIdx];
          if (!part.text || !part.text.trim()) continue;

          // Create a measurement element matching the text styles
          const measurer = document.createElement("div");
          measurer.style.width = `${textboxPxWidth}px`;
          measurer.style.whiteSpace = "pre-wrap";
          measurer.style.wordBreak = "break-word";
          measurer.style.position = "absolute";
          measurer.style.visibility = "hidden";

          // Apply text styles - part style overrides base object style
          const fontSize = part.style.fontSize ?? baseStyle.fontSize;
          const fontFace = part.style.fontFace ?? baseStyle.fontFace;
          const bold = part.style.bold ?? baseStyle.bold;
          const italic = part.style.italic ?? baseStyle.italic;
          const charSpacing = part.style.charSpacing ?? baseStyle.charSpacing;
          const lineSpacing = part.style.lineSpacing ?? baseStyle.lineSpacing;

          if (fontSize) {
            measurer.style.fontSize = `${pointsToPx(fontSize)}px`;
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
            measurer.style.letterSpacing = `${pointsToPx(charSpacing)}px`;
          }
          if (lineSpacing) {
            measurer.style.lineHeight = `${pointsToPx(lineSpacing)}px`;
          }

          // The text box's insets narrow the width the text wraps at
          const margin = baseStyle.margin ?? DEFAULT_TEXTBOX_SIDE_INSET_PT;
          measurer.style.boxSizing = "border-box";
          measurer.style.padding = Array.isArray(margin)
            ? margin.map((m) => `${pointsToPx(m)}px`).join(" ")
            : `0 ${pointsToPx(margin)}px`;
          measurer.style.paddingTop = "0";
          measurer.style.paddingBottom = "0";

          measurer.textContent = part.text;
          container.appendChild(measurer);

          // Measure: create a single-line reference to compare
          const singleLineMeasurer = document.createElement("div");
          singleLineMeasurer.style.cssText = measurer.style.cssText;
          // "pre", not "nowrap": the slide keeps runs of spaces (auto pinyin puts
          // three between phrases), so the single-line width must count them too.
          singleLineMeasurer.style.whiteSpace = "pre";
          singleLineMeasurer.style.width = "auto";
          // The width of the text alone, for the content boundary.
          singleLineMeasurer.style.padding = "0";
          singleLineMeasurer.textContent = part.text;
          container.appendChild(singleLineMeasurer);

          const multiLineHeight = measurer.offsetHeight;
          const singleLineHeight = singleLineMeasurer.offsetHeight;
          const singleLineWidth = singleLineMeasurer.offsetWidth;

          if (
            multiLineHeight > singleLineHeight * 1.1 && // 10% tolerance
            singleLineHeight > 0
          ) {
            wrappingTexts.add(part.text.trim());
            overflowSlides.add(slideIndex);
          } else if (
            slideContentWidthPx !== null &&
            singleLineWidth > slideContentWidthPx * CONTENT_BOUNDS_WARNING_THRESHOLD
          ) {
            nearBoundaryTexts.add(part.text.trim());
            overflowSlides.add(slideIndex);
          }

          // Clean up measurement elements
          container.removeChild(measurer);
          container.removeChild(singleLineMeasurer);
        }
      }

      for (const mapping of lineMappings) {
        const lineIdx = mapping.lineNumber;

        if (mainLines && lineIdx >= 0 && lineIdx < mainLines.length) {
          const originalLine = mainLines[lineIdx]?.trim();
          if (originalLine) {
            if (wrappingTexts.has(originalLine)) {
              warnings.push({
                type: "warning",
                message: `Line ${lineIdx + 1} may wrap`,
                lineNumber: lineIdx + 1,
                contentType: "main",
              });
              overflowSlides.add(slideIndex);
            } else if (nearBoundaryTexts.has(originalLine)) {
              warnings.push({
                type: "warning",
                message: `Line ${lineIdx + 1} may exceed the visible content boundary`,
                lineNumber: lineIdx + 1,
                contentType: "main",
              });
              overflowSlides.add(slideIndex);
            }
          }
        }

        if (secondaryLines && lineIdx >= 0 && lineIdx < secondaryLines.length) {
          const secondaryLine = secondaryLines[lineIdx]?.trim();
          if (secondaryLine) {
            if (wrappingTexts.has(secondaryLine)) {
              warnings.push({
                type: "warning",
                message: `Line ${lineIdx + 1} may wrap`,
                lineNumber: lineIdx + 1,
                contentType: "secondary",
              });
              overflowSlides.add(slideIndex);
            } else if (nearBoundaryTexts.has(secondaryLine)) {
              warnings.push({
                type: "warning",
                message: `Line ${lineIdx + 1} may exceed the visible content boundary`,
                lineNumber: lineIdx + 1,
                contentType: "secondary",
              });
              overflowSlides.add(slideIndex);
            }
          }
        }
      }
    }

    // Clean up any remaining elements
    container.innerHTML = "";

    setOverflowWarnings(warnings);
    setOverflowSlideIndices(overflowSlides);
  }, [previewConfig, lineMapper, mainLines, secondaryLines, contentWidthPxBySlideIdx]);

  // Run measurement when previewConfig changes (debounced)
  useEffect(() => {
    if (!previewConfig) {
      setOverflowWarnings(NO_OVERFLOW_WARNINGS);
      setOverflowSlideIndices(NO_OVERFLOW_SLIDES);
      return;
    }

    const timeout = setTimeout(() => {
      measureOverflow();
    }, 500);

    return () => clearTimeout(timeout);
  }, [previewConfig, measureOverflow]);

  return {
    overflowWarnings,
    overflowSlideIndices,
  };
};
