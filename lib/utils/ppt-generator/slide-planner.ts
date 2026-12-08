/**
 * Slide planning: decides which slides a lyric document becomes and what is
 * on each of them, as plain data. Nothing here touches pptxgenjs; the writer
 * (`slide-writer.ts`) only draws the plan.
 *
 *   parseLyrics → getRenderedLines ─┐
 *   secondary lines ────────────────┼→ planSlides → SlidePlan → writeSlidePlan → PPTX
 *   resolved settings ──────────────┘
 *
 * How pagination works: a slide has `linesPerSlide` line slots
 * (`lineCountPerTextbox × textboxCountPerContentPerSlide`); textbox N holds
 * slots [(N-1)·L, N·L). The planner walks the lines keeping `slot`, the next
 * free slot on the current slide. A run of lyric lines (at most one textbox
 * worth) is placed at that slot and moves it forward; markers end the slide.
 * A run that finds the slot at 0 starts a slide.
 *
 * To add a marker: give it a kind in `lib/lyrics/syntax.ts`, map it in
 * `layoutKindOf` below, and handle it in `SlidePlanner.planLine`.
 *
 * The behaviours marked QUIRK_* are surprising but accepted by the owner and
 * kept on purpose. Each comment says what happens and what a change would
 * involve (also listed in scripts/AGENTS.md, "Known Limitations"). The plans of
 * __tests__/fixtures/layout-edge-cases are snapshotted, so a change shows up
 * as a snapshot diff there.
 */
import { PPT_GENERATION_SETTINGS_META, SECTION_PREFIX } from "@/lib/constant";
import {
  getSecondaryCoverTitle,
  type ClassifiedLine,
} from "@/lib/lyrics/syntax";
import {
  ContentSettingsType,
  PptMainSectionInfo,
  PptSettingsStateType,
  SectionSettingsType,
} from "@/lib/types";
import {
  extractNumber,
  removeIdenticalWords,
  startsWithNumbering,
} from "@/lib/utils/general";
import {
  DerivedPptConfig,
  MainPptConfig,
  PptConfigurationBuilder,
} from "./ppt-configuration-builder";
import {
  generateSectionSettingsFromFullSettings,
  getSectionSettingsInitialValue,
} from "./settings-generator";
import {
  applySlideOverrideToSectionSettings,
  parseSlideOverride,
  SlideOverride,
} from "./slide-overwrite";

// ============================================================================
// The plan
// ============================================================================

/** A line as the planner needs it: a `ParsedLine` from `lib/lyrics` fits. */
export type PlannerLine = Pick<ClassifiedLine, "kind" | "text" | "isSlideScope"> & {
  raw: string;
};

export type SlidePlanInput = {
  /** The rendered main lines (`getRenderedLines`), in order. Index = line index. */
  lines: PlannerLine[];
  /** Secondary lines, paired with main lines by index. Missing lines are empty. */
  secondaryLines: string[];
  /** Settings with deck and song JSON already merged in. */
  settings: PptSettingsStateType;
};

export type SlidePlan = {
  slides: PlannedSlide[];
  /** Every `----` and `---` line, in order. They become the PPTX sections. */
  sections: PlannedSection[];
  /** One entry per input line, in order: what the line did and which slide was current. */
  lines: PlannedLine[];
  /** Songs with a name, with their line ranges (used to write one file per song). */
  songs: PptMainSectionInfo[];
};

/** Why a slide was started. */
export type NewSlideReason =
  /** The first lyric line of the deck. */
  | "first-slide"
  /** The previous slide is full, or a marker ended it. */
  | "previous-slide-ended"
  /** A `# Title` line: a slide of its own. */
  | "cover"
  /** A `***` line: a slide with nothing on it. */
  | "empty-slide-marker";

export type PlannedSlide = {
  reason: NewSlideReason;
  /** Title of the PPTX section the slide is added to: the latest section, or "" before any. */
  sectionTitle: string;
  background: SlideBackground;
  /** In drawing order. */
  textboxes: PlannedTextbox[];
};

export type SlideBackground = {
  /** `color` for an empty slide when `useBackgroundColorWhenEmpty` is on, else `image`. */
  fill: "image" | "color";
  /** The song whose own background is used, or null for the deck background. */
  songNumber: number | null;
};

