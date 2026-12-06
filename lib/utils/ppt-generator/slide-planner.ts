/**
 * Slide planning: decides which slides a lyric document becomes and what is
 * on each of them, as plain data. Nothing here touches pptxgenjs; the writer
 * (`slide-writer.ts`) only draws the plan.
 *
 *   parseLyrics → getRenderedLines ─┐
 *   secondary lines ────────────────┼→ planSlides → SlidePlan → writeSlidePlan → PPTX
 *   resolved settings ──────────────┘
 *
 * How pagination works: every slide has `linesPerSlide` line slots
 * (`lineCountPerTextbox × textboxCountPerContentPerSlide`); textbox N holds
 * slots [(N-1)·L, N·L). The planner walks the lines with a slot cursor. A run
 * of lyric lines (at most one textbox worth) is placed at the cursor and moves
 * it forward; markers move the cursor to the start of the next slide. A run
 * that finds the cursor at the start of a slide starts a new slide.
 *
 * To add a marker: give it a kind in `lib/lyrics/syntax.ts`, map it in
 * `layoutKindOf` below, and handle it in `SlidePlanner.planLine`.
 *
 * The behaviours marked QUIRK reproduce the generator's long-standing output
 * exactly, including where it is surprising. Each is in one place so it can be
 * fixed there (see scripts/AGENTS.md, "Known Limitations").
 */
