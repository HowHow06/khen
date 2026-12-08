/**
 * Validation of lyric text. Everything here reads the parsed document; no
 * rule matches line prefixes on its own.
 */
import { LyricDiagnostic } from "./diagnostics";
import {
  ALLOW_DIRECTIVE_KEY,
  getRenderedLines,
  getSongOfLine,
  isKhenDirectiveKey,
  isWorkflowNoteKey,
  LyricsDocument,
  parseAcknowledgement,
  ParsedLine,
} from "./parse";
import { LyricSyntaxIssue } from "./syntax";

type ContentType = "main" | "secondary";

export type ValidateOptions = {
  contentType?: ContentType;
  /**
   * Also apply the service-file conventions (one cover per song, lyrics only
   * inside sections, no blank lines, file ends with `***`). The generator
   * does not need these, so the web editor leaves them off.
   */
  serviceConventions?: boolean;
};

const SYNTAX_ISSUE_TEXT: Record<
  LyricSyntaxIssue,
  { message: string; suggestion: string }
> = {
  MARKER_MALFORMED: {
    message: "looks like a marker but is rendered as lyric text",
    suggestion:
      'Write "---- Song name", "--- Section name" or "# Title" with a space and a name after the marker.',
  },
  MARKER_INDENTED: {
    message:
      "is a marker with leading whitespace, so it is rendered as lyric text",
    suggestion: "Remove the whitespace before the marker.",
  },
  MARKER_TRAILING_TEXT: {
    message: "has text after ** or ***, and that text is dropped",
    suggestion:
      'Put "**" or "***" alone on its line. If this is a lyric, it must not start with "**".',
  },
  METADATA_MALFORMED: {
    message: 'starts with "@" but is not "@key: value", so it is not rendered',
    suggestion:
      'Use "@key: value" for metadata. A lyric line must not start with "@".',
  },
  JSON_UNCLOSED: {
    message:
      'starts with "{" but does not end with "}", so it is rendered as lyric text',
    suggestion: "Keep the whole JSON object on one line.",
  },
};

