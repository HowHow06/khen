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
 * slots [(N-1)·L, N·L). The planner walks the lines with a slot cursor (see
 * "Cursor" below). A run of lyric lines (at most one textbox worth) is placed
 * at the cursor and moves it forward; markers move the cursor to the start of
 * the next slide. A run that finds the cursor at a slide start starts a slide.
 *
 * To add a marker: give it a kind in `lib/lyrics/syntax.ts`, map it in
 * `layoutKindOf` below, and handle it in `SlidePlanner.planLine`.
 *
 * The behaviours marked QUIRK_* reproduce the old generator's output exactly,
 * including where it is surprising. Each comment says what happens, which
 * places are involved and what a fix would have to change (also listed in
 * scripts/AGENTS.md, "Known Limitations"). The plans of
 * __tests__/fixtures/layout-edge-cases are snapshotted, so a fix shows up as
 * a snapshot diff there.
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
  /** The cursor was at a slide start: the previous slide is full or a marker ended it. */
  | "previous-slide-ended"
  /** A `# Title` line always starts a slide (which can still receive lyric lines, see QUIRK_COVER_IN_FIRST_SECTION). */
  | "cover"
  /** A `***` line: a slide with nothing on it. */
  | "empty-slide-marker";

export type PlannedSlide = {
  reason: NewSlideReason;
  /** Title of the PPTX section the slide is added to: the latest section, or "" before any. */
  sectionTitle: string;
  background: SlideBackground;
  /** In drawing order. Two textboxes can share a number, see QUIRK_RUN_STARTS_INSIDE_TEXTBOX. */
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
   * when there is none yet. For `***` it is the slide before the empty slide,
   * see QUIRK_EMPTY_SLIDE_LINE_POINTS_BACK.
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

/** What a slide override does for the line being planned. */
type OverridePart = "none" | "first-line" | "rest-of-slide";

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

  /** Line slots used, counted from `cursorCountsFrom`; see "Cursor" below. */
  private cursor = 0;
  /**
   * The line the cursor counts from: the header of the latest song that
   * follows a named song, and 0 before that. Used only by `cursorAfterSongHeader`.
   */
  private cursorCountsFrom = 0;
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
    | { state: "waiting"; override: SlideOverride }
    | { state: "styling"; settings: ResolvedSettings }
    | null = null;

  constructor({ lines, secondaryLines, settings }: SlidePlanInput) {
    this.lines = lines;
    this.secondaryLines = secondaryLines;
    this.settings = settings;
    this.mainConfig = this.configBuilder.buildMainConfig(settings);
  }

  plan(): SlidePlan {
    // QUIRK_FINAL_NEWLINE: a blank line is planned as an empty lyric line
    // (layoutKindOf), so the empty last line a final newline leaves takes a
    // slot: an extra empty slide when it falls on a slide start, otherwise an
    // empty line in the current textbox or the next one. Fix: leave a blank
    // last line out of `this.lines` in the constructor; it then also stays
    // out of runs and line mappings.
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
    const overridePart = this.advanceSlideOverride(kind, songSettings);
    const settings = this.getLineSettings(overridePart, songSettings);
    const { layout } = settings;

    switch (kind) {
      case "song":
        this.startSong(index, line, layout);
        return 1;

      case "section":
        this.startSection(index, line, layout);
        return 1;

      case "cover":
        this.placeCover(index, settings);
        return 1;

      case "lyric":
        return this.placeLyricRun(index, settings);

      case "emptySlide":
        // QUIRK_EMPTY_SLIDE_LINE_POINTS_BACK: the `***` line is recorded
        // before its slide exists, so its line mapping points at the slide
        // before the empty one. Fix: call addLine after startSlide.
        this.addLine(index, "empty_slide");
        this.startSlide("empty-slide-marker", settings.resolved, true);
        this.moveToNextSlideStart(layout);
        this.useUpEmptySlide(layout);
        return 1;

      case "slideBreak":
        this.addLine(index, "fill_slide");
        this.moveToNextSlideStart(layout);
        return 1;

      case "slideOverride": {
        const override = parseSlideOverride(line.text);
        if (override) {
          this.waitWithSlideOverride(override);
        }
        // QUIRK_OVERRIDE_MID_SLIDE: an override between two lines of a slide
        // ends that slide, so the override starts with a fresh slide. Fix:
        // drop this move, and make advanceSlideOverride start a waiting
        // override only at a lyric line at slot 0 (or a cover), so that it
        // styles the slide after the current one.
        if (this.slotOnSlide(layout) !== 0) {
          this.moveToNextSlideStart(layout);
        }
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
      case "first-line":
        // QUIRK_OVERRIDE_LINE_COUNTS: see advanceSlideOverride.
        return { layout: override.config, resolved: override };
      case "rest-of-slide":
        return { layout: song.config, resolved: override };
    }
  }

  // --------------------------------------------------------------------------
  // Slide overrides
  //
  // Lifecycle: an override line puts the override in "waiting"; the next
  // cover or lyric line starts it ("styling"), and it styles the lines that
  // follow on the same slide; it ends at the next line that is not on that
  // slide. Only waitWithSlideOverride and advanceSlideOverride change it.
  // --------------------------------------------------------------------------

  private waitWithSlideOverride(override: SlideOverride) {
    this.slideOverride = { state: "waiting", override };
  }

  /**
   * Moves the override lifecycle on for the line about to be planned, and
   * says what the override does for it. Called once for every line.
   */
  private advanceSlideOverride(kind: LayoutKind, song: ResolvedSettings): OverridePart {
    const isContent = kind === "cover" || kind === "lyric";
    const current = this.slideOverride;

    if (current?.state === "waiting") {
      // QUIRK_OVERRIDE_CARRIES_ACROSS_SONGS: a waiting override waits through
      // every other line, a song header included, so an override with no
      // lyric line after it in its song styles the next song's cover. Fix:
      // set `this.slideOverride = null` in startSong.
      if (!isContent) return "none";
      this.slideOverride = {
        state: "styling",
        settings: this.resolveSlideOverride(current.override),
      };
      // QUIRK_OVERRIDE_LINE_COUNTS: only this first line is laid out with the
      // override's line and textbox counts (getLineSettings); the cursor is
      // read modulo the override's slide size without starting a slide, and
      // the rest of the slide uses the song's counts. An override that
      // changes `lineCountPerTextbox` or `textboxCountPerContentPerSlide`
      // therefore mis-paginates. Fix, all together: start a new slide for the
      // first line (placeLyricRun/placeCover); lay out "rest-of-slide" lines
      // with the override's counts (getLineSettings) and test the slide end
      // below with them; and when the override ends, move the cursor to a
      // slide start for the song's size.
      return "first-line";
    }

    if (current?.state === "styling") {
      if (isContent && this.slotOnSlide(song.config) !== 0) {
        return "rest-of-slide";
      }
      // QUIRK_OVERRIDE_ENDS_AT_ANY_LINE: any line that is not a cover or
      // lyric line ends the override, even inside its slide (a metadata
      // line), so the rest of that slide has the song's styling. Fix: keep
      // "styling" through such lines and end it only at a song header or at
      // a cover or lyric line at a slide start.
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

  /** `layout`: the counts this header line is read with, i.e. the previous song's. */
  private startSong(index: number, line: PlannerLine, layout: LineSettings["layout"]) {
    this.songCount++;
    const title = this.numberSection("song", line.text);
    if (this.currentSong.sectionName !== "") {
      this.cursorCountsFrom = index;
    }
    this.finishSong(index - 1);
    this.currentSong = { sectionName: title, startLineIndex: index, endLineIndex: -1 };
    const isFirstSectionOfDeck = this.addSection("song", index, title);
    this.cursor = this.cursorAfterSongHeader(index, layout, isFirstSectionOfDeck);
  }

  /**
   * QUIRK_SONG_START_CURSOR: where the cursor is after a song header. The
   * intent is "the song starts on a new slide"; what the old generator did is
   * this sum, which is a slide start only in the normal case:
   *
   *   (header line − cursorCountsFrom) + (deck's first section ? 0 : one slide
   *   of the previous song's size)
   *
   * Examples with onsite Chinese (2 slots per slide):
   * - A second song after a named song: (i − i) + 2 = 2, slot 0: new slide.
   * - "@author: x" then "---- Song" (the first song, on line 1): 1 + 0 = 1,
   *   slot 1. The song's cover is drawn at textbox 2's position
   *   (QUIRK_COVER_AT_CURSOR_TEXTBOX) and, since a cover in the first section
   *   does not move the cursor (QUIRK_COVER_IN_FIRST_SECTION), the song's
   *   first lyric line is drawn on the cover slide. Without a cover, the
   *   first lyric line joins the slide of the lines above the song.
   * - Per-song settings, song A at 2 slots then song B at 3: 0 + 2 = 2, slot
   *   2 of 3, so B's first lyric line joins A's last slide.
   * - After an unnamed song (`---- ` with automatic numbering off) the
   *   unnamed song's lines are counted too.
   *
   * Fix: return 0 (slot 0 makes the next lyric line start a slide); this also
   * removes `cursorCountsFrom`. Lines above the first song then still share a
   * slide with a cover in the first section unless QUIRK_COVER_IN_FIRST_SECTION
   * is fixed too.
   */
  private cursorAfterSongHeader(
    index: number,
    previousLayout: LineSettings["layout"],
    isFirstSectionOfDeck: boolean,
  ): number {
    const linesCounted = index - this.cursorCountsFrom;
    const oneSlide = isFirstSectionOfDeck ? 0 : previousLayout.totalLineCountPerSlide;
    return linesCounted + oneSlide;
  }

  /** Records the song being read, when it has a name, as ending at `lastLineIndex`. */
  private finishSong(lastLineIndex: number) {
    if (this.currentSong.sectionName !== "") {
      this.result.songs.push({ ...this.currentSong, endLineIndex: lastLineIndex });
    }
  }

  private startSection(index: number, line: PlannerLine, layout: LineSettings["layout"]) {
    const title = this.numberSection("section", line.text);
    const isFirstSectionOfDeck = this.addSection("section", index, title);
    // A section starts a new slide. QUIRK_FIRST_SECTION_KEEPS_SLIDE: not when
    // it is the deck's first section (no song before it), so lyric lines
    // above it share a slide with the lyric lines below it. Fix: move always.
    // (For a `----` line above which there are lines, see
    // QUIRK_SONG_START_CURSOR.)
    if (!isFirstSectionOfDeck) {
      this.moveToNextSlideStart(layout);
    }
  }

  /** Applies automatic numbering ("2. Song", "2.1 Verse") and returns the title. */
  private numberSection(kind: "song" | "section", name: string): string {
    this.displayNumber.section = kind === "section" ? this.displayNumber.section + 1 : 0;

    if (startsWithNumbering(name)) {
      // QUIRK_NUMBERED_SECTION_SETS_SONG_NUMBER: a numbered name sets the
      // song number, even on a section line ("--- 3. Verse" makes the next
      // automatic numbers 3.x and 4.). Fix: set it only when kind is "song".
      this.displayNumber.song = extractNumber(name);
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

  /** Adds a section and the line's entry; returns true when it is the deck's first section. */
  private addSection(kind: "song" | "section", index: number, title: string): boolean {
    this.currentSectionName = title;
    this.result.sections.push({
      kind,
      title,
      slidesBefore: this.result.slides.length,
    });
    this.addLine(index, kind === "song" ? "section" : "subsection");
    return this.result.sections.length === 1;
  }

  // --------------------------------------------------------------------------
  // Slides and textboxes
  // --------------------------------------------------------------------------

  private placeCover(index: number, settings: LineSettings) {
    const isInFirstSectionOfDeck = this.result.sections.length <= 1;
    const slot = this.slotOnSlide(settings.layout);
    this.startSlide("cover", settings.resolved, this.lines[index].text === "");
    // QUIRK_COVER_AT_CURSOR_TEXTBOX: a cover starts a slide but is placed at
    // the cursor's textbox, so with the cursor inside a slide (a lyric line
    // just before the cover, or QUIRK_SONG_START_CURSOR) it is drawn at
    // textbox 2's (or N's) horizontal position. Fix: place it at slot 0 here.
    this.addTextbox([index], slot, settings, true);
    this.addLine(index, "cover");

    // QUIRK_COVER_IN_FIRST_SECTION: a cover ends its slide, except in the
    // deck's first section (at most one section so far), where the cursor
    // stays put. With the cursor inside a slide, the next lyric line is then
    // drawn on the cover slide. Fix: move always.
    if (!isInFirstSectionOfDeck) {
      this.moveToNextSlideStart(settings.layout);
    }
  }

  /**
   * Places the lyric line at `index` and the lyric lines after it, up to one
   * textbox worth, in one textbox. Returns the number of lines placed.
   */
  private placeLyricRun(index: number, settings: LineSettings): number {
    const { layout } = settings;
    const run = [index];
    while (
      run.length < layout.linePerTextbox &&
      index + run.length < this.lines.length &&
      layoutKindOf(this.lines[index + run.length]) === "lyric"
    ) {
      run.push(index + run.length);
    }

    const slot = this.slotOnSlide(layout);
    const isEmpty = this.lines[index].text === "";
    if (this.result.slides.length === 0) {
      this.startSlide("first-slide", settings.resolved, isEmpty);
    } else if (slot === 0) {
      this.startSlide("previous-slide-ended", settings.resolved, isEmpty);
    }
    // QUIRK_RUN_STARTS_INSIDE_TEXTBOX: a run is placed at the cursor even
    // when the cursor is inside a textbox: after a shorter run was cut off by
    // a metadata line, or after the slide size changed (QUIRK_SONG_START_CURSOR,
    // QUIRK_OVERRIDE_LINE_COUNTS). It is then drawn at the same textbox
    // position as the run before, on top of it, and it can end past the
    // slide's last slot, after which `cursor % linesPerSlide` is not 0 again
    // and later runs are drawn on this slide too. Fix, both here: move the
    // cursor to the next textbox start before placing a run, and start a new
    // slide when the run does not fit on the current one.
    this.addTextbox(run, slot, settings, false);
    this.addLine(run[0], "normal");
    run.slice(1).forEach((lineIndex) => this.addLine(lineIndex, "skipped"));

    this.cursor += run.length;
    return run.length;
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

  // --------------------------------------------------------------------------
  // Cursor
  //
  // `cursor` counts line slots. Invariant: `cursor % linesPerSlide` is the
  // slot on the current slide (0: the next lyric line starts a slide), for the
  // `linesPerSlide` the current slide was started with. The cursor is never
  // re-aligned when `linesPerSlide` changes, and it changes in two places:
  // - at a song header, to the new song's size (cursorAfterSongHeader,
  //   QUIRK_SONG_START_CURSOR);
  // - for the first line of a slide override that changes the counts, to the
  //   override's size and back (QUIRK_OVERRIDE_LINE_COUNTS).
  // After such a change the cursor is read modulo the new size, so the
  // absolute value matters, including the extra slide moveToNextSlideStart
  // adds at a slide start.
  //
  // A representation as explicit (slide, textbox, line) positions would need
  // this absolute count anyway to reproduce those two quirks, so the cursor
  // stays a count until they are fixed.
  // --------------------------------------------------------------------------

  /** Position of the cursor on the current slide, 0 at a slide start. */
  private slotOnSlide(layout: LineSettings["layout"]): number {
    return this.cursor % layout.totalLineCountPerSlide;
  }

  /**
   * Moves the cursor to the start of the next slide, so the next lyric line
   * starts a slide. Already at a slide start it still moves a whole slide
   * (cursor += linesPerSlide): no visible change while the slide size stays
   * the same, but it shifts the slot read with a different size later.
   */
  private moveToNextSlideStart(layout: LineSettings["layout"]) {
    this.cursor += layout.totalLineCountPerSlide - this.slotOnSlide(layout);
  }

  /** After `***`: the empty slide uses up one slide's worth of slots. */
  private useUpEmptySlide(layout: LineSettings["layout"]) {
    this.cursor += layout.totalLineCountPerSlide;
  }
}
