import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { PRESET_CONTENT_BOUNDS } from "../../lib/constant/content-bounds";
import type { LyricDiagnostic } from "../../lib/lyrics/diagnostics";
import type {
  LyricsDocument,
  ParsedLine,
  ParsedSong,
} from "../../lib/lyrics/parse";
import type { PptSettingsStateType } from "../../lib/types";
import type { LineToSlideMapping } from "../../lib/utils/ppt-generator/line-to-slide-mapper";
import type { SlidePlan } from "../../lib/utils/ppt-generator/slide-planner";
import { hydrateCliImageSettings } from "./assets";
import {
  editFontSizes,
  FONT_FIT_CODES,
  findFontTargets,
  preferSlideLines,
  searchFitSizes,
  songOfWarning,
  stillWarningTargets,
  toFontSuggestions,
  warningKey,
} from "./font-fit";
import type { FontFixContext, FontSuggestion } from "./font-fit";
import {
  buildInlineOverrideSchema,
  validateInlineOverrides,
} from "./inline-overrides";
import { MAX_FILENAME_BYTES, utf8Bytes } from "./output";
import { CLI_PRESETS, resolvePresetId } from "./presets";
import { songSettingsFix } from "./settings-fix";
import { checkPreviewSlides, previewBadges } from "./preview";

type Diagnostic = LyricDiagnostic & Record<string, unknown>;

type TextOverflowDetector = (args: {
  previewConfig: any;
  lineMappings: LineToSlideMapping[];
  mainLines: string[];
  secondaryLines: string[];
  contentWidthPxBySlideIdx?: Array<number | null>;
  /** The preset each slide (0-based) is laid out with. */
  presetIdBySlideIdx?: Array<string | null>;
  /** Only TEXT_WRAP and TEXT_NEAR_BOUNDARY are needed: the font size search. */
  wrapOnly?: boolean;
}) => Promise<{
  warnings: Array<Record<string, any>>;
  overflowSlideIndices: number[];
}>;

export type WorkflowOptions = {
  main: string;
  secondary?: string;
  autoPinyin: boolean;
  output: string;
  filename?: string;
  /** Appended to the file name as `-<variantName>` (one variant of `batch`). */
  variantName?: string;
  preset?: string;
  previewGrid?: string;
  /** Slides the preview image shows, enlarged, instead of the whole deck. */
  previewSlides?: number[];
  report?: string;
  sectionPresets: string[];
  /** Also enforce the service-file conventions (see validateLyricsDocument). */
  strict?: boolean;
  /** Treat warnings that are not acknowledged as blocking. */
  failOnWarning?: boolean;
  textOverflowDetector?: TextOverflowDetector;
};

export type CliReport = {
  version: 2;
  /** True when nothing blocks generation: no errors, and no warnings if --fail-on-warning. */
  ok: boolean;
  /** False when errors in the input stopped the run before slides were laid out. */
  rendered: boolean;
  input: {
    main: string;
    secondary: string | null;
    autoPinyin: boolean;
    preset: string | null;
    sectionPresets: string[];
    strict: boolean;
  };
  summary: {
    mainLineCount: number;
    secondaryLineCount: number;
    songCount: number;
    subsectionCount: number;
    slideCount: number;
    hasCover: boolean;
  };
  outputs: {
    pptx?: string;
    previewGrid?: string;
    report?: string;
  };
  overflowSlideIndices: number[];
  /** Per song and setting, the largest font size that clears its TEXT_WRAP / TEXT_NEAR_BOUNDARY warnings. */
  fontSuggestions: FontSuggestion[];
  /** One entry per song, with the preset its slides were actually laid out with. */
  sections: Array<{
    index: number;
    name: string;
    preset: string | null;
    slideIndices: number[];
  }>;
  /** `@khen-note` lines: instructions for whoever prepares the deck. */
  notes: Array<{
    songIndex: number;
    songName: string;
    key: string;
    text: string;
    lineNumber: number;
  }>;
  /** `lineNumber` is the 1-based line in the main lyrics file. */
  lineMappings: Array<{
    lineNumber: number;
    slideIndex: number;
    lineType: string;
    sectionName?: string;
    isSpecialLine: boolean;
  }>;
  errors: Diagnostic[];
  /** Warnings that nothing has accepted. */
  warnings: Diagnostic[];
  /** Warnings accepted by an `@khen-allow` line. They never block. */
  acknowledged: Diagnostic[];
  info: Diagnostic[];
};

async function loadRuntimeModules() {
  // Loaded lazily and in this order: the web app's modules depend on each
  // other in ways that break when imported statically from a script.
  const constants = await import("../../lib/constant/ppt-generator");
  const lyrics = await import("../../lib/lyrics");
  const { createPptInstance } =
    await import("../../lib/utils/ppt-generator/ppt-generation");
  const { buildPreviewConfigFromPres } =
    await import("../../lib/utils/ppt-generator/ppt-preview");
  const { getPinyin } = await import("../../lib/utils/pinyin");
  const { getLineMappingsFromPlan } =
    await import("../../lib/utils/ppt-generator/line-to-slide-mapper");
  const { mergeOverwritesWithSettings } =
    await import("../../lib/utils/ppt-generator/settings-diff");
  const { combineWithDefaultSettings } =
    await import("../../lib/utils/ppt-generator/settings-generator");
  const { parsePptFilename } =
    await import("../../lib/utils/ppt-generator/settings-utils");
  const presets = await import("../../lib/presets/ppt-generator");

  return {
    constants,
    lyrics,
    createPptInstance,
    buildPreviewConfigFromPres,
    getPinyin,
    getLineMappingsFromPlan,
    mergeOverwritesWithSettings,
    combineWithDefaultSettings,
    parsePptFilename,
    presets: presets as unknown as Record<string, PptSettingsStateType>,
  };
}

