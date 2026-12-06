/**
 * Draws a slide plan (see `slide-planner.ts`) into a pptxgenjs presentation.
 * Every layout decision is already in the plan; this file only turns planned
 * slides and textboxes into pptxgenjs calls and text options.
 */
import {
  DEFAULT_BASE_OPTION,
  MASTER_SLIDE_BACKGROUND_COLOR,
  MASTER_SLIDE_BACKGROUND_IMAGE,
  PPT_GENERATION_CONTENT_SETTINGS,
  PPT_GENERATION_CONTENT_TEXTBOX_SETTINGS,
  PPT_GENERATION_COVER_SETTINGS,
  TEXTBOX_GROUPING_PREFIX,
} from "@/lib/constant";
import { BREAK_LINE } from "@/lib/constant/general";
import {
  BaseSettingItemMetaType,
  ContentSettingsType,
  ContentTextboxSettingsType,
  SettingsValueType,
} from "@/lib/types";
import pptxgenjs from "pptxgenjs";
import {
  getColorValue,
  getSectionColorSlideMasterTitle,
  getSectionImageSlideMasterTitle,
} from "./settings-utils";
import type {
  PlannedTextbox,
  SlideBackground,
  SlidePlan,
} from "./slide-planner";

export function writeSlidePlan(pres: pptxgenjs, plan: SlidePlan): void {
  let nextSection = 0;
  const addSectionsStartingBefore = (slideCount: number) => {
    while (
      nextSection < plan.sections.length &&
      plan.sections[nextSection].slidesBefore <= slideCount
    ) {
      pres.addSection({ title: plan.sections[nextSection].title });
      nextSection++;
    }
  };

  plan.slides.forEach((plannedSlide, index) => {
    addSectionsStartingBefore(index);
    const slide = pres.addSlide({
      masterName: getMasterName(plannedSlide.background),
      ...(plannedSlide.sectionTitle && {
        sectionTitle: plannedSlide.sectionTitle,
      }),
    });
    plannedSlide.textboxes.forEach((textbox) => drawTextbox(slide, textbox));
  });
  addSectionsStartingBefore(Infinity);
}

function getMasterName({ fill, songNumber }: SlideBackground): string {
  if (fill === "color") {
    return songNumber === null
      ? MASTER_SLIDE_BACKGROUND_COLOR
      : getSectionColorSlideMasterTitle(songNumber);
  }
  return songNumber === null
    ? MASTER_SLIDE_BACKGROUND_IMAGE
    : getSectionImageSlideMasterTitle(songNumber);
}

/** The main text, then the secondary text, at the same textbox position. */
function drawTextbox(slide: PptxGenJS.default.Slide, textbox: PlannedTextbox) {
  const { style, isCover } = textbox;
  const textboxKey =
    `${TEXTBOX_GROUPING_PREFIX}${textbox.textboxNumber}` as keyof ContentTextboxSettingsType;

  addTextToSlide({
    slide,
    text: textbox.mainLines,
    contentOption: style.mainContent,
    coverOption: isCover ? style.mainCover : undefined,
    textboxKey,
  });

  if (textbox.secondaryLines) {
    addTextToSlide({
      slide,
      text: textbox.secondaryLines,
      contentOption: style.secondaryContent,
      coverOption: isCover ? style.secondaryCover : undefined,
      textboxKey,
    });
  }
}

/**
 * Per-textbox font size override. Returns undefined when unset (absent, null
 * from a cleared form field, or not a positive number) so the caller falls
 * back to the content font size.
 */
