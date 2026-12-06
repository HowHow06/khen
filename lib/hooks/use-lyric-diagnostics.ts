import {
  LyricWarning,
  selectEditorDiagnostics,
  validateEditorLyrics,
} from "@/lib/utils/ppt-generator/lyric-validation";
import { useMemo } from "react";
import useDebouncedValue from "./use-debounced-value";

/**
 * How long the inputs must stay unchanged before the lyrics are checked
 * again. Long enough that a marker typed in one go ("---" on the way to
 * "---- Song") is not reported, and longer than the 300 ms after which
 * auto-generated pinyin replaces the secondary text, so new main text is
 * never compared with the pinyin of the old main text.
 */
export const LYRIC_DIAGNOSTICS_DELAY_MS = 500;

/**
 * Lyric diagnostics for the main and the secondary editor. The main text,
 * the secondary text and `checkSecondary` are taken together, once none of
 * them has changed for `delay` ms; until then the previous result stays as
 * it is. Each list keeps its identity while it comes from the same inputs,
 * and is NO_LYRIC_WARNINGS when empty.
 *
 * `isMainCurrent` / `isSecondaryCurrent` say whether the line numbers in that
 * editor's list refer to its current text. While false they may point at the
 * wrong lines.
 */
export function useLyricDiagnostics({
  mainText,
  secondaryText,
  checkSecondary,
  delay = LYRIC_DIAGNOSTICS_DELAY_MS,
}: {
  mainText: string;
  secondaryText: string;
  checkSecondary: boolean;
  delay?: number;
}): {
  main: LyricWarning[];
  secondary: LyricWarning[];
  isMainCurrent: boolean;
  isSecondaryCurrent: boolean;
} {
  // One object per distinct input, so a re-render with the same inputs does
  // not restart the delay.
  const inputs = useMemo(
    () => ({ mainText, secondaryText, checkSecondary }),
    [mainText, secondaryText, checkSecondary],
  );
  const checked = useDebouncedValue(inputs, delay);

  const lists = useMemo(() => {
    const warnings = validateEditorLyrics(checked);
    return {
      main: selectEditorDiagnostics(warnings, "main"),
      secondary: selectEditorDiagnostics(warnings, "secondary"),
    };
  }, [checked]);

  return {
    ...lists,
    isMainCurrent: checked.mainText === mainText,
    isSecondaryCurrent: checked.secondaryText === secondaryText,
  };
}