type CoverOption = DerivedPptConfig["mainCoverOption"];

/**
 * The text options a textbox is drawn with, as the settings store them. One
 * object is shared by all textboxes of a song, or of a slide override.
 */
export type TextboxStyle = {
  mainContent: ContentSettingsType;
  mainCover: CoverOption;
  secondaryContent: ContentSettingsType;
  secondaryCover: CoverOption;
};

export type PlannedTextbox = {
  /** 1-based: which textbox position (`textboxN` settings) the text is drawn at. */
  textboxNumber: number;
  isCover: boolean;
  /** Indices of the input lines placed here. */
  lineIndices: number[];
  mainLines: string[];
  /** Null when the settings ignore secondary content. */
  secondaryLines: string[] | null;
  style: TextboxStyle;
  /** Set when a slide override styles the textbox: the line index of that override line. */
  slideOverrideLineIndex?: number;
};

export type PlannedSection = {
  kind: "song" | "section";
  /** The name as shown, with automatic numbering applied. */
  title: string;
  /** How many slides exist when the section starts. */
  slidesBefore: number;
};

/** The same values as `LineType` in line-to-slide-mapper.ts. */
export type PlannedLineRole =
  | "normal"
  | "skipped"
  | "cover"
  | "section"
  | "subsection"
  | "empty_slide"
  | "fill_slide"
  | "metadata"
  | "slide_override";

export type PlannedLine = {
  lineIndex: number;
  /** `normal` is the first line of a textbox, `skipped` the other lines of it. */
  role: PlannedLineRole;
  /**
   * 1-based number of the slide that is current after the line is read, 0
   * when there is none yet.
   */
  slideNumber: number;
  /** The current section's title; for a section line, its own. */
  sectionName?: string;
};

// ============================================================================
// Planning
// ============================================================================

export function planSlides(input: SlidePlanInput): SlidePlan {
  return new SlidePlanner(input).plan();
}

type LayoutKind =
  | "song"
  | "section"
  | "cover"
  | "emptySlide"
  | "slideBreak"
  | "metadata"
  | "slideOverride"
  /** Lyric lines, blank lines and JSON that is not a slide override: drawn as text. */
  | "lyric";

function layoutKindOf(line: PlannerLine): LayoutKind {
  switch (line.kind) {
    case "json":
      // Deck and song settings lines are removed before planning. A JSON line
      // left here is a slide override, or text that is drawn as it is.
      return line.isSlideScope ? "slideOverride" : "lyric";
    case "blank":
      // Drawn as an empty lyric line; see QUIRK_FINAL_NEWLINE.
      return "lyric";
    default:
      return line.kind;
  }
}

/** The settings of one song, or of one slide override. */
type ResolvedSettings = {
  /** Counts, backgrounds and secondary-text options (`DerivedPptConfig`). */
  config: DerivedPptConfig;
  style: TextboxStyle;
  /** For a slide override's settings: the line index of the override line. */
  slideOverrideLineIndex?: number;
};

/** What a line is planned with: the counts it is laid out with, and the rest. */
type LineSettings = {
  layout: Pick<DerivedPptConfig, "linePerTextbox" | "totalLineCountPerSlide">;
  resolved: ResolvedSettings;
};

function resolve(config: DerivedPptConfig): ResolvedSettings {
  return {
    config,
    style: {
      mainContent: config.mainContentOption,
      mainCover: config.mainCoverOption,
      secondaryContent: config.secondaryContentOption,
      secondaryCover: config.secondaryCoverOption,
    },
  };
}

/**
 * What a slide override does for the line being planned: nothing, style it
 * (a cover or lyric line on the override's slide), or only lay it out with
 * the override's counts (another line inside the override's slide).
 */
type OverridePart = "none" | "styled" | "inside";

class SlidePlanner {
  private readonly lines: PlannerLine[];
  private readonly secondaryLines: string[];
  private readonly settings: PptSettingsStateType;
  private readonly configBuilder = new PptConfigurationBuilder();
  private readonly mainConfig: MainPptConfig;
  private readonly songSettingsCache = new Map<number, ResolvedSettings>();
  private readonly result: SlidePlan = {
    slides: [],
    sections: [],
    lines: [],
    songs: [],
  };