function getTextboxFontSize(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function getTextOptionFromContentSettings({
  contentOption,
  textboxKey,
}: {
  contentOption: ContentSettingsType;
  textboxKey: keyof ContentTextboxSettingsType;
}): PptxGenJS.default.TextPropsOptions {
  const { text, glow, outline, shadow, textbox } = contentOption;
  const { [textboxKey]: targetTextbox } = textbox;
  const defaultContent = PPT_GENERATION_CONTENT_SETTINGS;
  const defaultTextbox = PPT_GENERATION_CONTENT_TEXTBOX_SETTINGS;

  // targetTextbox is undefined when the plan asks for more textboxes than the
  // settings define (for example a slide override that raises the count), or
  // briefly in the web app while usePptSettingsDynamicTextboxCount catches up.
  if (targetTextbox === undefined) {
    throw new Error(`undefined target textbox settings: ${String(textboxKey)}`);
  }

  let customOption: PptxGenJS.default.TextPropsOptions = {
    x: `${targetTextbox.textboxPositionX || defaultTextbox.textboxPositionX.defaultValue}%`,
    y: `${targetTextbox.textboxPositionY || defaultTextbox.textboxPositionY.defaultValue}%`,
    bold: text?.bold,
    color:
      getColorValue(text?.fontColor) ??
      getColorValue(defaultContent.fontColor.defaultValue),
    fontFace: text?.font ?? defaultContent.font.defaultValue,
    fontSize: getTextboxFontSize(targetTextbox.textboxFontSize) ??
      text?.fontSize ??
      defaultContent.fontSize.defaultValue,
    charSpacing: text?.charSpacing ?? defaultContent.charSpacing.defaultValue,
    align: text?.align ?? defaultContent.align.defaultValue,
  };

  Object.entries(
    PPT_GENERATION_CONTENT_SETTINGS as Record<string, BaseSettingItemMetaType>,
  ).forEach(([settingKey, settingMeta]) => {
    if (settingMeta.pptxgenName) {
      const settingValue =
        text?.[settingKey as keyof typeof text] ?? settingMeta.defaultValue;
      customOption = {
        ...customOption,
        [settingMeta.pptxgenName]: settingValue,
      };
    }
  });

  if (glow?.hasGlow) {
    customOption = {
      ...customOption,
      glow: {
        size: glow.glowSize ?? defaultContent.glowSize.defaultValue,
        color:
          getColorValue(glow.glowColor) ??
          getColorValue(defaultContent.glowColor.defaultValue),
        opacity: glow.glowOpacity ?? 0.25,
      },
    };
  }
  if (outline?.hasOutline) {
    customOption = {
      ...customOption,
      outline: {
        size: outline.outlineWeight ?? 1,
        color:
          getColorValue(outline.outlineColor) ??
          getColorValue(defaultContent.outlineColor.defaultValue),
      },
    };
  }

  if (shadow?.hasShadow) {
    customOption = {
      ...customOption,
      shadow: {
        type: shadow.shadowType ?? "outer",
        color:
          getColorValue(shadow.shadowColor) ??
          getColorValue(defaultContent.shadowColor.defaultValue),
        blur: shadow.shadowBlur ?? 3,
        offset: shadow.shadowOffset ?? 3,
        angle: shadow.shadowAngle ?? 45,
        opacity: shadow.shadowOpacity ?? 0.5,
      },
    };
  }
  return customOption;
}

function addTextToSlide({
  slide,
  text,
  contentOption,
  coverOption,
  textboxKey,
}: {
  slide: PptxGenJS.default.Slide;
  text: string[];
  contentOption: ContentSettingsType;
  coverOption?: SettingsValueType<typeof PPT_GENERATION_COVER_SETTINGS>;
  textboxKey: keyof ContentTextboxSettingsType;
}) {
  let textOption = getTextOptionFromContentSettings({
    contentOption,
    textboxKey,
  });

  if (coverOption) {
    textOption = {
      ...textOption,
      ...{
        y: `${coverOption.coverTitlePositionY || 0}%`,
        fontSize: coverOption.coverTitleFontSize,
        fontFace: coverOption.coverTitleFont,
        color: coverOption.coverTitleFontColor,
      },
    };
  }

  const finalOption: PptxGenJS.default.TextPropsOptions = {
    ...DEFAULT_BASE_OPTION,
    ...textOption,
  };

  // A literal `\n` in a line is a line break inside it.
  const textObjects: PptxGenJS.default.TextProps[] = text.flatMap((line) =>
    line.split(BREAK_LINE).map((txt) => ({
      text: txt,
      options: { breakLine: true },
    })),
  );

  slide.addText(textObjects, finalOption);
}
