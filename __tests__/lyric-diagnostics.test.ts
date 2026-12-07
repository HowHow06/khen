import { useLyricDiagnostics } from "@/lib/hooks/use-lyric-diagnostics";
import { getLineStartOffset } from "@/lib/utils/general";
import {
  LyricWarning,
  NO_LYRIC_WARNINGS,
  describeLyricWarning,
  selectEditorDiagnostics,
  validateEditorLyrics,
} from "@/lib/utils/ppt-generator/lyric-validation";
import { act, renderHook } from "@testing-library/react";

const lines = (...items: string[]) => items.join("\n");

const VALID_SONG = lines(
  "---- Song A",
  "# Title A",
  "--- Verse",
  "line one",
  "line two",
  "***",
);

const codes = (warnings: LyricWarning[]) => warnings.map((w) => w.code);

describe("validateEditorLyrics", () => {
  it("reports invalid slide override JSON and an @khen-allow without a reason, with line numbers", () => {
    const text = lines(
      "---- Song A",
      "# Title A",
      "@khen-allow: TEXT_WRAP",
      "--- Verse",
      '{"$scope":"slide", fontSize: 40}',
      "line one",
      "***",
    );

    const warnings = validateEditorLyrics({ mainText: text });

    expect(
      warnings.map(({ code, type, lineNumber }) => ({
        code,
        type,
        lineNumber,
      })),
    ).toEqual(
      expect.arrayContaining([
        { code: "ALLOW_MALFORMED", type: "error", lineNumber: 3 },
        { code: "JSON_INVALID", type: "error", lineNumber: 5 },
      ]),
    );
  });

  it("does not apply the service-file conventions", () => {
    // Blank lines and a missing final "***" are only errors with --strict.
    const text = lines("---- Song A", "# Title A", "", "--- Verse", "line one");

    expect(validateEditorLyrics({ mainText: text })).toEqual([]);
  });

  it("marks warnings that an @khen-allow line in the same song accepts", () => {
    const text = lines(
      "---- Song A",
      "@khen-allow: DIRECTIVE_UNKNOWN -- kept for the stage team",
      "@khen-stage: dim lights",
      "# Title A",
    );

    const [warning] = validateEditorLyrics({ mainText: text }).filter(
      (w) => w.code === "DIRECTIVE_UNKNOWN",
    );

    expect(warning.acknowledged).toEqual({
      reason: "kept for the stage team",
      lineNumber: 2,
    });
  });

  it("checks that the secondary lyrics mirror the main lyrics when asked to", () => {
    const secondary = lines(
      "---- Song A",
      "# Title A",
      "line one",
      "--- Verse",
      "line two",
      "***",
    );

    const warnings = validateEditorLyrics({
      mainText: VALID_SONG,
      secondaryText: secondary,
      checkSecondary: true,
    });

    expect(warnings).toEqual([
      expect.objectContaining({
        code: "SECONDARY_MISALIGNED",
        contentType: "secondary",
        lineNumber: 3,
      }),
    ]);
  });

  it("reports a different song count in the secondary lyrics", () => {
    const warnings = validateEditorLyrics({
      mainText: lines(VALID_SONG, VALID_SONG.replace(/A/g, "B")),
      secondaryText: VALID_SONG,
      checkSecondary: true,
    });

    expect(codes(warnings)).toContain("SECONDARY_SONG_COUNT");
  });

  it("skips the secondary check when it is not asked for or the secondary lyrics are empty", () => {
    const misaligned = lines("---- Song A", "line one");

    expect(
      validateEditorLyrics({ mainText: VALID_SONG, secondaryText: misaligned }),
    ).toEqual([]);
    expect(
      validateEditorLyrics({
        mainText: VALID_SONG,
        secondaryText: " \n ",
        checkSecondary: true,
      }),
    ).toEqual([]);
  });
});

