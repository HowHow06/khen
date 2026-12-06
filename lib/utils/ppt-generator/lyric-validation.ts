/**
 * Lyric checks used by the web editor. All syntax knowledge lives in
 * `lib/lyrics`; this module only adapts it for the editor.
 */
import {
  applyAcknowledgements,
  LyricDiagnostic,
  LyricsDocument,
  parseLyrics,
  validateLyricsDocument,
  validateSecondaryAlignment,
} from "@/lib/lyrics";

export type LyricWarning = Omit<LyricDiagnostic, "code"> & { code?: string };

type EditorContentType = NonNullable<LyricDiagnostic["contentType"]>;

/**
 * The one "nothing to show" value. Returning a fresh `[]` each time would be a
 * new value for React on every render (see NO_OVERFLOW_WARNINGS).
 */
export const NO_LYRIC_WARNINGS: LyricWarning[] = [];

/**
 * Checks the editor text. The CLI's service-file conventions (`--strict`) are
 * left off: the web editor accepts any text the generator accepts. The
 * secondary lyrics are compared with the main lyrics only when
 * `checkSecondary` is set (the caller turns it off for auto-generated pinyin
 * and when the secondary text is not used) and the secondary text is not empty.
 * `@khen-allow` lines mark the warnings they accept, as in the CLI report.
 */
export const validateEditorLyrics = ({
  mainText,
  secondaryText = "",
  checkSecondary = false,
}: {
  mainText: string;
  secondaryText?: string;
  checkSecondary?: boolean;
}): LyricWarning[] => {
  const mainDocument = parseLyrics(mainText);
  const diagnostics = validateLyricsDocument(mainDocument);
  if (checkSecondary && secondaryText.trim() !== "") {
    diagnostics.push(
      ...validateSecondaryAlignment(mainDocument, parseLyrics(secondaryText)),
    );
  }
  return applyAcknowledgements(mainDocument, diagnostics);
};

const SEVERITY_ORDER: Record<LyricWarning["type"], number> = {
  error: 0,
  warning: 1,
  info: 2,
};

/**
 * What the editor of `contentType` lists: errors and warnings that no
 * `@khen-allow` accepts, ordered by line (problems with no line first), errors
 * before warnings on the same line. Info is left out.
 */
export const selectEditorDiagnostics = (
  warnings: LyricWarning[],
  contentType: EditorContentType,
): LyricWarning[] => {
  const selected = warnings
    .filter(
      (warning) =>
        warning.type !== "info" &&
        !warning.acknowledged &&
        (warning.contentType ?? "main") === contentType,
    )
    .sort(
      (a, b) =>
        (a.lineNumber ?? 0) - (b.lineNumber ?? 0) ||
        SEVERITY_ORDER[a.type] - SEVERITY_ORDER[b.type],
    );
  return selected.length === 0 ? NO_LYRIC_WARNINGS : selected;
};

/**
 * Splits a message such as "Line 5 is not valid..." into a line label and the
 * rest, so a list can show the line once.
 */
export const describeLyricWarning = (
  warning: LyricWarning,
): { lineLabel: string | undefined; text: string } => {
  if (warning.lineNumber === undefined) {
    return { lineLabel: undefined, text: warning.message };
  }
  const lineLabel = `Line ${warning.lineNumber}`;
  const prefix = `${lineLabel} `;
  return {
    lineLabel,
    text: warning.message.startsWith(prefix)
      ? warning.message.slice(prefix.length)
      : warning.message,
  };
};

/**
 * A rough slide count for display while typing. It assumes the same number of
 * lines on every slide, so it is an estimate, not the generator's answer.
 */
const estimateSlideCountOfDocument = (
  document: LyricsDocument,
  linesPerSlide: number,
): number => {
  let slideCount = 0;
  let linesInCurrentSlide = 0;
  const endCurrentSlide = () => {
    if (linesInCurrentSlide > 0) {
      slideCount++;
      linesInCurrentSlide = 0;
    }
  };

  for (const line of document.lines) {
    switch (line.kind) {
      case "cover":
      case "emptySlide":
        endCurrentSlide();
        slideCount++;
        break;
      case "song":
      case "section":
      case "slideBreak":
        endCurrentSlide();
        break;
      case "lyric":
        linesInCurrentSlide++;
        if (linesInCurrentSlide >= linesPerSlide) {
          endCurrentSlide();
        }
        break;
      default:
        break;
    }
  }
  endCurrentSlide();

  return slideCount;
};

export const estimateSlideCount = (
  mainLyrics: string,
  linesPerSlide: number = 2,
): number => estimateSlideCountOfDocument(parseLyrics(mainLyrics), linesPerSlide);

export const getLyricsSummary = (
  mainLyrics: string,
): {
  lineCount: number;
  songCount: number;
  subsectionCount: number;
  hasCover: boolean;
  estimatedSlides: number;
} => {
  const document = parseLyrics(mainLyrics);
  const countKind = (kind: string) =>
    document.lines.filter((line) => line.kind === kind).length;

  return {
    lineCount: countKind("lyric"),
    songCount: document.songs.length,
    subsectionCount: countKind("section"),
    hasCover: countKind("cover") > 0,
    estimatedSlides: estimateSlideCountOfDocument(document, 2),
  };
};
