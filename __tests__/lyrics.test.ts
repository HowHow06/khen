/**
 * @jest-environment node
 *
 * Unit tests for the lyrics module: line syntax, parsing into songs,
 * validation, secondary alignment and @khen-allow acknowledgements.
 */

import { readdirSync, readFileSync } from "fs";
import path from "path";
import {
  applyAcknowledgements,
  classifyLyricLine,
  getRenderedLines,
  LyricDiagnostic,
  parseLyrics,
  removeLinesNotRendered,
  removeSettingsLines,
  validateLyricsDocument,
  validateSecondaryAlignment,
} from "../lib/lyrics";

const DECK_JSON =
  '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}';
const SONG_JSON =
  '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"}}';
const SLIDE_JSON = '{"$scope":"slide","content":{"main":{"text":{"fontSize":50}}}}';

/** Joins lines with "\n" so each test can show its input line by line. */
const text = (...lines: string[]) => lines.join("\n");

const validate = (input: string, serviceConventions = false) =>
  validateLyricsDocument(parseLyrics(input), { serviceConventions });

const codesOf = (diagnostics: LyricDiagnostic[]) =>
  diagnostics.map((diagnostic) => diagnostic.code);

/** A well-formed one-song service file, used as a base for convention tests. */
const WELL_FORMED_SONG = text(
  "---- Song of the Harbor",
  "# Song of the Harbor",
  "@author: Test Author",
  "--- Verse",
  "The harbor lights are shining",
  "**",
  "Guiding every sailor home",
  "***",
);

describe("classifyLyricLine", () => {
  describe("kinds", () => {
    it("classifies '---- Name' as a song and keeps the name as text", () => {
      expect(classifyLyricLine("---- Amazing Grace")).toEqual({
        kind: "song",
        text: "Amazing Grace",
      });
    });

    it("classifies '--- Name' as a section", () => {
      expect(classifyLyricLine("--- Verse 1")).toEqual({
        kind: "section",
        text: "Verse 1",
      });
    });

    it("classifies '# Title' as a cover without a secondary title", () => {
      const line = classifyLyricLine("# Song of the Harbor");
      expect(line.kind).toBe("cover");
      expect(line.text).toBe("Song of the Harbor");
      expect(line.secondaryTitle).toBeUndefined();
      expect(line.issue).toBeUndefined();
    });

    it("splits '# Title ## Secondary' into main and secondary title", () => {
      const line = classifyLyricLine("# 平安的河 ## River of Peace");
      expect(line.kind).toBe("cover");
      expect(line.text).toBe("平安的河");
      expect(line.secondaryTitle).toBe("River of Peace");
    });

    it("classifies '***' as an empty slide", () => {
      expect(classifyLyricLine("***")).toEqual({
        kind: "emptySlide",
        text: "***",
        issue: undefined,
      });
    });

    it("classifies '**' as a slide break", () => {
      expect(classifyLyricLine("**")).toEqual({
        kind: "slideBreak",
        text: "**",
        issue: undefined,
      });
    });

    it("ignores trailing whitespace after '**' and '***'", () => {
      expect(classifyLyricLine("**  ").issue).toBeUndefined();
      expect(classifyLyricLine("*** ").issue).toBeUndefined();
    });

    it("classifies '@key: value' as metadata with key and value", () => {
      const line = classifyLyricLine("@author:  Test Author ");
      expect(line.kind).toBe("metadata");
      expect(line.metadata).toEqual({ key: "author", value: "Test Author" });
      expect(line.issue).toBeUndefined();
    });

    it("accepts metadata keys with dashes and underscores", () => {
      expect(classifyLyricLine("@khen-allow: TEXT_WRAP -- ok").metadata).toEqual({
        key: "khen-allow",
        value: "TEXT_WRAP -- ok",
      });
      expect(classifyLyricLine("@license_id:0000001").metadata).toEqual({
        key: "license_id",
        value: "0000001",
      });
    });

    it("classifies a '{...}' line as json", () => {
      const line = classifyLyricLine(SONG_JSON);
      expect(line.kind).toBe("json");
      expect(line.text).toBe(SONG_JSON);
      expect(line.isSlideScope).toBe(false);
      expect(line.issue).toBeUndefined();
    });

    it('marks a json line with "$scope":"slide" as slide scope', () => {
      expect(classifyLyricLine(SLIDE_JSON).isSlideScope).toBe(true);
    });

    it('does not mark a json line as slide scope when $scope is something other than "slide"', () => {
      // The generator (parseSlideOverride) only treats $scope === "slide" as a
      // slide override, so classification has to agree with it.
      const line = classifyLyricLine('{"$scope":"section","note":"slide two"}');
      expect(line.isSlideScope).toBe(false);
    });

    it("classifies an empty or whitespace-only line as blank", () => {
      expect(classifyLyricLine("")).toEqual({ kind: "blank", text: "" });
      expect(classifyLyricLine("   ")).toEqual({ kind: "blank", text: "" });
    });

    it("classifies ordinary text as a lyric without an issue", () => {
      expect(classifyLyricLine("  Peace like a river  ")).toEqual({
        kind: "lyric",
        text: "Peace like a river",
        issue: undefined,
      });
    });
  });

  describe("issues", () => {
    it.each(["----", "---", "----Name", "#Title", "#Title ## Secondary"])(
      "flags %j as MARKER_MALFORMED and renders it as a lyric",
      (input) => {
        const line = classifyLyricLine(input);
        expect(line.kind).toBe("lyric");
        expect(line.issue).toBe("MARKER_MALFORMED");
      },
    );

    it.each(["  ---- Song", "\t--- Verse", " # Title", " # Title ## Secondary", "  ***", " **"])(
      "flags indented marker %j as MARKER_INDENTED and renders it as a lyric",
      (input) => {
        const line = classifyLyricLine(input);
        expect(line.kind).toBe("lyric");
        expect(line.issue).toBe("MARKER_INDENTED");
      },
    );

    it("flags '**text' as a slide break with MARKER_TRAILING_TEXT", () => {
      const line = classifyLyricLine("**Hallelujah");
      expect(line.kind).toBe("slideBreak");
      expect(line.issue).toBe("MARKER_TRAILING_TEXT");
    });

    it("flags '***text' as an empty slide with MARKER_TRAILING_TEXT", () => {
      const line = classifyLyricLine("*** end of song");
      expect(line.kind).toBe("emptySlide");
      expect(line.issue).toBe("MARKER_TRAILING_TEXT");
    });

    it("flags '@home with You' as METADATA_MALFORMED and does not render it", () => {
      const line = classifyLyricLine("@home with You");
      expect(line.kind).toBe("metadata");
      expect(line.metadata).toBeUndefined();
      expect(line.issue).toBe("METADATA_MALFORMED");
    });

    it("flags a line that opens '{' without closing it as JSON_UNCLOSED", () => {
      const line = classifyLyricLine('{"general":{"presetChosen":"x"');
      expect(line.kind).toBe("lyric");
      expect(line.issue).toBe("JSON_UNCLOSED");
    });
  });
});