describe("selectEditorDiagnostics", () => {
  const warning = (overrides: Partial<LyricWarning>): LyricWarning => ({
    type: "warning",
    code: "SOME_CODE",
    message: "Something.",
    contentType: "main",
    ...overrides,
  });

  it("keeps errors and warnings of the given editor, sorted by line, errors first on the same line", () => {
    const selected = selectEditorDiagnostics(
      [
        warning({ code: "W9", lineNumber: 9 }),
        warning({ code: "I1", type: "info", lineNumber: 1 }),
        warning({ code: "W4", lineNumber: 4 }),
        warning({ code: "E4", type: "error", lineNumber: 4 }),
        warning({ code: "S2", contentType: "secondary", lineNumber: 2 }),
        warning({ code: "E2", type: "error", lineNumber: 2 }),
      ],
      "main",
    );

    expect(codes(selected)).toEqual(["E2", "E4", "W4", "W9"]);
  });

  it("treats a diagnostic without a content type as main, and puts diagnostics without a line first", () => {
    const selected = selectEditorDiagnostics(
      [
        warning({ code: "LINE", lineNumber: 3, contentType: "secondary" }),
        warning({ code: "WHOLE_FILE", contentType: "secondary" }),
        warning({ code: "NO_TYPE", contentType: undefined, lineNumber: 1 }),
      ],
      "secondary",
    );

    expect(codes(selected)).toEqual(["WHOLE_FILE", "LINE"]);
    expect(
      codes(
        selectEditorDiagnostics(
          [warning({ code: "NO_TYPE", contentType: undefined })],
          "main",
        ),
      ),
    ).toEqual(["NO_TYPE"]);
  });

  it("hides warnings accepted by @khen-allow", () => {
    const selected = selectEditorDiagnostics(
      [warning({ acknowledged: { reason: "ok", lineNumber: 2 } })],
      "main",
    );

    expect(selected).toEqual([]);
  });

  it("returns the same empty array every time nothing is left, so React state stays stable", () => {
    const first = selectEditorDiagnostics([warning({ type: "info" })], "main");
    const second = selectEditorDiagnostics([], "secondary");

    expect(first).toBe(NO_LYRIC_WARNINGS);
    expect(second).toBe(NO_LYRIC_WARNINGS);
  });
});

describe("describeLyricWarning", () => {
  it("moves the leading line number out of the message", () => {
    expect(
      describeLyricWarning({
        type: "error",
        code: "JSON_INVALID",
        message:
          "Line 5 is not a valid JSON object, so its settings are ignored.",
        lineNumber: 5,
      }),
    ).toEqual({
      lineLabel: "Line 5",
      text: "is not a valid JSON object, so its settings are ignored.",
    });
  });

  it("keeps a message that does not start with its line number", () => {
    expect(
      describeLyricWarning({
        type: "error",
        code: "SECONDARY_SONG_COUNT",
        message: "Main lyrics have 2 songs but secondary lyrics have 1.",
      }),
    ).toEqual({
      lineLabel: undefined,
      text: "Main lyrics have 2 songs but secondary lyrics have 1.",
    });
  });
});

describe("getLineStartOffset", () => {
  it("returns the offset of the first character of a 1-based line", () => {
    const text = lines("ab", "cde", "", "f");

    expect(getLineStartOffset(text, 1)).toBe(0);
    expect(getLineStartOffset(text, 2)).toBe(3);
    expect(getLineStartOffset(text, 3)).toBe(7);
    expect(getLineStartOffset(text, 4)).toBe(8);
  });

  it("clamps a line number outside the text", () => {
    expect(getLineStartOffset("ab\ncd", 0)).toBe(0);
    expect(getLineStartOffset("ab\ncd", 9)).toBe(5);
  });
});

