/**
 * A problem found in lyric input. The same shape is used by the web editor
 * and the CLI report, and is written so that a person or an agent can fix the
 * input without reading the generator's source.
 */
export type LyricDiagnostic = {
  /** `error` blocks generation. `warning` blocks only with --fail-on-warning. `info` never blocks. */
  type: "error" | "warning" | "info";
  /** Stable identifier, e.g. `SECONDARY_MISALIGNED`. */
  code: string;
  /** What is wrong, including the line number when there is one. */
  message: string;
  /** What to change to make the problem go away. */
  suggestion?: string;
  /** 1-based line number in the file named by `contentType`. */
  lineNumber?: number;
  contentType?: "main" | "secondary";
  /** The offending text, as found. */
  text?: string;
  /** Set when a `@khen-allow` line in the same song accepts this warning. */
  acknowledged?: { reason: string; lineNumber: number };
  /** 1-based slide number, for problems found on a rendered slide. */
  slideIndex?: number;
  /** Secondary alignment only: the main line the secondary line was compared with. */
  mainLineNumber?: number;
  mainText?: string;
};

export function isBlocking(
  diagnostic: LyricDiagnostic,
  { failOnWarning = false } = {},
): boolean {
  if (diagnostic.acknowledged) {
    return false;
  }
  return (
    diagnostic.type === "error" ||
    (failOnWarning && diagnostic.type === "warning")
  );
}