type Runtime = Awaited<ReturnType<typeof loadRuntimeModules>>;

async function loadSettings(
  runtime: Runtime,
  presetName: string | undefined,
): Promise<{
  settings: PptSettingsStateType;
  presetId: string | null;
}> {
  let settings = runtime.combineWithDefaultSettings({} as PptSettingsStateType);
  let presetId: string | null = null;

  if (presetName) {
    presetId = resolvePresetId(presetName);
    const preset = runtime.presets[presetId];
    if (!preset) {
      throw new Error(
        `Preset "${presetId}" was resolved but not found in source presets.`,
      );
    }
    settings = runtime.combineWithDefaultSettings(preset);
  }

  return { settings, presetId };
}

/** The secondary lyrics: the --secondary file, auto pinyin, or the main text again. */
function secondaryTextFor(
  runtime: Runtime,
  options: WorkflowOptions,
  mainText: string,
  secondaryFileText: string | undefined,
): string {
  if (secondaryFileText !== undefined) {
    return secondaryFileText;
  }
  if (options.autoPinyin) {
    return runtime.getPinyin({ text: mainText, hasTone: false });
  }
  return mainText;
}

/**
 * Resolves `--section-preset 2=onsite-english` style options to song numbers.
 * A selector is a song number or a song name; a name has to identify one song.
 */
function resolveSectionPresets(
  values: string[],
  document: LyricsDocument,
): {
  presetBySong: Map<number, string>;
  /** The option that set each song's preset, as given. */
  optionBySong: Map<number, string>;
  diagnostics: Diagnostic[];
} {
  const presetBySong = new Map<number, string>();
  const optionBySong = new Map<number, string>();
  const diagnostics: Diagnostic[] = [];
  const songList = document.songs
    .map((song) => `${song.number}=${song.name}`)
    .join(", ");

  for (const value of values) {
    const separatorIndex = value.indexOf("=");
    if (separatorIndex === -1) {
      throw new Error(
        `Invalid --section-preset "${value}". Expected format: 2=onsite-english`,
      );
    }
    const selector = value.slice(0, separatorIndex).trim();
    const presetId = resolvePresetId(value.slice(separatorIndex + 1).trim());
    const matches = document.songs.filter(
      (song) =>
        selector === String(song.number) ||
        selector.toLowerCase() === song.name.toLowerCase(),
    );

    if (matches.length === 0) {
      diagnostics.push({
        type: "error",
        code: "SECTION_PRESET_NO_MATCH",
        message: `--section-preset "${value}" matches no song.`,
        suggestion: `Use a song number or exact song name. Songs in this file: ${songList || "none"}.`,
      });
      continue;
    }
    if (matches.length > 1) {
      diagnostics.push({
        type: "error",
        code: "SECTION_PRESET_AMBIGUOUS",
        message: `--section-preset "${value}" matches ${matches.length} songs with the same name (songs ${matches.map((song) => song.number).join(", ")}).`,
        suggestion:
          "Select the song by number instead, once for each song that needs the preset.",
      });
      continue;
    }
    presetBySong.set(matches[0].number, presetId);
    optionBySong.set(matches[0].number, value);
  }

  return { presetBySong, optionBySong, diagnostics };
}

/** The `general` settings of one song, after every override is applied. */
function getSongGeneralSettings(
  settings: PptSettingsStateType,
  songNumber: number,
  sectionPrefix: string,
): Record<string, any> | undefined {
  return (settings.section as Record<string, any> | undefined)?.[
    `${sectionPrefix}${songNumber}`
  ]?.general;
}

/**
 * A song is laid out with its own settings only when the deck enables
 * per-song settings and the song does not opt back into the deck's.
 */
function songUsesOwnSettings(
  settings: PptSettingsStateType,
  songNumber: number,
  sectionPrefix: string,
): boolean {
  const sectionGeneral = getSongGeneralSettings(
    settings,
    songNumber,
    sectionPrefix,
  );
  return (
    settings.general.useDifferentSettingForEachSection === true &&
    sectionGeneral !== undefined &&
    !sectionGeneral.useMainSectionSettings
  );
}

/** The preset a song's slides are laid out with, after every override is applied. */
function getEffectivePreset(
  settings: PptSettingsStateType,
  songNumber: number,
  sectionPrefix: string,
): string | null {
  const presetChosen = songUsesOwnSettings(settings, songNumber, sectionPrefix)
    ? getSongGeneralSettings(settings, songNumber, sectionPrefix)?.presetChosen
    : settings.general.presetChosen;

  // An unset preset is stored as an empty string.
  return presetChosen || null;
}