describe("useLyricDiagnostics", () => {
  const DELAY = 500;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  type Props = {
    mainText: string;
    secondaryText?: string;
    checkSecondary?: boolean;
  };
  const renderDiagnostics = (initialProps: Props) =>
    renderHook(
      ({ mainText, secondaryText = "", checkSecondary = false }: Props) =>
        useLyricDiagnostics({
          mainText,
          secondaryText,
          checkSecondary,
          delay: DELAY,
        }),
      { initialProps },
    );

  it("reports a half-typed marker only once typing pauses on it", () => {
    const { result, rerender } = renderDiagnostics({ mainText: VALID_SONG });
    const before = result.current.main;
    expect(before).toBe(NO_LYRIC_WARNINGS);

    // "---" and "----" are malformed markers on the way to "---- Song B".
    // Each key comes before the previous one has waited out the delay.
    for (const partial of ["-", "--", "---", "----", "---- ", "---- Song B"]) {
      rerender({ mainText: lines(VALID_SONG, partial) });
      act(() => jest.advanceTimersByTime(DELAY - 100));
      expect(result.current.main).toBe(before);
    }
    act(() => jest.advanceTimersByTime(DELAY));
    expect(result.current.main).toBe(NO_LYRIC_WARNINGS);

    // Pausing on a malformed marker does report it.
    rerender({ mainText: lines(VALID_SONG, "---") });
    act(() => jest.advanceTimersByTime(DELAY));
    expect(codes(result.current.main)).toEqual(["MARKER_MALFORMED"]);
  });

  it("keeps the last result on screen, marked as not current, until the new text has been validated", () => {
    const broken = lines(VALID_SONG, "@khen-allow: TEXT_WRAP");
    const { result, rerender } = renderDiagnostics({ mainText: broken });
    const shown = result.current.main;
    expect(codes(shown)).toEqual(["ALLOW_MALFORMED"]);
    expect(result.current.isMainCurrent).toBe(true);

    rerender({ mainText: VALID_SONG });
    act(() => jest.advanceTimersByTime(DELAY - 1));
    expect(result.current.main).toBe(shown);
    expect(result.current.isMainCurrent).toBe(false);
    expect(result.current.isSecondaryCurrent).toBe(true);

    act(() => jest.advanceTimersByTime(1));
    expect(result.current.main).toBe(NO_LYRIC_WARNINGS);
    expect(result.current.isMainCurrent).toBe(true);
  });

  it("splits diagnostics between the main and the secondary editor", () => {
    const { result } = renderDiagnostics({
      mainText: lines(VALID_SONG, "---"),
      secondaryText: lines("---- Song A", "line"),
      checkSecondary: true,
    });

    expect(codes(result.current.main)).toEqual(["MARKER_MALFORMED"]);
    expect(codes(result.current.secondary)).toEqual(["SECONDARY_MISALIGNED"]);
  });

  it("compares main and secondary only after both have settled, so regenerated pinyin is never compared with new main text", () => {
    const { result, rerender } = renderDiagnostics({
      mainText: VALID_SONG,
      secondaryText: VALID_SONG,
      checkSecondary: true,
    });
    expect(result.current.secondary).toBe(NO_LYRIC_WARNINGS);

    // The main text gains a line; the secondary text follows 300 ms later,
    // as auto-generated pinyin does.
    const longer = VALID_SONG.replace("line two", "line two\nline three");
    rerender({
      mainText: longer,
      secondaryText: VALID_SONG,
      checkSecondary: true,
    });
    act(() => jest.advanceTimersByTime(300));
    rerender({ mainText: longer, secondaryText: longer, checkSecondary: true });
    act(() => jest.advanceTimersByTime(DELAY - 1));
    expect(result.current.secondary).toBe(NO_LYRIC_WARNINGS);
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.secondary).toBe(NO_LYRIC_WARNINGS);

    // A secondary line deleted by hand is reported once the texts settle.
    rerender({
      mainText: longer,
      secondaryText: VALID_SONG,
      checkSecondary: true,
    });
    act(() => jest.advanceTimersByTime(DELAY));
    expect(codes(result.current.secondary)).toEqual(["SECONDARY_MISALIGNED"]);
  });

  it("applies a change of checkSecondary together with the texts, not to the old texts at once", () => {
    const misaligned = lines("---- Song A", "line");
    const { result, rerender } = renderDiagnostics({
      mainText: VALID_SONG,
      secondaryText: misaligned,
      checkSecondary: true,
    });
    const shown = result.current.secondary;
    expect(codes(shown)).toEqual(["SECONDARY_MISALIGNED"]);

    rerender({
      mainText: VALID_SONG,
      secondaryText: misaligned,
      checkSecondary: false,
    });
    expect(result.current.secondary).toBe(shown);
    act(() => jest.advanceTimersByTime(DELAY));
    expect(result.current.secondary).toBe(NO_LYRIC_WARNINGS);
  });

  it("does not restart the delay when it re-renders with the same texts", () => {
    const { result, rerender } = renderDiagnostics({ mainText: VALID_SONG });
    rerender({ mainText: lines(VALID_SONG, "---") });
    act(() => jest.advanceTimersByTime(DELAY - 100));
    rerender({ mainText: lines(VALID_SONG, "---") });
    act(() => jest.advanceTimersByTime(100));
    expect(codes(result.current.main)).toEqual(["MARKER_MALFORMED"]);
  });
});