describe("parseLyrics", () => {
  describe("json roles", () => {
    const input = text(
      DECK_JSON, // 1 global
      "---- Harbor", // 2
      SONG_JSON, // 3 song
      "# Harbor", // 4
      "--- Verse", // 5
      SLIDE_JSON, // 6 slide
      "The harbor lights are shining", // 7
      '{"content":{}}', // 8 stray
      "***", // 9
    );
    const document = parseLyrics(input);
    const roleOf = (lineNumber: number) =>
      document.lines[lineNumber - 1].jsonRole;

    it("gives a json line before the first song the global role", () => {
      expect(roleOf(1)).toBe("global");
      expect(document.globalOverride).toEqual(JSON.parse(DECK_JSON));
    });

    it("gives a json line directly below '---- ' the song role", () => {
      expect(roleOf(3)).toBe("song");
      expect(document.songs[0].override).toEqual(JSON.parse(SONG_JSON));
    });

    it('gives a "$scope":"slide" json line inside a song the slide role', () => {
      expect(roleOf(6)).toBe("slide");
    });

    it("gives any other json line the stray role", () => {
      expect(roleOf(8)).toBe("stray");
    });

    it("leaves non-json lines without a role", () => {
      expect(roleOf(2)).toBeUndefined();
      expect(roleOf(7)).toBeUndefined();
    });

    it("treats a json line separated from '---- ' by a blank line as stray", () => {
      const doc = parseLyrics(text("---- Harbor", "", SONG_JSON));
      expect(doc.lines[2].jsonRole).toBe("stray");
      expect(doc.songs[0].override).toBeNull();
    });

    it("treats a json line below a cover line as stray, not song settings", () => {
      const doc = parseLyrics(text("---- Harbor", "# Harbor", SONG_JSON));
      expect(doc.lines[2].jsonRole).toBe("stray");
    });

    it("keeps the parsed json on the line and leaves it undefined when invalid", () => {
      const doc = parseLyrics(text('{"general":{}}', "---- A", "{not json}"));
      expect(doc.lines[0].json).toEqual({ general: {} });
      expect(doc.lines[2].json).toBeUndefined();
      expect(doc.songs[0].override).toBeNull();
    });
  });

  describe("duplicate override lines", () => {
    it("marks a second global line as a duplicate and applies the last valid one", () => {
      const doc = parseLyrics(text('{"a":1}', '{"b":2}', "---- A"));
      expect(doc.lines[0].isDuplicateOverride).toBe(false);
      expect(doc.lines[1].isDuplicateOverride).toBe(true);
      expect(doc.lines[1].jsonRole).toBe("global");
      expect(doc.globalOverride).toEqual({ b: 2 });
    });

    it("marks a second song line as a duplicate and applies only the first", () => {
      const doc = parseLyrics(text("---- A", '{"a":1}', '{"b":2}', "# A"));
      expect(doc.lines[1].isDuplicateOverride).toBe(false);
      expect(doc.lines[2].isDuplicateOverride).toBe(true);
      expect(doc.lines[2].jsonRole).toBe("song");
      expect(doc.songs[0].override).toEqual({ a: 1 });
    });

    it("does not carry duplicate state from one song to the next", () => {
      const doc = parseLyrics(text("---- A", '{"a":1}', "---- B", '{"b":2}'));
      expect(doc.lines[3].isDuplicateOverride).toBe(false);
      expect(doc.songs[1].override).toEqual({ b: 2 });
    });
  });

  describe("songs", () => {
    const input = text(
      DECK_JSON, // 1
      "---- 奇异恩典 ", // 2
      "# 奇异恩典", // 3
      "--- Verse", // 4
      "奇异恩典", // 5
      "***", // 6
      "---- Song of the Harbor", // 7
      "# Song of the Harbor", // 8
      "***", // 9
    );
    const document = parseLyrics(input);

    it("numbers songs from 1 in file order with trimmed names", () => {
      expect(
        document.songs.map(({ number, name, headerLineNumber }) => ({
          number,
          name,
          headerLineNumber,
        })),
      ).toEqual([
        { number: 1, name: "奇异恩典", headerLineNumber: 2 },
        { number: 2, name: "Song of the Harbor", headerLineNumber: 7 },
      ]);
    });

    it("records the index range of each song", () => {
      expect(document.songs[0]).toMatchObject({ startIndex: 1, endIndex: 5 });
      expect(document.songs[1]).toMatchObject({ startIndex: 6, endIndex: 8 });
    });

    it("gives lines before the first song song number 0", () => {
      expect(document.lines[0].songNumber).toBe(0);
    });

    it("gives every line of a song, including its header, the song number", () => {
      expect(document.lines.slice(1, 6).map((line) => line.songNumber)).toEqual(
        [1, 1, 1, 1, 1],
      );
      expect(document.lines.slice(6).map((line) => line.songNumber)).toEqual([
        2, 2, 2,
      ]);
    });

    it("gives each line its index, 1-based line number and raw text", () => {
      expect(document.lines[1]).toMatchObject({
        index: 1,
        lineNumber: 2,
        raw: "---- 奇异恩典 ",
      });
    });

    it("keeps songs with the same name as separate songs", () => {
      const doc = parseLyrics(
        text("---- Amazing Grace", '{"a":1}', "---- Amazing Grace", '{"b":2}'),
      );
      expect(doc.songs.map((song) => [song.number, song.name])).toEqual([
        [1, "Amazing Grace"],
        [2, "Amazing Grace"],
      ]);
      expect(doc.songs[0].override).toEqual({ a: 1 });
      expect(doc.songs[1].override).toEqual({ b: 2 });
    });

    it("returns no songs and no override for empty text", () => {
      const doc = parseLyrics("");
      expect(doc.songs).toEqual([]);
      expect(doc.globalOverride).toBeNull();
      expect(doc.lines).toHaveLength(1);
    });
  });

  describe("directives", () => {
    it("collects @khen-allow codes and reason on the song", () => {
      const doc = parseLyrics(
        text(
          "---- A",
          "# A",
          "@khen-allow: TEXT_WRAP, LINE_OVERFLOW -- long line is fine",
        ),
      );
      expect(doc.songs[0].acknowledgements).toEqual([
        {
          codes: ["TEXT_WRAP", "LINE_OVERFLOW"],
          reason: "long line is fine",
          lineNumber: 3,
        },
      ]);
    });

    it("ignores a malformed @khen-allow line", () => {
      const doc = parseLyrics(text("---- A", "@khen-allow: TEXT_WRAP"));
      expect(doc.songs[0].acknowledgements).toEqual([]);
    });

    it("does not attach @khen-allow before the first song to any song", () => {
      const doc = parseLyrics(text("@khen-allow: TEXT_WRAP -- ok", "---- A"));
      expect(doc.songs[0].acknowledgements).toEqual([]);
    });

    it("collects @khen-note and @khen-onsite-note lines as notes", () => {
      const doc = parseLyrics(
        text(
          "---- A",
          "# A",
          "@khen-note: Use the slow arrangement",
          "@khen-onsite-note: Skip verse 2 onsite",
          "@author: Not a note",
        ),
      );
      expect(doc.songs[0].notes).toEqual([
        { key: "khen-note", text: "Use the slow arrangement", lineNumber: 3 },
        {
          key: "khen-onsite-note",
          text: "Skip verse 2 onsite",
          lineNumber: 4,
        },
      ]);
    });

    it("keeps notes with the song they appear in", () => {
      const doc = parseLyrics(
        text("---- A", "@khen-note: first", "---- B", "@khen-live-note: second"),
      );
      expect(doc.songs[0].notes.map((note) => note.text)).toEqual(["first"]);
      expect(doc.songs[1].notes.map((note) => note.text)).toEqual(["second"]);
    });
  });

  describe("rendered lines", () => {
    const input = text(
      DECK_JSON,
      "---- Harbor",
      SONG_JSON,
      "# Harbor",
      "--- Verse",
      SLIDE_JSON,
      "The harbor lights",
      '{"content":{}}',
      "***",
    );

    it("removeSettingsLines drops global and song json but keeps slide and stray json", () => {
      expect(removeSettingsLines(input)).toBe(
        text(
          "---- Harbor",
          "# Harbor",
          "--- Verse",
          SLIDE_JSON,
          "The harbor lights",
          '{"content":{}}',
          "***",
        ),
      );
    });

    it("removeSettingsLines also drops duplicate settings lines", () => {
      expect(removeSettingsLines(text('{"a":1}', '{"b":2}', "---- A"))).toBe(
        "---- A",
      );
    });

    it("getRenderedLines keeps the original line numbers", () => {
      expect(
        getRenderedLines(parseLyrics(input)).map((line) => line.lineNumber),
      ).toEqual([2, 4, 5, 6, 7, 8, 9]);
    });

    const withDirectives = text(
      DECK_JSON, // 1
      "---- Harbor", // 2
      SONG_JSON, // 3
      "# Harbor", // 4
      "@author: Test Author", // 5
      "@khen-allow: TEXT_WRAP -- fine", // 6
      "@khen-onsite-note: sing slowly", // 7
      "--- Verse", // 8
      "The harbor lights", // 9
      "***", // 10
    );

    it("removeLinesNotRendered drops settings and @khen-* lines and keeps other metadata", () => {
      expect(removeLinesNotRendered(withDirectives)).toBe(
        text(
          "---- Harbor",
          "# Harbor",
          "@author: Test Author",
          "--- Verse",
          "The harbor lights",
          "***",
        ),
      );
    });

    it("removeSettingsLines keeps @khen-* lines", () => {
      expect(removeSettingsLines(withDirectives)).toBe(
        text(
          "---- Harbor",
          "# Harbor",
          "@author: Test Author",
          "@khen-allow: TEXT_WRAP -- fine",
          "@khen-onsite-note: sing slowly",
          "--- Verse",
          "The harbor lights",
          "***",
        ),
      );
    });

    it("still reads the JSON line below the song line as song settings when @khen-* lines follow the title", () => {
      const doc = parseLyrics(withDirectives);
      expect(doc.songs[0].override).toEqual(JSON.parse(SONG_JSON));
      expect(doc.lines[2].jsonRole).toBe("song");
      expect(doc.songs[0].acknowledgements).toEqual([
        { codes: ["TEXT_WRAP"], reason: "fine", lineNumber: 6 },
      ]);
    });

    it("does not make a JSON line below a @khen-* line song settings", () => {
      // A song's settings line is the JSON line directly below its "---- " line.
      const doc = parseLyrics(
        text("---- Harbor", "@khen-note: hi", '{"content":{}}', "# Harbor"),
      );
      expect(doc.songs[0].override).toBeNull();
      expect(doc.lines[2].jsonRole).toBe("stray");
    });
  });
});