/**
 * Song settings that only name the preset the deck already uses change
 * nothing, so it does not matter that they are ignored.
 */
function onlyRepeatsDeckPreset(
  songSettings: Record<string, any>,
  deckPreset: unknown,
): boolean {
  const { general, ...otherCategories } = songSettings;
  const {
    presetChosen,
    useMainSectionSettings: _unused,
    ...otherGeneral
  } = general ?? {};
  return (
    Object.keys(otherCategories).length === 0 &&
    Object.keys(otherGeneral).length === 0 &&
    (presetChosen === undefined || presetChosen === deckPreset)
  );
}

const ENGLISH_PRESET_FOR_CHINESE: Record<string, string> = {
  onsiteChinesePreset: "onsiteEnglishPreset",
  liveChinesePreset: "liveEnglishPreset",
};

const CJK_CHARACTER =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const LETTER = /\p{L}/u;

/**
 * ENGLISH_SONG_CHINESE_PRESET: a song whose lyric lines have letters but no
 * CJK character, laid out with a Chinese preset (pinyin slot, Chinese sizes).
 */
function findEnglishSongsOnChinesePresets({
  document,
  presetBySong,
  songsWithOwnSettings,
  sectionPresetOptions,
  skipSongs,
}: {
  document: LyricsDocument;
  presetBySong: Map<number, string | null>;
  songsWithOwnSettings: Set<number>;
  /** `--section-preset` values, by the song they set. */
  sectionPresetOptions: Map<number, string>;
  skipSongs: Set<number>;
}): Diagnostic[] {
  return document.songs.flatMap((song): Diagnostic[] => {
    const preset = presetBySong.get(song.number);
    const englishPreset = preset
      ? ENGLISH_PRESET_FOR_CHINESE[preset]
      : undefined;
    const lyricLines = document.lines
      .slice(song.startIndex, song.endIndex + 1)
      .filter((line) => line.kind === "lyric");
    if (
      !englishPreset ||
      skipSongs.has(song.number) ||
      !lyricLines.some((line) => LETTER.test(line.raw)) ||
      lyricLines.some((line) => CJK_CHARACTER.test(line.raw))
    ) {
      return [];
    }

    const option = sectionPresetOptions.get(song.number);
    const fix = option
      ? `The Chinese preset comes from the option --section-preset "${option}"; give this song an English preset there instead, e.g. --section-preset ${song.number}=${englishPreset}.`
      : songSettingsFix({
          document,
          song,
          preset,
          usesOwnSettings: songsWithOwnSettings.has(song.number),
          carryDeckSettings: false,
          change: (json) => {
            json.general.presetChosen = englishPreset;
          },
        }).instructions.join(" ");

    return [
      {
        type: "warning",
        code: "ENGLISH_SONG_CHINESE_PRESET",
        message: `Line ${song.headerLineNumber}: song ${song.number} (${song.name}) has no Chinese in its lyrics but is laid out with ${preset}.`,
        suggestion: `${fix} If the song is meant to use the Chinese preset, add \`@khen-allow: ENGLISH_SONG_CHINESE_PRESET -- reason\` below its title line.`,
        lineNumber: song.headerLineNumber,
        contentType: "main",
      },
    ];
  });
}

type PreparedWorkflow = {
  runtime: Runtime;
  options: WorkflowOptions;
  mainText: string;
  /** Text of the --secondary file, when there is one. */
  secondaryFileText: string | undefined;
  mainDocument: LyricsDocument;
  /** Lines the generator works on: settings and `@khen-*` lines removed. Index = generator line index. */
  mainRenderedLines: ParsedLine[];
  secondaryRenderedLines: ParsedLine[];
  settings: PptSettingsStateType;
  globalPresetId: string | null;
  presetBySong: Map<number, string | null>;
  /** Songs laid out with their own settings line, not the deck's settings. */
  songsWithOwnSettings: Set<number>;
  diagnostics: Diagnostic[];
};

/**
 * Everything that can be known without laying out slides: parsed lyrics,
 * resolved settings and input problems. Shared by check, analyze and generate.
 */
async function prepareWorkflow(
  options: WorkflowOptions,
): Promise<PreparedWorkflow> {
  return prepareLyrics(
    await loadRuntimeModules(),
    options,
    await readFile(options.main, "utf-8"),
    options.secondary ? await readFile(options.secondary, "utf-8") : undefined,
  );
}