  /**
   * The next free line slot on the current slide, from 0 to linesPerSlide - 1.
   * 0 means the next lyric line starts a new slide.
   */
  private slot = 0;
  private songCount = 0;
  private currentSectionName: string | undefined;
  /** Numbers used for automatic section numbering: `songNumber.sectionNumber`. */
  private displayNumber = { song: 0, section: 0 };
  /** The song being read; its name is "" before the first song. */
  private currentSong: PptMainSectionInfo = {
    sectionName: "",
    startLineIndex: -1,
    endLineIndex: -1,
  };
  /** See "Slide overrides" below. */
  private slideOverride:
    | { state: "waiting"; override: SlideOverride; lineIndex: number }
    | { state: "styling"; settings: ResolvedSettings }
    | null = null;

  constructor({ lines, secondaryLines, settings }: SlidePlanInput) {
    this.lines = lines;
    this.secondaryLines = secondaryLines;
    this.settings = settings;
    this.mainConfig = this.configBuilder.buildMainConfig(settings);
  }

  plan(): SlidePlan {
    // QUIRK_FINAL_NEWLINE (accepted behaviour): a blank line is planned as an
    // empty lyric line (layoutKindOf), so the empty last line a final newline
    // leaves takes a slot: an extra empty slide when it falls on a slide
    // start, otherwise an empty line in the current textbox or the next one.
    // To change it, leave a blank last line out of `this.lines` in the
    // constructor; it then also stays out of runs and line mappings.
    for (let index = 0; index < this.lines.length; ) {
      index += this.planLine(index);
    }
    this.finishSong(this.lines.length - 1);
    return this.result;
  }

  /** Plans the line at `index` and returns how many lines it used. */
  private planLine(index: number): number {
    const line = this.lines[index];
    const kind = layoutKindOf(line);
    const songSettings = this.getSongSettings();
    const overridePart = this.advanceSlideOverride(kind);
    const settings = this.getLineSettings(overridePart, songSettings);

    switch (kind) {
      case "song":
        this.startSong(index, line);
        return 1;

      case "section":
        this.startSection(index, line);
        return 1;

      case "cover":
        this.placeCover(index, settings);
        return 1;

      case "lyric":
        return this.placeLyricRun(index, settings);

      case "emptySlide":
        this.startSlide("empty-slide-marker", settings.resolved, true);
        this.addLine(index, "empty_slide");
        this.slot = 0;
        return 1;

      case "slideBreak":
        this.addLine(index, "fill_slide");
        this.slot = 0;
        return 1;

      case "slideOverride": {
        const override = parseSlideOverride(line.text);
        if (override) {
          this.waitWithSlideOverride(override, index);
        }
        // QUIRK_OVERRIDE_MID_SLIDE (accepted behaviour): an override between
        // two lines of a slide ends that slide, so the override starts with a
        // fresh slide. To change it: drop this reset; in advanceSlideOverride
        // start a waiting override only at a cover or at a lyric line at slot
        // 0 (so it styles the slide after the current one), and drop the
        // reset to slot 0 where it starts.
        this.slot = 0;
        this.addLine(index, "slide_override");
        return 1;
      }

      case "metadata":
        this.addLine(index, "metadata");
        return 1;
    }
  }

  // --------------------------------------------------------------------------
  // Settings
  // --------------------------------------------------------------------------

  /** The current song's settings section, as the settings store it. */
  private getSongSettingsSection(): SectionSettingsType | undefined {
    if (this.mainConfig.useDifferentSettingForEachSection && this.songCount === 0) {
      // Before the first song: defaults, which use the deck's settings.
      return getSectionSettingsInitialValue({
        settings: PPT_GENERATION_SETTINGS_META,
      });
    }
    return this.mainConfig.section?.[`${SECTION_PREFIX}${this.songCount}`];
  }

  /** The current song's settings, resolved once per song. */
  private getSongSettings(): ResolvedSettings {
    const cached = this.songSettingsCache.get(this.songCount);
    if (cached) return cached;

    const section = this.getSongSettingsSection();
    if (this.mainConfig.useDifferentSettingForEachSection === true && !section) {
      throw new Error("undefined section settings");
    }
    const resolved = resolve(this.configBuilder.buildSectionConfig(section!, this.mainConfig));
    this.songSettingsCache.set(this.songCount, resolved);
    return resolved;
  }