describe("validateLyricsDocument", () => {
  const single = (diagnostics: LyricDiagnostic[], code: string) => {
    const matching = diagnostics.filter((d) => d.code === code);
    expect(matching).toHaveLength(1);
    return matching[0];
  };

  describe("syntax issues (always checked)", () => {
    it.each([
      ["MARKER_MALFORMED", "#Title"],
      ["MARKER_INDENTED", "  --- Verse"],
      ["MARKER_TRAILING_TEXT", "**Hallelujah"],
      ["METADATA_MALFORMED", "@home with You"],
      ["JSON_UNCLOSED", '{"a":1'],
    ])("reports %s as an error on its line", (code, badLine) => {
      const diagnostics = validate(text("---- A", "# A", badLine));
      expect(single(diagnostics, code)).toMatchObject({
        code,
        type: "error",
        lineNumber: 3,
        contentType: "main",
        text: badLine,
      });
    });

    it("includes the line number in the message and gives a suggestion", () => {
      const [diagnostic] = validate(text("---- A", "#Title"));
      expect(diagnostic.message).toMatch(/^Line 2 /);
      expect(diagnostic.suggestion).toEqual(expect.any(String));
    });

    it("uses the given contentType", () => {
      const [diagnostic] = validateLyricsDocument(parseLyrics("#Title"), {
        contentType: "secondary",
      });
      expect(diagnostic.contentType).toBe("secondary");
    });
  });

  describe("json lines (always checked)", () => {
    it("reports JSON_MISPLACED for a stray json line", () => {
      const diagnostics = validate(text("---- A", "# A", '{"a":1}'));
      expect(single(diagnostics, "JSON_MISPLACED")).toMatchObject({
        type: "error",
        lineNumber: 3,
      });
    });

    it("reports JSON_INVALID for a settings line that is not valid JSON", () => {
      const diagnostics = validate(text("---- A", "{general: 1}"));
      expect(single(diagnostics, "JSON_INVALID")).toMatchObject({
        type: "error",
        lineNumber: 2,
      });
    });

    it("reports JSON_INVALID for an invalid slide override", () => {
      const diagnostics = validate(
        text("---- A", "# A", "--- V", '{"$scope":"slide",}'),
      );
      expect(single(diagnostics, "JSON_INVALID")).toMatchObject({
        type: "error",
        lineNumber: 4,
      });
    });

    it("reports JSON_DUPLICATE on the second settings line only", () => {
      const diagnostics = validate(text('{"a":1}', '{"b":2}', "---- A"));
      expect(single(diagnostics, "JSON_DUPLICATE")).toMatchObject({
        type: "error",
        lineNumber: 2,
      });
    });

    it("reports SLIDE_OVERRIDE_MISPLACED for a slide override in the song settings position", () => {
      const diagnostics = validate(text("---- A", SLIDE_JSON, "# A"));
      expect(single(diagnostics, "SLIDE_OVERRIDE_MISPLACED")).toMatchObject({
        type: "error",
        lineNumber: 2,
      });
    });

    it("reports SLIDE_OVERRIDE_UNUSED for a slide override with no lyric or title line after it in its song", () => {
      const diagnostics = validate(
        text("---- A", "# A", "--- V", "la", SLIDE_JSON, "---- B", "# B", "--- V", "la", SLIDE_JSON),
      );
      expect(diagnostics.filter((d) => d.code === "SLIDE_OVERRIDE_UNUSED")).toMatchObject([
        { type: "warning", lineNumber: 5 },
        { type: "warning", lineNumber: 10 },
      ]);
    });

    it("reports SLIDE_OVERRIDE_UNUSED on the first of two slide overrides in a row, which is dropped", () => {
      const fontSize30 = '{"$scope":"slide","content":{"main":{"text":{"fontSize":30}}}}';
      const twoLines = '{"$scope":"slide","general":{"lineCountPerTextbox":2}}';
      const diagnostics = validate(
        text("---- A", "# A", "--- V", "la", fontSize30, "@note: x", twoLines, "la", "la"),
      );
      expect(diagnostics.filter((d) => d.code === "SLIDE_OVERRIDE_UNUSED")).toEqual([
        expect.objectContaining({
          type: "warning",
          lineNumber: 5,
          message:
            "Line 5 is a slide override followed by another slide override (line 7) before any lyric or title line, so it is dropped: only line 7 styles the slide.",
          suggestion:
            "Merge the two slide overrides (lines 5 and 7) into one JSON line above the slide's first lyric line, or delete the one you do not want.",
        }),
      ]);
    });

    it("does not let a slide override with broken JSON replace the one before it", () => {
      const broken = '{"$scope":"slide","general":{"lineCountPerTextbox":2}';
      const diagnostics = validate(
        text("---- A", "# A", "--- V", "la", SLIDE_JSON, broken, "la", "la"),
      );
      expect(diagnostics.map((d) => d.code)).not.toContain("SLIDE_OVERRIDE_UNUSED");
      expect(single(diagnostics, "JSON_INVALID")).toMatchObject({ lineNumber: 6 });
    });

    it("names the override that styles the slide when three in a row are followed by a lyric line", () => {
      const diagnostics = validate(
        text("---- A", "# A", "--- V", "la", SLIDE_JSON, SLIDE_JSON, SLIDE_JSON, "la"),
      );
      expect(
        diagnostics
          .filter((d) => d.code === "SLIDE_OVERRIDE_UNUSED")
          .map((d) => [d.lineNumber, d.message, d.suggestion]),
      ).toEqual([
        [
          5,
          "Line 5 is a slide override followed by another slide override (line 6) before any lyric or title line, so it is dropped: only line 7 styles the slide.",
          "Merge the slide overrides (lines 5, 6 and 7) into one JSON line above the slide's first lyric line, or delete the ones you do not want.",
        ],
        [
          6,
          "Line 6 is a slide override followed by another slide override (line 7) before any lyric or title line, so it is dropped: only line 7 styles the slide.",
          "Merge the slide overrides (lines 5, 6 and 7) into one JSON line above the slide's first lyric line, or delete the ones you do not want.",
        ],
      ]);
    });

    it("does not claim a later override styles the slide when none of a run of overrides is used", () => {
      const diagnostics = validate(
        text("---- A", "# A", "--- V", "la", SLIDE_JSON, SLIDE_JSON, SLIDE_JSON, "---- B", "# B"),
      );
      expect(
        diagnostics
          .filter((d) => d.code === "SLIDE_OVERRIDE_UNUSED")
          .map((d) => [d.lineNumber, d.message, d.suggestion]),
      ).toEqual([
        [
          5,
          "Line 5 is a slide override followed by another slide override (line 6) before any lyric or title line, so it styles nothing; line 7, the last of these overrides, has no lyric or title line after it in its song and is reported too.",
          "Merge the slide overrides (lines 5, 6 and 7) into one JSON line just above the first lyric line of the slide it should style, or delete them.",
        ],
        [
          6,
          "Line 6 is a slide override followed by another slide override (line 7) before any lyric or title line, so it styles nothing; line 7, the last of these overrides, has no lyric or title line after it in its song and is reported too.",
          "Merge the slide overrides (lines 5, 6 and 7) into one JSON line just above the first lyric line of the slide it should style, or delete them.",
        ],
        [
          7,
          "Line 7 is a slide override with no lyric or title line after it in its song, so it styles nothing.",
          "Move it to just above the first lyric line of the slide it should style, or delete it.",
        ],
      ]);
    });

    it("does not report a slide override whose slide a blank line starts before the next override", () => {
      const diagnostics = validate(
        text("---- A", "# A", "--- V", "la", SLIDE_JSON, "", SLIDE_JSON, "la"),
      );
      expect(diagnostics.map((d) => d.code)).not.toContain("SLIDE_OVERRIDE_UNUSED");
    });

    it("does not report SLIDE_OVERRIDE_UNUSED when a lyric or title line follows in the song", () => {
      const diagnostics = validate(
        text("---- A", "# A", "--- V", SLIDE_JSON, "@note: x", "", "la", SLIDE_JSON, "# B"),
      );
      expect(diagnostics.map((d) => d.code)).not.toContain("SLIDE_OVERRIDE_UNUSED");
    });

    it("reports SLIDE_OVERRIDE_MISPLACED for a slide override in the deck settings position", () => {
      const diagnostics = validate(text(SLIDE_JSON, "---- A"));
      expect(single(diagnostics, "SLIDE_OVERRIDE_MISPLACED")).toMatchObject({
        type: "error",
        lineNumber: 1,
      });
    });

    it("accepts a slide override inside a section", () => {
      expect(validate(text("---- A", "# A", "--- V", SLIDE_JSON, "la"))).toEqual(
        [],
      );
    });
  });

  describe("directives (always checked)", () => {
    it("reports ALLOW_MALFORMED for @khen-allow without a reason", () => {
      const diagnostics = validate(text("---- A", "@khen-allow: TEXT_WRAP"));
      expect(single(diagnostics, "ALLOW_MALFORMED")).toMatchObject({
        type: "error",
        lineNumber: 2,
      });
    });

    it("reports ALLOW_MALFORMED for @khen-allow without codes", () => {
      const diagnostics = validate(text("---- A", "@khen-allow: -- because"));
      expect(single(diagnostics, "ALLOW_MALFORMED").lineNumber).toBe(2);
    });

    it("reports ALLOW_OUTSIDE_SONG for @khen-allow before the first song", () => {
      const diagnostics = validate(text("@khen-allow: TEXT_WRAP -- ok", "---- A"));
      expect(single(diagnostics, "ALLOW_OUTSIDE_SONG")).toMatchObject({
        type: "error",
        lineNumber: 1,
      });
    });

    it("reports DIRECTIVE_UNKNOWN as a warning for an unknown khen- key", () => {
      const diagnostics = validate(text("---- A", "@khen-alow: TEXT_WRAP -- typo"));
      expect(single(diagnostics, "DIRECTIVE_UNKNOWN")).toMatchObject({
        type: "warning",
        lineNumber: 2,
      });
    });

    it("accepts known notes and non-khen metadata without diagnostics", () => {
      expect(
        validate(
          text(
            "---- A",
            "@khen-note: x",
            "@khen-onsite-note: y",
            "@khen-live-note: z",
            "@author: w",
          ),
        ),
      ).toEqual([]);
    });
  });

  describe("service conventions", () => {
    it("are not checked unless serviceConventions is set", () => {
      const input = text("la la", "", "---- A", "--- V", "**", "hello, world");
      expect(validate(input)).toEqual([]);
    });

    it("accept a well-formed song", () => {
      expect(validate(WELL_FORMED_SONG, true)).toEqual([]);
    });

    it("accept a file that ends with a newline after '***'", () => {
      expect(validate(`${WELL_FORMED_SONG}\n`, true)).toEqual([]);
    });

    it.each([
      [
        "BLANK_LINE",
        "error",
        text("---- A", "# A", "--- V", "la", "", "la", "***"),
        5,
      ],
      [
        "METADATA_BEFORE_TITLE",
        "error",
        text("---- A", "@author: X", "# A", "--- V", "la", "***"),
        2,
      ],
      [
        "METADATA_AFTER_SECTION",
        "error",
        text("---- A", "# A", "--- V", "@author: X", "la", "***"),
        4,
      ],
      [
        "SECTION_BEFORE_TITLE",
        "error",
        text("---- A", "--- V", "# A", "la", "***"),
        2,
      ],
      [
        "SLIDE_BREAK_OUTSIDE_SECTION",
        "error",
        text("---- A", "# A", "**", "--- V", "la", "***"),
        3,
      ],
      ["SONG_END_BEFORE_TITLE", "error", text("---- A", "***"), 2],
      ["SONG_WITHOUT_SECTION", "warning", text("---- A", "# A", "***"), 3],
      [
        "SLIDE_OVERRIDE_OUTSIDE_SECTION",
        "error",
        text("---- A", "# A", SLIDE_JSON, "--- V", "la", "***"),
        3,
      ],
      [
        "CONTENT_BEFORE_TITLE",
        "error",
        text("---- A", "la", "# A", "--- V", "la", "***"),
        2,
      ],
      [
        "LYRIC_OUTSIDE_SECTION",
        "error",
        text("---- A", "# A", "la", "--- V", "la", "***"),
        3,
      ],
      [
        "LYRIC_PUNCTUATION",
        "info",
        text("---- A", "# A", "--- V", "Hello, world", "***"),
        4,
      ],
      [
        "MISSING_FINAL_SONG_END",
        "error",
        text("---- A", "# A", "--- V", "la"),
        4,
      ],
    ])("report %s (%s)", (code, type, input, lineNumber) => {
      const diagnostics = validate(input, true);
      expect(single(diagnostics, code)).toMatchObject({
        code,
        type,
        lineNumber,
      });
    });

    it("report only the expected code for each convention input", () => {
      // Guards the table above against inputs that trip several rules at once.
      expect(
        codesOf(validate(text("---- A", "# A", "--- V", "la", "", "la", "***"), true)),
      ).toEqual(["BLANK_LINE"]);
      expect(codesOf(validate(text("---- A", "# A", "***"), true))).toEqual([
        "SONG_WITHOUT_SECTION",
      ]);
    });

    it("report MISSING_FINAL_SONG_END on the last non-empty line when the file ends with a newline", () => {
      const diagnostics = validate(`${text("---- A", "# A", "--- V", "la")}\n`, true);
      expect(single(diagnostics, "MISSING_FINAL_SONG_END").lineNumber).toBe(4);
    });

    it("report nothing for an empty file", () => {
      expect(validate("", true)).toEqual([]);
    });

    it("reset per song, so a second song needs its own title", () => {
      const input = text(
        WELL_FORMED_SONG,
        "---- B", // 9
        "--- V", // 10
        "la", // 11
        "***", // 12
      );
      const diagnostics = validate(input, true);
      expect(single(diagnostics, "SECTION_BEFORE_TITLE").lineNumber).toBe(10);
    });
  });

  describe("fixtures", () => {
    const fixtureDir = path.join(__dirname, "fixtures", "lyrics");
    const fixtures = readdirSync(fixtureDir).filter((name) =>
      name.endsWith(".txt"),
    );

    it("has fixtures to check", () => {
      expect(fixtures.length).toBeGreaterThan(0);
    });

    it.each(fixtures)(
      "%s passes with service conventions: no errors and no warnings",
      (name) => {
        const input = readFileSync(path.join(fixtureDir, name), "utf-8");
        const diagnostics = validateLyricsDocument(parseLyrics(input), {
          serviceConventions: true,
        });
        expect(
          diagnostics.filter((diagnostic) => diagnostic.type !== "info"),
        ).toEqual([]);
      },
    );
  });
});