/** prepareWorkflow for given texts: also used for the edited copies of the font size search. */
async function prepareLyrics(
  runtime: Runtime,
  options: WorkflowOptions,
  mainText: string,
  secondaryFileText: string | undefined,
): Promise<PreparedWorkflow> {
  const { lyrics } = runtime;
  const { SECTION_PREFIX } = runtime.constants;
  const secondaryText = secondaryTextFor(
    runtime,
    options,
    mainText,
    secondaryFileText,
  );
  const mainDocument = lyrics.parseLyrics(mainText);
  const secondaryDocument = lyrics.parseLyrics(secondaryText);

  const diagnostics: Diagnostic[] = [
    ...lyrics.validateLyricsDocument(mainDocument, {
      contentType: "main",
      serviceConventions: options.strict === true,
    }),
    ...(validateInlineOverrides(mainText) as Diagnostic[]),
  ];
  const hasSlideContent = mainDocument.lines.some(
    (line) => line.kind === "cover" || line.kind === "lyric",
  );
  if (!hasSlideContent) {
    diagnostics.push({
      type: "error",
      code: "NO_CONTENT",
      message: `${options.main} has nothing to put on a slide: it has no cover line and no lyric line.`,
      suggestion:
        "Check that the path names the lyrics file you meant, or add songs to it (a ---- Song line, a # Title line and lyric lines).",
      contentType: "main",
    });
  }
  if (options.secondary) {
    diagnostics.push(
      ...lyrics
        .validateLyricsDocument(secondaryDocument, { contentType: "secondary" })
        // Settings and directives are read from the main file only.
        .filter((diagnostic) => diagnostic.type === "error"),
    );
  }
  diagnostics.push(
    ...lyrics.validateSecondaryAlignment(mainDocument, secondaryDocument),
  );

  const sectionPresets = resolveSectionPresets(
    options.sectionPresets,
    mainDocument,
  );
  diagnostics.push(...sectionPresets.diagnostics);

  const { settings: baseSettings, presetId: globalPresetId } =
    await loadSettings(runtime, options.preset);
  await hydrateCliImageSettings(baseSettings, PROJECT_ROOT);
  if (options.sectionPresets.length > 0) {
    baseSettings.general.useDifferentSettingForEachSection = true;
  }

  const sectionOverwrites = new Map<any, Record<string, any> | null>();
  for (const song of mainDocument.songs) {
    const override = song.override as Record<string, any> | null;
    const cliPresetId = sectionPresets.presetBySong.get(song.number);
    sectionOverwrites.set(
      `${SECTION_PREFIX}${song.number}`,
      cliPresetId
        ? {
            ...override,
            general: { ...override?.general, presetChosen: cliPresetId },
          }
        : override,
    );
  }
  const settings = runtime.mergeOverwritesWithSettings(baseSettings, {
    globalOverwrite: mainDocument.globalOverride as Record<string, any> | null,
    sectionOverwrites,
  });

  const deckPresetInFile = (
    mainDocument.globalOverride as Record<string, any> | null
  )?.general?.presetChosen;
  const deckSettingsLineNumber = mainDocument.lines.find(
    (line) =>
      line.jsonRole === "global" && line.json === mainDocument.globalOverride,
  )?.lineNumber;
  if (
    globalPresetId &&
    deckPresetInFile &&
    deckPresetInFile !== globalPresetId
  ) {
    diagnostics.push({
      type: "warning",
      code: "PRESET_OVERRIDDEN_BY_FILE",
      message: `--preset asks for ${globalPresetId}, but line ${deckSettingsLineNumber} of the lyrics file sets presetChosen to ${deckPresetInFile}, and the file wins.`,
      suggestion:
        "Pass the preset the file names, or change presetChosen in the file's deck settings line.",
      lineNumber: deckSettingsLineNumber,
      contentType: "main",
    });
  }

  const presetBySong = new Map<number, string | null>();
  const songsWithOwnSettings = new Set<number>();
  const songsWithIgnoredSettings = new Set<number>();
  for (const song of mainDocument.songs) {
    if (songUsesOwnSettings(settings, song.number, SECTION_PREFIX)) {
      songsWithOwnSettings.add(song.number);
    }
    presetBySong.set(
      song.number,
      getEffectivePreset(settings, song.number, SECTION_PREFIX),
    );
    const ownSettings = sectionOverwrites.get(
      `${SECTION_PREFIX}${song.number}`,
    );
    if (
      ownSettings != null &&
      !songUsesOwnSettings(settings, song.number, SECTION_PREFIX) &&
      !onlyRepeatsDeckPreset(ownSettings, settings.general.presetChosen)
    ) {
      songsWithIgnoredSettings.add(song.number);
      diagnostics.push({
        type: "error",
        code: "SONG_SETTINGS_IGNORED",
        message: `Song ${song.number} (${song.name}) has its own settings on line ${song.headerLineNumber + 1}, but they are ignored and the deck settings are used.`,
        suggestion:
          'Song settings apply only when the first line of the file sets {"general":{"useDifferentSettingForEachSection":true}} and the song\'s JSON sets {"general":{"useMainSectionSettings":false}}.',
        lineNumber: song.headerLineNumber + 1,
        contentType: "main",
      });
    }
  }

  diagnostics.push(
    ...findEnglishSongsOnChinesePresets({
      document: mainDocument,
      presetBySong,
      songsWithOwnSettings,
      sectionPresetOptions: sectionPresets.optionBySong,
      skipSongs: songsWithIgnoredSettings,
    }),
  );

  return {
    runtime,
    options,
    mainText,
    secondaryFileText,
    mainDocument,
    mainRenderedLines: lyrics.getRenderedLines(mainDocument),
    secondaryRenderedLines: lyrics.getRenderedLines(secondaryDocument),
    settings,
    globalPresetId:
      (settings.general as Record<string, any>).presetChosen || globalPresetId,
    presetBySong,
    songsWithOwnSettings,
    diagnostics,
  };
}

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