  /** Which counts and which settings a line is planned with. Pure. */
  private getLineSettings(part: OverridePart, song: ResolvedSettings): LineSettings {
    const override =
      this.slideOverride?.state === "styling" ? this.slideOverride.settings : song;
    switch (part) {
      case "none":
        return { layout: song.config, resolved: song };
      case "styled":
        return { layout: override.config, resolved: override };
      case "inside":
        return { layout: override.config, resolved: song };
    }
  }

  // --------------------------------------------------------------------------
  // Slide overrides
  //
  // Lifecycle: an override line puts the override in "waiting"; the next
  // cover or lyric line starts it ("styling") on a new slide, which is laid
  // out with the override's counts and styles its cover and lyric lines. It
  // ends at the next cover or lyric line that starts a slide, at the next
  // override line and at a song line. Only waitWithSlideOverride,
  // advanceSlideOverride and startSong change it.
  // --------------------------------------------------------------------------

  private waitWithSlideOverride(override: SlideOverride, lineIndex: number) {
    this.slideOverride = { state: "waiting", override, lineIndex };
  }

  /**
   * Moves the override lifecycle on for the line about to be planned, and
   * says what the override does for it. Called by planLine, so not for the
   * metadata lines a lyric run takes in; they would not change the state.
   */
  private advanceSlideOverride(kind: LayoutKind): OverridePart {
    const isContent = kind === "cover" || kind === "lyric";
    const current = this.slideOverride;

    if (current?.state === "waiting") {
      if (!isContent) return "none";
      this.slideOverride = {
        state: "styling",
        settings: {
          ...this.resolveSlideOverride(current.override),
          slideOverrideLineIndex: current.lineIndex,
        },
      };
      this.slot = 0;
      return "styled";
    }

    if (current?.state === "styling") {
      if (kind !== "song") {
        if (!isContent) return "inside";
        if (this.slot !== 0) return "styled";
      }
      this.slideOverride = null;
    }
    return "none";
  }

  private resolveSlideOverride(override: SlideOverride): ResolvedSettings {
    const section = this.getSongSettingsSection();
    const usesOwnSongSettings =
      this.mainConfig.useDifferentSettingForEachSection &&
      section &&
      !section.general?.useMainSectionSettings;
    let baseSectionSettings: SectionSettingsType;
    if (usesOwnSongSettings) {
      baseSectionSettings = section;
    } else {
      baseSectionSettings = generateSectionSettingsFromFullSettings(this.settings);
      baseSectionSettings.general.useMainSectionSettings = false;
      baseSectionSettings.general.useMainBackgroundImage = true;
      baseSectionSettings.general.useMainBackgroundColor = true;
    }

    return resolve(
      this.configBuilder.buildSectionConfig(
        applySlideOverrideToSectionSettings({ baseSectionSettings, override }),
        { ...this.mainConfig, useDifferentSettingForEachSection: true },
      ),
    );
  }

  // --------------------------------------------------------------------------
  // Songs and sections
  // --------------------------------------------------------------------------

  private startSong(index: number, line: PlannerLine) {
    this.songCount++;
    // A slide override belongs to the song it is in.
    this.slideOverride = null;
    const title = this.numberSection("song", line.text);
    this.finishSong(index - 1);
    this.currentSong = { sectionName: title, startLineIndex: index, endLineIndex: -1 };
    this.addSection("song", index, title);
    this.slot = 0;
  }

  /** Records the song being read, when it has a name, as ending at `lastLineIndex`. */
  private finishSong(lastLineIndex: number) {
    if (this.currentSong.sectionName !== "") {
      this.result.songs.push({ ...this.currentSong, endLineIndex: lastLineIndex });
    }
  }

  private startSection(index: number, line: PlannerLine) {
    const title = this.numberSection("section", line.text);
    this.addSection("section", index, title);
    this.slot = 0;
  }

  /** Applies automatic numbering ("2. Song", "2.1 Verse") and returns the title. */
  private numberSection(kind: "song" | "section", name: string): string {
    this.displayNumber.section = kind === "section" ? this.displayNumber.section + 1 : 0;

    if (startsWithNumbering(name)) {
      if (kind === "song") {
        this.displayNumber.song = extractNumber(name);
      }
      return name;
    }
    if (!this.settings.general.sectionsAutoNumbering) {
      return name;
    }
    if (kind === "song") {
      this.displayNumber.song++;
      return `${this.displayNumber.song}. ${name}`;
    }
    return `${this.displayNumber.song}.${this.displayNumber.section} ${name}`;
  }

