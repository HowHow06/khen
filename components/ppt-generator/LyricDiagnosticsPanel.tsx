"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils/general";
import {
  LyricWarning,
  describeLyricWarning,
} from "@/lib/utils/ppt-generator/lyric-validation";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

type Props = {
  /** Already selected for this editor (see selectEditorDiagnostics). */
  diagnostics: LyricWarning[];
  /** Called with the 1-based line number when a problem is clicked. */
  onSelectLine?: (lineNumber: number) => void;
};

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * A quiet, collapsible list of lyric errors and warnings under an editor. It
 * only informs: generation is never blocked by it.
 */
const LyricDiagnosticsPanel = ({ diagnostics, onSelectLine }: Props) => {
  const [isExpanded, setIsExpanded] = useState(true);

  if (diagnostics.length === 0) {
    return null;
  }

  const errorCount = diagnostics.filter((d) => d.type === "error").length;
  const warningCount = diagnostics.length - errorCount;
  const summary = [
    errorCount > 0 ? plural(errorCount, "error") : undefined,
    warningCount > 0 ? plural(warningCount, "warning") : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  const Chevron = isExpanded ? ChevronDown : ChevronRight;

  return (
    <div
      className={cn(
        "rounded-lg border p-2 text-xs",
        errorCount > 0
          ? "border-destructive/30 bg-destructive/5"
          : "border-amber-500/30 bg-amber-500/5",
      )}
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded(!isExpanded)}
        className="flex w-full items-center gap-1.5 rounded px-1 text-left font-medium text-muted-foreground hover:text-foreground"
      >
        <Chevron className="h-3.5 w-3.5 shrink-0" />
        <span>Lyric check: {summary}</span>
      </button>

      {isExpanded && (
        <ul className="mt-1.5 max-h-48 space-y-0.5 overflow-y-auto">
          {diagnostics.map((diagnostic, index) => {
            const { lineLabel, text } = describeLyricWarning(diagnostic);
            const { lineNumber } = diagnostic;
            const isError = diagnostic.type === "error";
            const content = (
              <>
                <span className="flex flex-wrap items-baseline gap-1.5">
                  <Badge
                    variant={isError ? "destructive" : "warning"}
                    className="px-1.5 py-0 text-[10px] font-medium shadow-none"
                  >
                    {isError ? "Error" : "Warning"}
                  </Badge>
                  {lineLabel && (
                    <span className="font-mono font-medium">{lineLabel}</span>
                  )}
                  <span>{text}</span>
                </span>
                {diagnostic.suggestion && (
                  <span className="mt-0.5 block text-muted-foreground">
                    {diagnostic.suggestion}
                  </span>
                )}
              </>
            );

            return (
              <li key={`${diagnostic.code}-${lineNumber}-${index}`}>
                {lineNumber !== undefined && onSelectLine ? (
                  <button
                    type="button"
                    onClick={() => onSelectLine(lineNumber)}
                    title={`Go to line ${lineNumber}`}
                    className="block w-full rounded px-1 py-1 text-left hover:bg-muted/60"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="px-1 py-1">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default LyricDiagnosticsPanel;