/** A song's report entry without slides: the same whether or not slides were laid out. */
function describeSong(
  prepared: PreparedWorkflow,
  song: ParsedSong,
): Omit<CliReport["sections"][number], "slideIndices"> {
  return {
    index: song.number,
    name: song.name,
    preset: prepared.presetBySong.get(song.number) ?? prepared.globalPresetId,
  };
}

function buildSectionsReport(
  prepared: PreparedWorkflow,
  plan: SlidePlan,
): CliReport["sections"] {
  const slideCount = plan.slides.length;
  const songStarts = plan.sections.filter((section) => section.kind === "song");
  const { songs } = prepared.mainDocument;

  if (songs.length === 0) {
    return [
      {
        index: 1,
        name: "Slides",
        preset: prepared.globalPresetId,
        slideIndices: Array.from({ length: slideCount }, (_, i) => i + 1),
      },
    ];
  }

  // A song's slides run from the first slide added after its header to the
  // last slide before the next song's header.
  return songs.map((song, index) => {
    const start = songStarts[index];
    const nextSong = songStarts[index + 1];
    const startSlide = Math.max(1, (start?.slidesBefore ?? 0) + 1);
    const endSlide = nextSong
      ? Math.max(startSlide, nextSong.slidesBefore)
      : slideCount;

    return {
      ...describeSong(prepared, song),
      slideIndices: Array.from(
        { length: endSlide - startSlide + 1 },
        (_, offset) => startSlide + offset,
      ),
    };
  });
}

const OVERFLOW_SUGGESTIONS: Record<string, string> = {
  TEXT_WRAP:
    "Lower the font size or split the line into two lines; do not change the words. If the wrap is accepted, add `@khen-allow: TEXT_WRAP -- reason` below the song's title line.",
  TEXT_NEAR_BOUNDARY:
    "Lower the font size or split the line into two lines; do not change the words. If the line is accepted this close to the edge, add `@khen-allow: TEXT_NEAR_BOUNDARY -- reason` below the song's title line.",
};

/**
 * Turns a warning from the overflow check into a report diagnostic: adds a
 * suggestion when the check gave none, and translates line numbers. The check
 * numbers lines by their position among rendered lines; reports use the line
 * number in the file.
 */
function toReportDiagnostic(
  warning: Record<string, any>,
  prepared: PreparedWorkflow,
): Diagnostic {
  const suggestion: string | undefined =
    warning.suggestion ?? OVERFLOW_SUGGESTIONS[warning.code];
  const withSuggestion = (
    suggestion ? { ...warning, suggestion } : warning
  ) as Diagnostic;
  const renderedLineNumber = warning.lineNumber;
  if (typeof renderedLineNumber !== "number") {
    return withSuggestion;
  }
  const usesSecondaryFile =
    warning.contentType === "secondary" && prepared.options.secondary;
  const lines = usesSecondaryFile
    ? prepared.secondaryRenderedLines
    : prepared.mainRenderedLines;
  const fileLineNumber =
    lines[renderedLineNumber - 1]?.lineNumber ?? renderedLineNumber;

  return {
    ...withSuggestion,
    lineNumber: fileLineNumber,
    // An acknowledgement is looked up by the main line that produced the slide.
    mainLineNumber:
      prepared.mainRenderedLines[renderedLineNumber - 1]?.lineNumber,
    message:
      typeof warning.message === "string"
        ? warning.message.replace(
            new RegExp(`\\bLine ${renderedLineNumber}\\b`),
            `Line ${fileLineNumber}`,
          )
        : warning.message,
  } as Diagnostic;
}

function buildReport(
  prepared: PreparedWorkflow,
  rendered: {
    plan: SlidePlan;
    lineMappings: LineToSlideMapping[];
    overflowSlideIndices: number[];
  } | null,
  diagnostics: Diagnostic[],
): CliReport {
  const { options, mainDocument, runtime } = prepared;
  const restored = runtime.lyrics.applyAcknowledgements(
    mainDocument,
    diagnostics,
  ) as Diagnostic[];

  const errors = restored.filter((item) => item.type === "error");
  const acknowledged = restored.filter((item) => item.acknowledged);
  const warnings = restored.filter(
    (item) => item.type === "warning" && !item.acknowledged,
  );
  const info = restored.filter((item) => item.type === "info");
  const countKind = (kind: string) =>
    prepared.mainRenderedLines.filter((line) => line.kind === kind).length;
  const lineMappings = rendered?.lineMappings ?? [];

  return {
    version: 2,
    ok: !restored.some((item) =>
      runtime.lyrics.isBlocking(item, {
        failOnWarning: options.failOnWarning === true,
      }),
    ),
    rendered: rendered !== null,
    input: {
      main: options.main,
      secondary: options.secondary ?? null,
      autoPinyin: options.autoPinyin,
      preset: prepared.globalPresetId,
      sectionPresets: options.sectionPresets,
      strict: options.strict === true,
    },
    summary: {
      mainLineCount: prepared.mainRenderedLines.filter(
        (line) => line.jsonRole !== "slide",
      ).length,
      secondaryLineCount: prepared.secondaryRenderedLines.filter(
        (line) => line.jsonRole !== "slide",
      ).length,
      songCount: mainDocument.songs.length,
      subsectionCount: countKind("section"),
      slideCount: rendered?.plan.slides.length ?? 0,
      hasCover: countKind("cover") > 0,
    },
    outputs: {},
    overflowSlideIndices: rendered?.overflowSlideIndices ?? [],
    fontSuggestions: [],
    sections: rendered
      ? buildSectionsReport(prepared, rendered.plan)
      : mainDocument.songs.map((song) => ({
          ...describeSong(prepared, song),
          slideIndices: [],
        })),
    notes: mainDocument.songs.flatMap((song) =>
      song.notes.map((note) => ({
        songIndex: song.number,
        songName: song.name,
        ...note,
      })),
    ),
    lineMappings: lineMappings.map((mapping) => ({
      lineNumber:
        prepared.mainRenderedLines[mapping.lineNumber]?.lineNumber ??
        mapping.lineNumber + 1,
      slideIndex: mapping.slideIndex,
      lineType: mapping.lineType,
      sectionName: mapping.sectionName,
      isSpecialLine: mapping.isSpecialLine,
    })),
    errors,
    warnings,
    acknowledged,
    info,
  };
}