  /** Adds a section and the line's entry. */
  private addSection(kind: "song" | "section", index: number, title: string) {
    this.currentSectionName = title;
    this.result.sections.push({
      kind,
      title,
      slidesBefore: this.result.slides.length,
    });
    this.addLine(index, kind === "song" ? "section" : "subsection");
  }

  // --------------------------------------------------------------------------
  // Slides and textboxes
  // --------------------------------------------------------------------------

  private placeCover(index: number, settings: LineSettings) {
    this.startSlide("cover", settings.resolved, this.lines[index].text === "");
    this.addTextbox([index], 0, settings, true);
    this.addLine(index, "cover");
    this.slot = 0;
  }

  /**
   * Places the lyric line at `index` and the lyric lines after it, up to one
   * textbox worth, in one textbox. Metadata lines between them take no slot.
   * Returns the number of lines used.
   */
  private placeLyricRun(index: number, settings: LineSettings): number {
    const { layout } = settings;
    const run = [index];
    for (let next = index + 1; next < this.lines.length; next++) {
      if (run.length === layout.linePerTextbox) break;
      const kind = layoutKindOf(this.lines[next]);
      if (kind === "lyric") {
        run.push(next);
      } else if (kind !== "metadata") {
        break;
      }
    }

    const { slot } = this;
    const isEmpty = this.lines[index].text === "";
    if (this.result.slides.length === 0) {
      this.startSlide("first-slide", settings.resolved, isEmpty);
    } else if (slot === 0) {
      this.startSlide("previous-slide-ended", settings.resolved, isEmpty);
    }
    this.addTextbox(run, slot, settings, false);
    const lastIndex = run[run.length - 1];
    for (let lineIndex = index; lineIndex <= lastIndex; lineIndex++) {
      const role =
        lineIndex === index ? "normal" : run.includes(lineIndex) ? "skipped" : "metadata";
      this.addLine(lineIndex, role);
    }

    this.slot = slot + run.length === layout.totalLineCountPerSlide ? 0 : slot + run.length;
    return lastIndex - index + 1;
  }

  private startSlide(reason: NewSlideReason, settings: ResolvedSettings, isEmpty: boolean) {
    const { config } = settings;
    const fill = isEmpty && config.isBackgroundColorWhenEmpty ? "color" : "image";
    const usesSongBackground =
      fill === "color" ? config.isUseSectionColor : config.isUseSectionImage;
    this.result.slides.push({
      reason,
      sectionTitle: this.result.sections.at(-1)?.title || "",
      background: {
        fill,
        songNumber: usesSongBackground ? this.songCount : null,
      },
      textboxes: [],
    });
  }

  private addTextbox(
    lineIndices: number[],
    slot: number,
    { layout, resolved }: LineSettings,
    isCover: boolean,
  ) {
    const slide = this.result.slides[this.result.slides.length - 1];
    slide.textboxes.push({
      textboxNumber: Math.floor(slot / layout.linePerTextbox) + 1,
      isCover,
      lineIndices,
      mainLines: lineIndices.map((i) => this.lines[i].text),
      secondaryLines: resolved.config.hasSecondaryContent
        ? lineIndices.map((i) => this.getSecondaryText(i, isCover, resolved.config))
        : null,
      style: resolved.style,
      ...(resolved.slideOverrideLineIndex === undefined
        ? {}
        : { slideOverrideLineIndex: resolved.slideOverrideLineIndex }),
    });
  }

  private getSecondaryText(index: number, isCover: boolean, config: DerivedPptConfig) {
    let text = this.secondaryLines[index]?.trim() ?? "";
    if (isCover) {
      text = getSecondaryCoverTitle(text);
    }
    if (config.toRemoveIdenticalWords) {
      text = removeIdenticalWords(text, this.lines[index]?.raw.trim() || "");
    }
    return text;
  }

  private addLine(index: number, role: PlannedLineRole) {
    this.result.lines.push({
      lineIndex: index,
      role,
      slideNumber: this.result.slides.length,
      sectionName: this.currentSectionName,
    });
  }
}