describe("validateSecondaryAlignment", () => {
  const MAIN = text(
    "---- 平安的河", // 1
    "# 平安的河", // 2
    "--- Verse", // 3
    "平安如河水", // 4
    "流过我心", // 5
    "**", // 6
    "忧虑都消散", // 7
    "***", // 8
  );
  const SECONDARY = text(
    "---- River of Peace",
    "# River of Peace",
    "--- Verse",
    "Peace like a river",
    "Flowing through my heart",
    "**",
    "Every worry fades",
    "***",
  );

  const align = (main: string, secondary: string) =>
    validateSecondaryAlignment(parseLyrics(main), parseLyrics(secondary));

  it("accepts a secondary file that mirrors the main file", () => {
    expect(align(MAIN, SECONDARY)).toEqual([]);
  });

  it("accepts the paired fixture files", () => {
    const dir = path.join(__dirname, "fixtures", "lyrics");
    expect(
      align(
        readFileSync(path.join(dir, "pair-onsite.txt"), "utf-8"),
        readFileSync(path.join(dir, "pair-onsite-secondary.txt"), "utf-8"),
      ),
    ).toEqual([]);
  });

  it("accepts settings json present on only one side", () => {
    const main = text(DECK_JSON, MAIN.replace("---- 平安的河", `---- 平安的河\n${SONG_JSON}`));
    expect(align(main, SECONDARY)).toEqual([]);
    expect(align(SECONDARY, main)).toEqual([]);
  });

  it("accepts a trailing newline on one side only", () => {
    expect(align(`${MAIN}\n`, SECONDARY)).toEqual([]);
  });

  it("reports a missing secondary lyric line", () => {
    const secondary = SECONDARY.replace("Flowing through my heart\n", "");
    const [diagnostic, ...rest] = align(MAIN, secondary);
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      type: "error",
      code: "SECONDARY_MISALIGNED",
      contentType: "secondary",
      lineNumber: 5, // the "**" that now sits where a lyric should be
      text: "**",
      mainLineNumber: 5,
      mainText: "流过我心",
    });
  });

  it("reports an extra secondary lyric line", () => {
    const secondary = SECONDARY.replace(
      "Every worry fades",
      "Every worry fades\nFor You are near",
    );
    const [diagnostic, ...rest] = align(MAIN, secondary);
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      code: "SECONDARY_MISALIGNED",
      lineNumber: 8,
      text: "For You are near",
      mainLineNumber: 8,
      mainText: "***",
    });
  });

  it("reports a missing marker in the secondary file", () => {
    const secondary = SECONDARY.replace("**\n", "");
    const [diagnostic, ...rest] = align(MAIN, secondary);
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      code: "SECONDARY_MISALIGNED",
      lineNumber: 6,
      text: "Every worry fades",
      mainLineNumber: 6,
      mainText: "**",
    });
  });

  it("reports the last secondary line when the secondary song runs out of lines", () => {
    const secondary = SECONDARY.replace("\n***", "");
    const [diagnostic] = align(MAIN, secondary);
    expect(diagnostic).toMatchObject({
      code: "SECONDARY_MISALIGNED",
      lineNumber: 7,
      text: undefined,
      mainLineNumber: 8,
    });
    expect(diagnostic.message).toContain("has no more lines in this song");
  });

  it("reports a main slide override without a counterpart in the secondary file", () => {
    const main = MAIN.replace("忧虑都消散", `${SLIDE_JSON}\n忧虑都消散`);
    const [diagnostic, ...rest] = align(main, SECONDARY);
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      code: "SECONDARY_MISALIGNED",
      lineNumber: 7,
      mainLineNumber: 7,
      mainText: SLIDE_JSON,
    });
  });

  it("accepts a slide override mirrored on both sides", () => {
    const main = MAIN.replace("忧虑都消散", `${SLIDE_JSON}\n忧虑都消散`);
    const secondary = SECONDARY.replace(
      "Every worry fades",
      `${SLIDE_JSON}\nEvery worry fades`,
    );
    expect(align(main, secondary)).toEqual([]);
  });

  it("reports differing song counts", () => {
    const main = text(MAIN, MAIN);
    const diagnostics = align(main, SECONDARY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      type: "error",
      code: "SECONDARY_SONG_COUNT",
      contentType: "secondary",
    });
    expect(diagnostics[0].message).toBe(
      "Main lyrics have 2 songs but secondary lyrics have 1.",
    );
  });

  it("reports one error per affected song, the first difference in each", () => {
    const secondary = text(
      // Song 1: missing "Flowing through my heart" and "**".
      SECONDARY.replace("Flowing through my heart\n**\n", ""),
      // Song 2: extra line.
      SECONDARY.replace("Every worry fades", "Every worry fades\nextra"),
    );
    const diagnostics = align(text(MAIN, MAIN), secondary);
    expect(diagnostics.map((d) => [d.code, d.mainLineNumber])).toEqual([
      ["SECONDARY_MISALIGNED", 6],
      ["SECONDARY_MISALIGNED", 16],
    ]);
    expect(diagnostics[0].message).toContain("in song 1 (平安的河)");
    expect(diagnostics[1].message).toContain("in song 2 (平安的河)");
  });
});