async function writeReport(report: CliReport, reportPath: string | undefined) {
  if (!reportPath) {
    return;
  }
  report.outputs.report = reportPath;
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}

/** Input checks only: no slides are laid out and no browser is started. */
export async function checkWorkflow(
  options: WorkflowOptions,
): Promise<CliReport> {
  const prepared = await prepareWorkflow(options);
  const report = buildReport(prepared, null, prepared.diagnostics);
  await writeReport(report, options.report);
  return report;
}

/** Lays the prepared lyrics out as slides. */
async function layOut(prepared: PreparedWorkflow) {
  const { runtime } = prepared;
  const mainLines = prepared.mainRenderedLines.map((line) => line.raw);
  const secondaryLines = prepared.secondaryRenderedLines.map(
    (line) => line.raw,
  );
  const { pres, plan } = await runtime.createPptInstance({
    settingValues: prepared.settings,
    primaryLyric: mainLines.join("\n"),
    secondaryLyric: secondaryLines.join("\n"),
  });
  return {
    prepared,
    mainLines,
    secondaryLines,
    pres,
    plan,
    previewConfig: runtime.buildPreviewConfigFromPres(pres),
    lineMappings: runtime.getLineMappingsFromPlan(plan),
  };
}

/** Measures the text of laid-out slides. */
async function measure(
  layout: Awaited<ReturnType<typeof layOut>>,
  detect: TextOverflowDetector,
  { wrapOnly = false }: { wrapOnly?: boolean } = {},
) {
  const { prepared, plan, previewConfig } = layout;
  const sections = buildSectionsReport(prepared, plan);
  const MEASUREMENT_SLIDE_WIDTH = 800;
  const presetIdBySlideIdx = previewConfig.slides.map(
    (_, slideIdx) =>
      sections.find((section) => section.slideIndices.includes(slideIdx + 1))
        ?.preset ?? null,
  );
  const contentWidthPxBySlideIdx = previewConfig.slides.map((_, slideIdx) => {
    const presetId = presetIdBySlideIdx[slideIdx];
    const bounds = presetId ? PRESET_CONTENT_BOUNDS[presetId] : undefined;
    return bounds
      ? (bounds.widthPercent / 100) * MEASUREMENT_SLIDE_WIDTH
      : null;
  });

  return detect({
    previewConfig,
    lineMappings: layout.lineMappings,
    mainLines: layout.mainLines,
    secondaryLines: layout.secondaryLines,
    contentWidthPxBySlideIdx,
    presetIdBySlideIdx,
    wrapOnly,
  });
}

/**
 * fontSuggestions: for each setting that sizes warned lyric lines, the
 * largest size at which they stop warning. Every candidate is written into a
 * copy of the lyrics file exactly as the entry's `fix` says, and that copy is
 * prepared, laid out and measured like the original.
 */
