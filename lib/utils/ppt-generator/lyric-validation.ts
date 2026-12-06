/**
 * Lyric checks used by the web editor. All syntax knowledge lives in
 * `lib/lyrics`; this module only adapts it for the editor.
 */
import {
  LyricDiagnostic,
  LyricsDocument,
  parseLyrics,
  validateLyricsDocument,
} from "@/lib/lyrics";

export type LyricWarning = Omit<LyricDiagnostic, "code"> & { code?: string };

export const validateLyrics = (lyrics: string): LyricWarning[] => {
  return validateLyricsDocument(parseLyrics(lyrics));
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