describe("applyAcknowledgements", () => {
  const input = text(
    "---- A", // 1
    "# A", // 2
    "@khen-allow: TEXT_WRAP -- long line is fine", // 3
    "--- V", // 4
    "a very long line", // 5
    "***", // 6
    "---- B", // 7
    "# B", // 8
    "--- V", // 9
    "another very long line", // 10
    "***", // 11
  );
  const document = parseLyrics(input);
  const textWrap = (
    overrides: Partial<LyricDiagnostic>,
  ): LyricDiagnostic => ({
    type: "warning",
    code: "TEXT_WRAP",
    message: "Line 5 may wrap",
    contentType: "main",
    lineNumber: 5,
    ...overrides,
  });

  it("marks a warning in the same song as acknowledged", () => {
    const [result] = applyAcknowledgements(document, [textWrap({})]);
    expect(result.acknowledged).toEqual({
      reason: "long line is fine",
      lineNumber: 3,
    });
  });

  it("does not acknowledge the same warning in another song", () => {
    const result = applyAcknowledgements(document, [
      textWrap({}),
      textWrap({ lineNumber: 10 }),
    ]);
    expect(result[0].acknowledged).toBeDefined();
    expect(result[1].acknowledged).toBeUndefined();
  });

  it("never acknowledges an error, even with an allowed code", () => {
    const result = applyAcknowledgements(document, [textWrap({ type: "error" })]);
    expect(result[0].acknowledged).toBeUndefined();
  });

  it("reports ALLOW_UNUSED when an allowed code matched only an error", () => {
    const result = applyAcknowledgements(document, [textWrap({ type: "error" })]);
    expect(codesOf(result)).toEqual(["TEXT_WRAP", "ALLOW_UNUSED"]);
  });

  it("reports ALLOW_UNUSED for an allowed code that matched no warning", () => {
    const result = applyAcknowledgements(document, []);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      code: "ALLOW_UNUSED",
      lineNumber: 3,
      contentType: "main",
    });
    expect(result[0].message).toBe(
      "Line 3 accepts TEXT_WRAP for song 1 (A), but that song has no TEXT_WRAP warning.",
    );
  });

  it("does not report ALLOW_UNUSED once the code was used", () => {
    const result = applyAcknowledgements(document, [textWrap({})]);
    expect(codesOf(result)).toEqual(["TEXT_WRAP"]);
  });

  it("reports ALLOW_UNUSED per unused code on a multi-code line", () => {
    const doc = parseLyrics(
      text("---- A", "@khen-allow: TEXT_WRAP, LINE_OVERFLOW -- ok", "la"),
    );
    const result = applyAcknowledgements(doc, [
      textWrap({ lineNumber: 3 }),
    ]);
    expect(result.map((d) => [d.code, d.message])).toEqual([
      ["TEXT_WRAP", "Line 5 may wrap"],
      [
        "ALLOW_UNUSED",
        "Line 2 accepts LINE_OVERFLOW for song 1 (A), but that song has no LINE_OVERFLOW warning.",
      ],
    ]);
  });

  it("acknowledges a secondary-content warning through its mainLineNumber", () => {
    const [result] = applyAcknowledgements(document, [
      textWrap({ contentType: "secondary", lineNumber: 40, mainLineNumber: 5 }),
    ]);
    expect(result.acknowledged).toEqual({
      reason: "long line is fine",
      lineNumber: 3,
    });
  });

  it("does not acknowledge a secondary-content warning without a mainLineNumber", () => {
    const [result] = applyAcknowledgements(document, [
      textWrap({ contentType: "secondary", lineNumber: 5 }),
    ]);
    expect(result.acknowledged).toBeUndefined();
  });

  it("does not acknowledge a warning with a different code", () => {
    const [result] = applyAcknowledgements(document, [
      textWrap({ code: "LINE_OVERFLOW" }),
    ]);
    expect(result.acknowledged).toBeUndefined();
  });

  it("does not mutate the diagnostics it is given", () => {
    const warning = textWrap({});
    applyAcknowledgements(document, [warning]);
    expect(warning.acknowledged).toBeUndefined();
  });
});