const PUNCTUATION_REGEX = /[，。！？；：、,.!?;:()（）“”"《》〈〉【】\[\]]/;

export function validateLyricsDocument(
  document: LyricsDocument,
  { contentType = "main", serviceConventions = false }: ValidateOptions = {},
): LyricDiagnostic[] {
  const diagnostics: LyricDiagnostic[] = [];
  const report = (
    line: ParsedLine,
    type: LyricDiagnostic["type"],
    code: string,
    message: string,
    suggestion: string,
  ) =>
    diagnostics.push({
      type,
      code,
      message: `Line ${line.lineNumber} ${message}.`,
      suggestion,
      lineNumber: line.lineNumber,
      contentType,
      text: line.raw,
    });

  for (const line of document.lines) {
    if (line.issue) {
      const { message, suggestion } = SYNTAX_ISSUE_TEXT[line.issue];
      report(line, "error", line.issue, message, suggestion);
    }
    validateJsonLine(line, report);
    validateDirective(line, report);
  }
  validateSlideOverridesUsed(document.lines, report);

  if (serviceConventions) {
    validateServiceConventions(document, report);
  }

  return diagnostics;
}

type Report = (
  line: ParsedLine,
  type: LyricDiagnostic["type"],
  code: string,
  message: string,
  suggestion: string,
) => void;

function validateJsonLine(line: ParsedLine, report: Report): void {
  if (line.kind !== "json") {
    return;
  }

  if (line.jsonRole === "stray") {
    report(
      line,
      "error",
      "JSON_MISPLACED",
      "is JSON in a position where it has no effect and is rendered as lyric text",
      'Settings JSON goes on the first line of the file or directly below a "---- " line. To change one slide, add "$scope":"slide".',
    );
    return;
  }

  if (!line.json) {
    report(
      line,
      "error",
      "JSON_INVALID",
      "is not a valid JSON object, so its settings are ignored",
      "Fix the JSON syntax. Keys and string values need double quotes.",
    );
    return;
  }

  if (line.isDuplicateOverride) {
    report(
      line,
      "error",
      "JSON_DUPLICATE",
      "is a second settings line in the same position, and only one is applied",
      "Merge the two JSON objects into one line.",
    );
  }

  if (line.jsonRole !== "slide" && line.isSlideScope) {
    report(
      line,
      "error",
      "SLIDE_OVERRIDE_MISPLACED",
      'has "$scope":"slide" but sits where deck or song settings go, so it is applied to the whole song',
      "Move the slide override to just above the lyric line whose slide it should change.",
    );
  }
}

/**
 * A slide override styles the slide of the next title or lyric line in its
 * song. One with no such line before the next song line, or the end of the
 * file, is dropped. So is one followed by another slide override before the
 * slide starts: the planner keeps only the last (`waitWithSlideOverride`).
 */
function validateSlideOverridesUsed(lines: ParsedLine[], report: Report): void {
  let waiting: ParsedLine[] = [];
  // The overrides in a row the planner is waiting with, the last one kept: a
  // blank line, drawn as an empty lyric line, starts their slide too.
  let pending: ParsedLine[] | null = null;
  // Runs of two or more overrides whose dropped ones are not reported yet:
  // the wording depends on whether the last of the run styles a slide.
  let runs: ParsedLine[][] = [];

  const reportRuns = (lastIsUsed: boolean) => {
    for (const run of runs) {
      const last = run[run.length - 1];
      const numbers = run.map((line) => line.lineNumber);
      const listed =
        numbers.length === 2
          ? `the two slide overrides (lines ${numbers[0]} and ${numbers[1]})`
          : `the slide overrides (lines ${numbers.slice(0, -1).join(", ")} and ${last.lineNumber})`;
      run.slice(0, -1).forEach((line, index) => {
        const next = run[index + 1].lineNumber;
        const followed = `is a slide override followed by another slide override (line ${next}) before any lyric or title line, so it`;
        report(
          line,
          "warning",
          "SLIDE_OVERRIDE_UNUSED",
          lastIsUsed
            ? `${followed} is dropped: only line ${last.lineNumber} styles the slide`
            : `${followed} styles nothing; line ${last.lineNumber}, the last of these overrides, has no lyric or title line after it in its song and is reported too`,
          lastIsUsed
            ? `Merge ${listed} into one JSON line above the slide's first lyric line, or delete the ${run.length === 2 ? "one" : "ones"} you do not want.`
            : `Merge ${listed} into one JSON line just above the first lyric line of the slide it should style, or delete them.`,
        );
      });
    }
    runs = [];
  };
  const reportWaiting = () => {
    reportRuns(false);
    for (const line of waiting) {
      report(
        line,
        "warning",
        "SLIDE_OVERRIDE_UNUSED",
        "is a slide override with no lyric or title line after it in its song, so it styles nothing",
        "Move it to just above the first lyric line of the slide it should style, or delete it.",
      );
    }
    waiting = [];
    pending = null;
  };
  for (const line of lines) {
    if (line.kind === "song") {
      reportWaiting();
    } else if (line.kind === "json" && line.jsonRole === "slide") {
      // Like the planner (parseSlideOverride), only valid JSON replaces the
      // waiting override; broken JSON is JSON_INVALID.
      if (!line.json) {
        waiting.push(line);
        continue;
      }
      if (pending) {
        const dropped = pending[pending.length - 1];
        waiting = waiting.filter((waitingLine) => waitingLine !== dropped);
        if (pending.length === 1) runs.push(pending);
        pending.push(line);
      } else {
        pending = [line];
      }
      waiting.push(line);
    } else if (
      line.kind === "lyric" ||
      line.kind === "cover" ||
      (line.kind === "json" && line.jsonRole === "stray")
    ) {
      reportRuns(true);
      waiting = [];
      pending = null;
    } else if (line.kind === "blank") {
      pending = null;
    }
  }
  reportWaiting();
}

function validateDirective(line: ParsedLine, report: Report): void {
  const key = line.metadata?.key;
  if (!key || !isKhenDirectiveKey(key)) {
    return;
  }

  if (key === ALLOW_DIRECTIVE_KEY) {
    if (!parseAcknowledgement(line.metadata!.value)) {
      report(
        line,
        "error",
        "ALLOW_MALFORMED",
        "is an @khen-allow line without warning codes or without a reason",
        'Write "@khen-allow: TEXT_WRAP -- why this is accepted". The reason is required.',
      );
    } else if (line.songNumber === 0) {
      report(
        line,
        "error",
        "ALLOW_OUTSIDE_SONG",
        "is an @khen-allow line before the first song, where it accepts nothing",
        'Move it below the "---- " line of the song it applies to.',
      );
    }
    return;
  }

  if (isWorkflowNoteKey(key)) {
    if (line.songNumber === 0) {
      report(
        line,
        "error",
        "NOTE_OUTSIDE_SONG",
        "is a khen note before the first song, where it belongs to no song and is not reported",
        'Move it below the "---- " line of the song it is about.',
      );
    }
    return;
  }

  {
    report(
      line,
      "warning",
      "DIRECTIVE_UNKNOWN",
      `uses @${key}, which is not a known khen directive`,
      "Known directives are @khen-allow and @khen-note (also @khen-onsite-note, @khen-live-note).",
    );
  }
}

/**
 * Conventions for service files, as curated in the lyrics shelf:
 *
 *   ---- Song name          optional settings JSON on the next line
 *   # Title ## Subtitle
 *   @metadata: ...
 *   --- Verse 1
 *   lyric lines, with ** to end a slide early
 *   ***                     ends the song
 */
function validateServiceConventions(
  document: LyricsDocument,
  report: Report,
): void {
  let hasCover = false;
  let hasSection = false;
  let inSection = false;
  const { lines } = document;
  // A final newline leaves one empty last line, which is not a blank line in the song.
  const lastIndex =
    lines.length > 0 && lines[lines.length - 1].kind === "blank"
      ? lines.length - 2
      : lines.length - 1;

  const reportEmptyName = (line: ParsedLine) => {
    if (line.text.trim() === "") {
      report(
        line,
        "error",
        "NAME_MISSING",
        "is a marker without a name",
        'Add the name after the marker, for example "---- Song name", "# Title" or "--- Verse 1".',
      );
    }
  };

  for (const line of lines.slice(0, lastIndex + 1)) {
    switch (line.kind) {
      case "blank":
        report(
          line,
          "error",
          "BLANK_LINE",
          "is blank, which leaves an empty line slot on a slide",
          'Remove the blank line. Use "**" to end a slide early or "***" for an empty slide.',
        );
        break;
      case "song":
        reportEmptyName(line);
        hasCover = false;
        hasSection = false;
        inSection = false;
        break;
      case "cover":
        reportEmptyName(line);
        if (hasCover) {
          report(
            line,
            "error",
            "TITLE_DUPLICATE",
            'is a second "# Title" line in the same song, which adds a second cover slide',
            'Keep one "# Title" line per song, directly below the "---- " line.',
          );
        }
        hasCover = true;
        inSection = false;
        break;
      case "metadata":
        if (!hasCover) {
          report(
            line,
            "error",
            "METADATA_BEFORE_TITLE",
            'is metadata above the song\'s "# Title" line',
            'Move it below the "# Title" line.',
          );
        } else if (hasSection) {
          report(
            line,
            "error",
            "METADATA_AFTER_SECTION",
            "is metadata inside the lyrics",
            'Move it up, between the "# Title" line and the first "--- " line.',
          );
        }
        break;
      case "section":
        reportEmptyName(line);
        if (!hasCover) {
          report(
            line,
            "error",
            "SECTION_BEFORE_TITLE",
            'starts a section before the song has a "# Title" line',
            'Add a "# Title" line below the "---- " line.',
          );
        }
        inSection = true;
        hasSection = true;
        break;
      case "slideBreak":
        if (!inSection) {
          report(
            line,
            "error",
            "SLIDE_BREAK_OUTSIDE_SECTION",
            'is "**" outside a section, where there is no slide to end',
            'Remove it, or move it between lyric lines below a "--- " line.',
          );
        }
        break;
      case "emptySlide":
        if (!hasCover) {
          report(
            line,
            "error",
            "SONG_END_BEFORE_TITLE",
            'is "***" before any "# Title" line',
            'Remove it, or add the song\'s "---- " and "# Title" lines above.',
          );
        } else if (!hasSection) {
          report(
            line,
            "warning",
            "SONG_WITHOUT_SECTION",
            'ends a song that has no "--- " section',
            'Add at least one section such as "--- Verse".',
          );
        }
        hasCover = false;
        hasSection = false;
        inSection = false;
        break;
      case "json":
        if (line.jsonRole === "slide" && !inSection) {
          report(
            line,
            "error",
            "SLIDE_OVERRIDE_OUTSIDE_SECTION",
            "is a slide override outside a section",
            "Move it to just above the lyric line whose slide it should change.",
          );
        }
        break;
      case "lyric":
        if (!hasCover) {
          report(
            line,
            "error",
            "CONTENT_BEFORE_TITLE",
            'is lyric text before the song\'s "# Title" line',
            'Start each song with "---- Song name" then "# Title".',
          );
        } else if (!inSection) {
          report(
            line,
            "error",
            "LYRIC_OUTSIDE_SECTION",
            "is lyric text outside a section",
            'Add a "--- " line such as "--- Verse" above it.',
          );
        } else if (PUNCTUATION_REGEX.test(line.text)) {
          report(
            line,
            "info",
            "LYRIC_PUNCTUATION",
            "contains punctuation",
            "Lyrics are usually shown without punctuation. Keep it only if it is intended.",
          );
        }
        break;
    }
  }

  const lastLine = lines[lastIndex];
  if (lastLine && lastLine.kind !== "emptySlide") {
    report(
      lastLine,
      "error",
      "MISSING_FINAL_SONG_END",
      'is the last line, and it is not "***"',
      'End the file with "***" so the last song is followed by an empty slide.',
    );
  }
}

/** The role a line plays when main and secondary lyrics are paired up. */
function getPairingSlot(line: ParsedLine): string {
  switch (line.kind) {
    case "lyric":
    case "blank":
      return "lyric";
    case "json":
      return line.jsonRole === "slide" ? "slideOverride" : "lyric";
    default:
      return line.kind;
  }
}

const SLOT_DESCRIPTION: Record<string, string> = {
  lyric: "a lyric line",
  song: 'a "---- " song line',
  section: 'a "--- " section line',
  cover: 'a "# " title line',
  emptySlide: '"***"',
  slideBreak: '"**"',
  metadata: "an @metadata line",
  slideOverride: "a slide override",
};

function splitIntoSongs(lines: ParsedLine[]): ParsedLine[][] {
  const songs: ParsedLine[][] = [[]];
  for (const line of lines) {
    if (line.kind === "song") {
      songs.push([]);
    }
    songs[songs.length - 1].push(line);
  }
  return songs;
}

/**
 * Secondary lyrics are paired with main lyrics line by line. The secondary
 * file therefore has to mirror the main file: the same markers on the same
 * lines, with only the lyric text differing. Lines removed before rendering
 * (deck and song JSON, `@khen-*` directives) are skipped on both sides and
 * may be present or absent.
 *
 * Reports the first difference in each song, so one run shows every song that
 * needs fixing.
 */
export function validateSecondaryAlignment(
  main: LyricsDocument,
  secondary: LyricsDocument,
): LyricDiagnostic[] {
  const diagnostics: LyricDiagnostic[] = [];
  const mainSongs = splitIntoSongs(getRenderedLines(main));
  const secondarySongs = splitIntoSongs(getRenderedLines(secondary));

  if (mainSongs.length !== secondarySongs.length) {
    diagnostics.push({
      type: "error",
      code: "SECONDARY_SONG_COUNT",
      message: `Main lyrics have ${mainSongs.length - 1} songs but secondary lyrics have ${secondarySongs.length - 1}.`,
      suggestion:
        'The secondary file needs one "---- " line for every "---- " line in the main file, in the same order.',
      contentType: "secondary",
    });
  }

  const songCount = Math.min(mainSongs.length, secondarySongs.length);
  for (let songIndex = 0; songIndex < songCount; songIndex++) {
    const mainLines = withoutTrailingBlank(mainSongs[songIndex]);
    const secondaryLines = withoutTrailingBlank(secondarySongs[songIndex]);
    const songLabel =
      songIndex === 0
        ? "before the first song"
        : `in song ${songIndex} (${mainLines[0].text.trim()})`;
    const lineCount = Math.max(mainLines.length, secondaryLines.length);

    for (let i = 0; i < lineCount; i++) {
      const mainLine = mainLines[i];
      const secondaryLine = secondaryLines[i];
      const mainSlot = mainLine ? getPairingSlot(mainLine) : undefined;
      const secondarySlot = secondaryLine
        ? getPairingSlot(secondaryLine)
        : undefined;
      if (mainSlot === secondarySlot) {
        continue;
      }

      const describe = (line: ParsedLine | undefined, slot?: string) =>
        line && slot
          ? `line ${line.lineNumber} is ${SLOT_DESCRIPTION[slot]}: ${JSON.stringify(line.raw.trim())}`
          : "has no more lines in this song";
      diagnostics.push({
        type: "error",
        code: "SECONDARY_MISALIGNED",
        message: `Secondary lyrics stop mirroring the main lyrics ${songLabel}: main ${describe(mainLine, mainSlot)}, but secondary ${describe(secondaryLine, secondarySlot)}.`,
        suggestion:
          "Make the secondary file mirror the main file from this line on: the same markers on the same lines, one secondary lyric line for each main lyric line. Every later line in this song is shifted until this is fixed.",
        lineNumber: (secondaryLine ?? secondaryLines[secondaryLines.length - 1])
          ?.lineNumber,
        contentType: "secondary",
        text: secondaryLine?.raw,
        mainLineNumber: mainLine?.lineNumber,
        mainText: mainLine?.raw,
      });
      break;
    }
  }

  return diagnostics;
}

function withoutTrailingBlank(lines: ParsedLine[]): ParsedLine[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1].kind === "blank") {
    end--;
  }
  return lines.slice(0, end);
}