async function suggestFontSizes(
  prepared: PreparedWorkflow,
  plan: SlidePlan,
  warnings: Array<Record<string, any>>,
  detect: TextOverflowDetector,
  skipSongs: Set<number>,
): Promise<{
  suggestions: FontSuggestion[];
  /** By `code|file|main line|slide` of the warnings each entry clears. */
  fitByWarning: Map<string, FontSuggestion>;
}> {
  const targetsOf = (
    current: PreparedWorkflow,
    currentPlan: SlidePlan,
    currentWarnings: Array<Record<string, any>>,
    originalIndex?: (renderedIndex: number) => number | undefined,
  ) =>
    findFontTargets({
      plan: currentPlan,
      document: current.mainDocument,
      renderedLines: current.mainRenderedLines,
      warnings: currentWarnings,
      skipSongs,
      originalIndex,
    });
  const found = [...targetsOf(prepared, plan, warnings).values()];
  // A --secondary file has to mirror slide override lines, and the fix
  // only edits the main file: there the size goes on the song's line.
  const targets =
    prepared.secondaryFileText === undefined
      ? preferSlideLines(found, {
          plan,
          renderedLines: prepared.mainRenderedLines,
        })
      : found;
  if (targets.length === 0) {
    return { suggestions: [], fitByWarning: new Map() };
  }

  /** Warning keys use rendered line numbers of the original file. */
  const keysOf = (
    current: PreparedWorkflow,
    currentWarnings: Array<Record<string, any>>,
    originalIndex: (renderedIndex: number) => number | undefined = (index) =>
      index,
  ) =>
    currentWarnings
      .filter((warning) => FONT_FIT_CODES.has(warning.code))
      .map((warning) => {
        const song = songOfWarning(warning, current.mainRenderedLines);
        const index = originalIndex(Number(warning.lineNumber) - 1);
        const lineNumber =
          index === undefined ? `new:${warning.lineNumber}` : index + 1;
        return { key: warningKey({ ...warning, lineNumber }, song), song };
      });
  const originalWarnings = new Set(
    keysOf(prepared, warnings).map((warning) => warning.key),
  );
  const context: FontFixContext = {
    document: prepared.mainDocument,
    renderedLines: prepared.mainRenderedLines,
    presetBySong: prepared.presetBySong,
    songsWithOwnSettings: prepared.songsWithOwnSettings,
  };

  const renderedIndexByLine = new Map(
    prepared.mainRenderedLines.map((line, index) => [line.index, index]),
  );
  const fit = await searchFitSizes(targets, async (sizes) => {
    const candidate = editFontSizes(prepared.mainText, context, sizes);
    const edited = await prepareLyrics(
      prepared.runtime,
      prepared.options,
      candidate.text,
      prepared.secondaryFileText,
    );
    if (edited.diagnostics.some((diagnostic) => diagnostic.type === "error")) {
      return new Set(targets.map((target) => target.key));
    }
    // An inserted slide override line is a rendered line: map the
    // candidate's rendered lines back to the original's.
    const originalIndex = (renderedIndex: number) => {
      const line = edited.mainRenderedLines[renderedIndex];
      const fileIndex = line && candidate.originalIndex[line.index];
      return fileIndex === undefined
        ? undefined
        : renderedIndexByLine.get(fileIndex);
    };
    const layout = await layOut(edited);
    const measured = await measure(layout, detect, { wrapOnly: true });
    return stillWarningTargets({
      targets,
      originalWarnings,
      candidateTargetKeys: new Set(
        targetsOf(edited, layout.plan, measured.warnings, originalIndex).keys(),
      ),
      candidateWarnings: keysOf(edited, measured.warnings, originalIndex),
    });
  });

  const suggestions = toFontSuggestions(context, targets, fit);
  const fitByWarning = new Map<string, FontSuggestion>();
  targets.forEach((target, index) => {
    if (suggestions[index].fitSize === null) return;
    for (const item of target.warnings ?? []) {
      fitByWarning.set(
        `${item.code}|${target.file}|${item.mainLine}|${item.slide}`,
        suggestions[index],
      );
    }
  });
  return { suggestions, fitByWarning };
}

/**
 * Names the size in the fix of each TEXT_WRAP / TEXT_NEAR_BOUNDARY warning
 * that a fontSuggestions entry clears.
 */
function pointToFontSuggestions(
  report: CliReport,
  fitByWarning: Map<string, FontSuggestion>,
) {
  for (const diagnostic of [...report.warnings, ...report.acknowledged]) {
    const entry = fitByWarning.get(
      `${diagnostic.code}|${diagnostic.contentType}|${diagnostic.mainLineNumber}|${diagnostic.slideIndex}`,
    );
    if (entry && diagnostic.suggestion) {
      diagnostic.suggestion = diagnostic.suggestion.replace(
        "Lower the font size",
        `Lower the font size${entry.scope === "slide" ? " of this slide only" : ""} to ${entry.fitSize} (the fix of the fontSuggestions entry for song ${entry.song} gives the exact line)`,
      );
    }
  }
}