import { PPT_GENERATION_SETTINGS_META, SECTION_PREFIX } from "@/lib/constant";
import {
  getSecondaryCoverTitle,
  type ClassifiedLine,
} from "@/lib/lyrics/syntax";
import {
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

/** The resolved settings a textbox or slide is drawn with. */
export type SlideSettings = DerivedPptConfig;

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
  /** The first content of the deck. */
  | "first-slide"
  /** The cursor was at the start of a slide: the previous one is full or a marker ended it. */
  | "previous-slide-ended"
  /** A `# Title` line always gets a slide of its own. */
  | "cover"
  /** A `***` line. */
  | "empty-slide-marker";

export type PlannedSlide = {
  /** What started the slide. A cover slide can still receive lyric lines, see QUIRK_COVER_IN_FIRST_SECTION. */
  kind: "cover" | "content" | "empty";
  reason: NewSlideReason;
  /** 1-based song number, 0 before the first song. */
  songNumber: number;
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

export type PlannedTextbox = {
  /** 1-based: which textbox position (`textboxN` settings) the text is drawn at. */
  textboxNumber: number;
  isCover: boolean;
  /** Indices of the input lines placed here. */
  lineIndices: number[];
  mainLines: string[];
  /** Null when the settings ignore secondary content. */
  secondaryLines: string[] | null;
  settings: SlideSettings;
};

export type PlannedSection = {
  kind: "song" | "section";
  /** The name as shown, with automatic numbering applied. */
  title: string;
  lineIndex: number;
  songNumber: number;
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
      // QUIRK_FINAL_NEWLINE: a blank line is drawn like a lyric line (an
      // empty one), so the empty last line a final newline leaves becomes an
      // extra empty slide. Fix: treat a blank last line as nothing here.
      return "lyric";
    default:
      return line.kind;
  }
}

class SlidePlanner {
  private readonly lines: PlannerLine[];
  private readonly secondaryLines: string[];
  private readonly settings: PptSettingsStateType;
  private readonly configBuilder = new PptConfigurationBuilder();
  private readonly mainConfig: MainPptConfig;
  private readonly result: SlidePlan = {
    slides: [],
    sections: [],
    lines: [],
    songs: [],
  };

  /**
   * Line slots used so far, counted in the current song (see the file
   * comment). The position on the current slide is `cursor % linesPerSlide`.
   */
  private cursor = 0;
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
  /** A slide override waits for the next cover or lyric line, then styles that slide. */
  private slideOverride: { override: SlideOverride; started: boolean } | null =
    null;

  constructor({ lines, secondaryLines, settings }: SlidePlanInput) {
    this.lines = lines;
    this.secondaryLines = secondaryLines;
    this.settings = settings;
    this.mainConfig = this.configBuilder.buildMainConfig(settings);
  }

  plan(): SlidePlan {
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
    const settings = this.getLineSettings(kind, songSettings);

    switch (kind) {
      case "song":
        this.startSong(index, line, settings);
        return 1;

      case "section":
        this.startSection(index, line, settings);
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
        this.startSlide("empty", "empty-slide-marker", settings, true);
        this.moveToNextSlide(settings);
        this.cursor += settings.totalLineCountPerSlide; // the empty slide's slots
        return 1;

      case "slideBreak":
        this.addLine(index, "fill_slide");
        this.moveToNextSlide(settings);
        return 1;

      case "slideOverride": {
        const override = parseSlideOverride(line.text);
        if (override) {
          this.slideOverride = { override, started: false };
        }
        // QUIRK_OVERRIDE_MID_SLIDE: an override between two lines of a slide
        // ends that slide, so the override starts with a fresh slide. Fix:
        // drop the move and let the override style the slide after the
        // current one.
        if (this.slotOnSlide(settings) !== 0) {
          this.moveToNextSlide(settings);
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

  private getSongSettings(): SlideSettings {
    const section = this.getSongSettingsSection();
    if (this.mainConfig.useDifferentSettingForEachSection === true && !section) {
      throw new Error("undefined section settings");
    }
    return this.configBuilder.buildSectionConfig(section!, this.mainConfig);
  }

  /**
   * The settings a line is laid out with. A slide override applies to the
   * first cover or lyric line after it, and keeps styling the lines that
   * follow on the same slide. It ends when a new slide starts or at any other
   * line (a marker, section or metadata line).
   */
  private getLineSettings(kind: LayoutKind, songSettings: SlideSettings): SlideSettings {
    const isContent = kind === "cover" || kind === "lyric";
    const pending = this.slideOverride;

    if (pending && !pending.started) {
      if (!isContent) {
        // QUIRK_OVERRIDE_CARRIES_ACROSS_SONGS: an override with no lyric line
        // after it in its song waits through the next song header and
        // styles that song's cover. Fix: drop it at a song header.
        return songSettings;
      }
      pending.started = true;
      // QUIRK_OVERRIDE_LINE_COUNTS: only this first line is laid out with the
      // override's line and textbox counts; the rest of the slide uses the
      // song's counts with the override's styling. An override that changes
      // `lineCountPerTextbox` or `textboxCountPerContentPerSlide` therefore
      // mis-paginates. Fix: lay out the whole slide with the override's counts
      // and start the next slide afterwards.
      return this.getOverrideSettings(pending.override);
    }

    if (pending?.started) {
      if (isContent && this.slotOnSlide(songSettings) !== 0) {
        return {
          ...this.getOverrideSettings(pending.override),
          linePerTextbox: songSettings.linePerTextbox,
          textboxCountPerSlide: songSettings.textboxCountPerSlide,
          totalLineCountPerSlide: songSettings.totalLineCountPerSlide,
        };
      }
      // QUIRK_OVERRIDE_ENDS_AT_ANY_LINE: a metadata line (or any marker)
      // inside the override's slide ends the override, so the rest of that
      // slide has the song's styling. Fix: end it only when a slide starts.
      this.slideOverride = null;
    }
    return songSettings;
  }

  private getOverrideSettings(override: SlideOverride): SlideSettings {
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

    return this.configBuilder.buildSectionConfig(
      applySlideOverrideToSectionSettings({ baseSectionSettings, override }),
      { ...this.mainConfig, useDifferentSettingForEachSection: true },
    );
  }

  // --------------------------------------------------------------------------
  // Songs and sections
  // --------------------------------------------------------------------------

  private startSong(index: number, line: PlannerLine, settings: SlideSettings) {
    this.songCount++;
    const title = this.numberSection("song", line.text);
    this.finishSong(index - 1);
    this.currentSong = { sectionName: title, startLineIndex: index, endLineIndex: -1 };
    const isFirstSectionOfDeck = this.addSection("song", index, title);

    // A new song starts on a new slide. QUIRK_SONG_START_CURSOR: the cursor
    // is set to the lines since the last named song (normally 0; every line
    // above it for the first song, and an unnamed song's lines for the song
    // after it) plus one slide of the song before (the settings this header
    // line was read with). That is a slide start only when there are no such
    // lines and both songs have the same slide size; otherwise the song's
    // first lyric line can land on the previous slide, and a cover is drawn
    // at another textbox's position. Fix: start a slide at the song's first
    // content line (set the cursor to 0 and treat 0 as "new slide").
    const linesSinceLastNamedSong =
      index - (this.result.songs.at(-1)?.endLineIndex ?? -1) - 1;
    this.cursor =
      linesSinceLastNamedSong +
      (isFirstSectionOfDeck ? 0 : settings.totalLineCountPerSlide);
  }

  /** Records the song being read, when it has a name, as ending at `lastLineIndex`. */
  private finishSong(lastLineIndex: number) {
    if (this.currentSong.sectionName !== "") {
      this.result.songs.push({ ...this.currentSong, endLineIndex: lastLineIndex });
    }
  }

  private startSection(index: number, line: PlannerLine, settings: SlideSettings) {
    const title = this.numberSection("section", line.text);
    const isFirstSectionOfDeck = this.addSection("section", index, title);
    // A section starts a new slide. QUIRK_FIRST_SECTION_KEEPS_SLIDE: not when
    // it is the deck's first section, so lines above the first song or
    // section share a slide with the lines below it. Fix: move always.
    if (!isFirstSectionOfDeck) {
      this.moveToNextSlide(settings);
    }
  }

  /** Applies automatic numbering ("2. Song", "2.1 Verse") and returns the title. */
  private numberSection(kind: "song" | "section", name: string): string {
    this.displayNumber.section = kind === "section" ? this.displayNumber.section + 1 : 0;

    if (startsWithNumbering(name)) {
      // QUIRK_NUMBERED_SECTION_SETS_SONG_NUMBER: a numbered name sets the
      // song number, even on a section line ("--- 3. Verse" makes the next
      // automatic numbers 3.x and 4.). Fix: only on song lines.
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
      lineIndex: index,
      songNumber: this.songCount,
      slidesBefore: this.result.slides.length,
    });
    this.addLine(index, kind === "song" ? "section" : "subsection");
    return this.result.sections.length === 1;
  }

  // --------------------------------------------------------------------------
  // Slides and textboxes
  // --------------------------------------------------------------------------

  private placeCover(index: number, settings: SlideSettings) {
    const isInFirstSectionOfDeck = this.result.sections.length <= 1;
    const slot = this.slotOnSlide(settings);
    this.startSlide("cover", "cover", settings, this.lines[index].text === "");
    this.addTextbox([index], slot, settings, true);
    this.addLine(index, "cover");

    // QUIRK_COVER_IN_FIRST_SECTION: a cover ends its slide, except in the
    // deck's first section, where the cursor stays put. When lines above the
    // first song left the cursor inside a slide, the next lyric line is drawn
    // on the cover slide. Fix: move always.
    if (!isInFirstSectionOfDeck) {
      this.moveToNextSlide(settings);
    }
  }

  /**
   * Places the lyric line at `index` and the lyric lines after it, up to one
   * textbox worth, in one textbox. Returns the number of lines placed.
   */
  private placeLyricRun(index: number, settings: SlideSettings): number {
    const run = [index];
    while (
      run.length < settings.linePerTextbox &&
      index + run.length < this.lines.length &&
      layoutKindOf(this.lines[index + run.length]) === "lyric"
    ) {
      run.push(index + run.length);
    }

    const slot = this.slotOnSlide(settings);
    if (this.result.slides.length === 0) {
      this.startSlide("content", "first-slide", settings, this.lines[index].text === "");
    } else if (slot === 0) {
      this.startSlide("content", "previous-slide-ended", settings, this.lines[index].text === "");
    }
    // QUIRK_RUN_STARTS_INSIDE_TEXTBOX: a run is placed at the cursor even
    // when the cursor is inside a textbox (a shorter run before it was cut
    // off by a metadata line, or the slide size changed). It is then drawn at
    // the same textbox position as the run before, on top of it, and it can
    // hold more lines than are left on the slide. Fix: move the cursor to the
    // next textbox start before placing a run, and to the next slide when
    // the run does not fit.
    this.addTextbox(run, slot, settings, false);
    this.addLine(run[0], "normal");
    run.slice(1).forEach((lineIndex) => this.addLine(lineIndex, "skipped"));

    this.cursor += run.length;
    return run.length;
  }

  private startSlide(
    kind: PlannedSlide["kind"],
    reason: NewSlideReason,
    settings: SlideSettings,
    isEmpty: boolean,
  ) {
    const fill =
      isEmpty && settings.isBackgroundColorWhenEmpty ? "color" : "image";
    const usesSongBackground =
      fill === "color" ? settings.isUseSectionColor : settings.isUseSectionImage;
    this.result.slides.push({
      kind,
      reason,
      songNumber: this.songCount,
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
    settings: SlideSettings,
    isCover: boolean,
  ) {
    const slide = this.result.slides[this.result.slides.length - 1];
    slide.textboxes.push({
      textboxNumber: Math.floor(slot / settings.linePerTextbox) + 1,
      isCover,
      lineIndices,
      mainLines: lineIndices.map((i) => this.lines[i].text),
      secondaryLines: settings.hasSecondaryContent
        ? lineIndices.map((i) => this.getSecondaryText(i, isCover, settings))
        : null,
      settings,
    });
  }

  private getSecondaryText(index: number, isCover: boolean, settings: SlideSettings) {
    let text = this.secondaryLines[index]?.trim() ?? "";
    if (isCover) {
      text = getSecondaryCoverTitle(text);
    }
    if (settings.toRemoveIdenticalWords) {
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
  // --------------------------------------------------------------------------

  /** Position of the cursor on the current slide, 0 at a slide start. */
  private slotOnSlide(settings: SlideSettings): number {
    return this.cursor % settings.totalLineCountPerSlide;
  }

  /**
   * Moves the cursor to the start of the next slide, so the next lyric line
   * starts a new slide. At a slide start it skips one slide's worth of slots,
   * which changes nothing for the song's slide size.
   */
  private moveToNextSlide(settings: SlideSettings) {
    this.cursor += settings.totalLineCountPerSlide - this.slotOnSlide(settings);
  }
}
