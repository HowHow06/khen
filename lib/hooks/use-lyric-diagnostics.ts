import {
  LyricWarning,
  selectEditorDiagnostics,
  validateEditorLyrics,
} from "@/lib/utils/ppt-generator/lyric-validation";
import { useMemo } from "react";
import useDebouncedValue from "./use-debounced-value";

/**
 * How long typing must pause before the lyrics are checked again. Long enough
 * that a marker typed in one go ("---" on the way to "---- Song") is not
 * reported, short enough that a real mistake shows up while the user looks
 * at it.
 */
export const LYRIC_DIAGNOSTICS_DELAY_MS = 500;

/**
 * Lyric diagnostics for the main and the secondary editor. The texts are
 * checked only after typing pauses for `delay` ms; until then the previous
 * result stays as it is. Each list keeps its identity while its content
 * comes from the same texts, and is NO_LYRIC_WARNINGS when empty.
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
}): { main: LyricWarning[]; secondary: LyricWarning[] } {
  const checkedMainText = useDebouncedValue(mainText, delay);
  const checkedSecondaryText = useDebouncedValue(secondaryText, delay);

  return useMemo(() => {
    const warnings = validateEditorLyrics({
      mainText: checkedMainText,
      secondaryText: checkedSecondaryText,
      checkSecondary,
    });
    return {
      main: selectEditorDiagnostics(warnings, "main"),
      secondary: selectEditorDiagnostics(warnings, "secondary"),
    };
  }, [checkedMainText, checkedSecondaryText, checkSecondary]);
}