async function runAnalysis(prepared: PreparedWorkflow) {
  const { options } = prepared;
  const hasInputErrors = prepared.diagnostics.some(
    (diagnostic) => diagnostic.type === "error",
  );
  if (hasInputErrors) {
    // Laying out broken input only adds misleading warnings on top of the real problem.
    return {
      report: buildReport(prepared, null, prepared.diagnostics),
      pres: null,
    };
  }

  const layout = await layOut(prepared);
  if (options.previewSlides) {
    checkPreviewSlides(options.previewSlides, layout.plan.slides.length);
  }
  const measurer = options.textOverflowDetector
    ? null
    : await (await import("./text-overflow")).openTextMeasurer();
  try {
    const detect = options.textOverflowDetector ?? measurer!.detect;
    const { pres, plan, previewConfig, lineMappings } = layout;
    const overflowResult = await measure(layout, detect);

    const report = buildReport(
      prepared,
      {
        plan,
        lineMappings,
        overflowSlideIndices: overflowResult.overflowSlideIndices,
      },
      [
        ...prepared.diagnostics,
        ...overflowResult.warnings.map((warning) =>
          toReportDiagnostic(warning, prepared),
        ),
      ],
    );

    // The preset is the fix for these songs, not a smaller font.
    const englishSongs = new Set(
      report.warnings
        .filter((warning) => warning.code === "ENGLISH_SONG_CHINESE_PRESET")
        .map(
          (warning) =>
            prepared.mainDocument.lines[warning.lineNumber! - 1]?.songNumber ??
            0,
        ),
    );
    try {
      const { suggestions, fitByWarning } = await suggestFontSizes(
        prepared,
        plan,
        overflowResult.warnings,
        detect,
        englishSongs,
      );
      report.fontSuggestions = suggestions;
      pointToFontSuggestions(report, fitByWarning);
    } catch (error) {
      report.info.push({
        type: "info",
        code: "FONT_SUGGESTIONS_SKIPPED",
        message: `fontSuggestions could not be worked out: ${error instanceof Error ? error.message : String(error)}. The warnings are complete.`,
        suggestion:
          "Lower the font size one point at a time and rerun, or split the line.",
      });
    }

    if (options.previewGrid) {
      const { generatePreviewImage } =
        await import("../preview-image-generator");
      await mkdir(path.dirname(options.previewGrid), { recursive: true });
      report.outputs.previewGrid = await generatePreviewImage(
        previewConfig as Parameters<typeof generatePreviewImage>[0],
        options.previewGrid,
        { badges: previewBadges(report), slides: options.previewSlides },
      );
    }

    return { report, pres };
  } finally {
    await measurer?.close();
  }
}

/** Lays out the slides and checks them, without writing a PPTX. */
export async function analyzeWorkflow(
  options: WorkflowOptions,
): Promise<CliReport> {
  const { report } = await runAnalysis(await prepareWorkflow(options));
  await writeReport(report, options.report);
  return report;
}

/**
 * Analyzes first and writes the PPTX last, and only when the report is ok.
 * A blocked run writes no PPTX and leaves `outputs.pptx` unset; a file an
 * earlier run wrote to the same path is not touched.
 */
export async function generateWorkflow(
  options: WorkflowOptions,
): Promise<CliReport> {
  const prepared = await prepareWorkflow(options);
  // The preset's file name prefix and suffix (such as "(live)") are for
  // the web app's download; the CLI writes exactly the name it is given.
  const { cleanFileName } = prepared.runtime.parsePptFilename({
    filename: options.filename || prepared.settings.file.filename,
    prefix: undefined,
    suffix: undefined,
  });
  const baseName = options.variantName
    ? `${cleanFileName}-${options.variantName}`
    : cleanFileName;
  // Checked before the analysis: the file system would refuse it only at the
  // end. Input errors (such as a bad file.filename) block the run anyway.
  const hasInputErrors = prepared.diagnostics.some(
    (diagnostic) => diagnostic.type === "error",
  );
  if (!hasInputErrors && utf8Bytes(baseName) > MAX_FILENAME_BYTES) {
    throw new Error(
      `The PPTX file name ${JSON.stringify(baseName)} is ${utf8Bytes(baseName)} bytes long (UTF-8); at most ${MAX_FILENAME_BYTES} are allowed.`,
    );
  }
  const { report, pres } = await runAnalysis(prepared);

  if (report.ok && pres) {
    const pptxPath = path.join(options.output, `${baseName}.pptx`);
    await mkdir(options.output, { recursive: true });
    const content = await pres.write({ outputType: "nodebuffer" });
    await writeFile(pptxPath, content as Buffer);
    report.outputs.pptx = pptxPath;
  }

  await writeReport(report, options.report);
  return report;
}

/** What an agent or a person needs to decide the next step, without the per-line detail. */
export function summarizeReport(report: CliReport) {
  const brief = (diagnostic: Diagnostic) => ({
    code: diagnostic.code,
    file: diagnostic.contentType,
    line: diagnostic.lineNumber,
    slide: diagnostic.slideIndex,
    message: diagnostic.message,
    fix: diagnostic.suggestion,
  });
  const range = (slides: number[]) =>
    slides.length === 0 ? null : `${slides[0]}-${slides[slides.length - 1]}`;

  return {
    ok: report.ok,
    rendered: report.rendered,
    slideCount: report.summary.slideCount,
    songs: report.sections.map((section) => ({
      index: section.index,
      name: section.name,
      preset: section.preset,
      slides: range(section.slideIndices),
    })),
    errors: report.errors.map(brief),
    warnings: report.warnings.map(brief),
    acknowledged: report.acknowledged.map((diagnostic) => ({
      ...brief(diagnostic),
      fix: undefined,
      reason: diagnostic.acknowledged?.reason,
    })),
    fontSuggestions: report.fontSuggestions,
    notes: report.notes,
    outputs: report.outputs,
  };
}

export function listPresets() {
  return CLI_PRESETS.map(({ id, displayName, aliases, ignoresSecondary }) => ({
    id,
    displayName,
    aliases,
    ignoresSecondary,
  }));
}

export function getInlineOverrideSchema({ detailed = false } = {}) {
  return buildInlineOverrideSchema({ detailed });
}