/**
 * Marks warnings that a `@khen-allow` line in the same song accepts, and
 * reports `@khen-allow` codes that accepted nothing. Errors cannot be accepted.
 */
export function applyAcknowledgements(
  document: LyricsDocument,
  diagnostics: LyricDiagnostic[],
): LyricDiagnostic[] {
  const usedCodes = new Set<string>();
  const key = (songNumber: number, lineNumber: number, code: string) =>
    `${songNumber}:${lineNumber}:${code}`;

  const result = diagnostics.map((diagnostic) => {
    // A warning about secondary text is accepted through the main line it is paired with.
    const mainLineNumber =
      diagnostic.mainLineNumber ??
      (diagnostic.contentType === "secondary"
        ? undefined
        : diagnostic.lineNumber);
    if (diagnostic.type !== "warning" || mainLineNumber === undefined) {
      return diagnostic;
    }
    const song = getSongOfLine(document, mainLineNumber);
    const acknowledgement = song?.acknowledgements.find((item) =>
      item.codes.includes(diagnostic.code),
    );
    if (!song || !acknowledgement) {
      return diagnostic;
    }
    usedCodes.add(
      key(song.number, acknowledgement.lineNumber, diagnostic.code),
    );
    return {
      ...diagnostic,
      acknowledged: {
        reason: acknowledgement.reason,
        lineNumber: acknowledgement.lineNumber,
      },
    };
  });

  for (const song of document.songs) {
    for (const acknowledgement of song.acknowledgements) {
      for (const code of acknowledgement.codes) {
        if (usedCodes.has(key(song.number, acknowledgement.lineNumber, code))) {
          continue;
        }
        result.push({
          // Not a warning: whether text wraps depends on the fonts installed
          // on the machine, so an unused acceptance must never block a run.
          type: "info",
          code: "ALLOW_UNUSED",
          message: `Line ${acknowledgement.lineNumber} accepts ${code} for song ${song.number} (${song.name}), but that song has no ${code} warning.`,
          suggestion:
            "Remove the @khen-allow line, or correct the code. Only warnings can be accepted, not errors.",
          lineNumber: acknowledgement.lineNumber,
          contentType: "main",
        });
      }
    }
  }

  return result;
}
