/**
 * @jest-environment node
 *
 * Per-textbox font size (`content.<type>.textbox.textboxN.textboxFontSize`).
 * When unset, a textbox uses the content font size (`content.<type>.text.fontSize`).
 */

import { mkdtempSync, rmSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { validateInlineOverrides } from "../scripts/cli/inline-overrides";
import { analyzeFixture } from "./helpers/slide-digest";

const GLOBAL_LINE =
  '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}';
const SONG_HEADER = [
  "---- 赞美之歌 Song of Praise",
  "# 赞美之歌 ## Song of Praise",
];

let tempDir: string;

beforeAll(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "khen-textbox-font-"));
});

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

async function runLyrics(name: string, lines: string[]) {
  const file = path.join(tempDir, `${name}.txt`);
  writeFileSync(file, lines.join("\n"), "utf-8");
  const { slides } = await analyzeFixture({
    main: file,
    autoPinyin: true,
    preset: "Default Onsite Chinese",
  });
  return slides;
}

type Box = { y: string; fontSize: number; text: string };

/** Parses a slide digest (see helpers/slide-digest.ts) into its text boxes. */
function boxesOf(slide: string): Box[] {
  return slide
    .split("\n")
    .slice(1)
    .map((line) => {
      const match = line.match(/^\s+\[x=\S+ y=(\S+) (\d+)pt [^\]]*\] (.*)$/);
      if (!match) throw new Error(`unexpected digest line: ${line}`);
      return { y: match[1], fontSize: Number(match[2]), text: match[3] };
    });
}

function slideContaining(slides: string[], text: string): Box[] {
  const slide = slides.find((item) =>
    boxesOf(item).some((box) => box.text === text),
  );
  if (!slide) throw new Error(`no slide contains "${text}"`);
  return boxesOf(slide);
}

const sizeOf = (boxes: Box[], text: string) =>
  boxes.find((box) => box.text === text)?.fontSize;

// Onsite Chinese preset: main 60pt, secondary (pinyin) 31pt.
// Boxes per slide: main box1 (y=26%), its pinyin (y=39%), main box2 (y=56%), its pinyin (y=69%).

describe("per-textbox font size", () => {
  it("slide-scope override changes only the second box, on that slide only", async () => {
    const slides = await runLyrics("slide", [
      GLOBAL_LINE,
      ...SONG_HEADER,
      "--- Verse",
      "清晨的光",
      "照亮大地",
      '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}',
      "主祢真伟大",
      "How awesome You are",
      "我心向祢",
      "献上感谢",
      "***",
    ]);

    const before = slideContaining(slides, "清晨的光");
    expect(sizeOf(before, "清晨的光")).toBe(60);
    expect(sizeOf(before, "照亮大地")).toBe(60);

    const target = slideContaining(slides, "主祢真伟大");
    expect(target.map((box) => box.text)).toContain("How awesome You are");
    expect(sizeOf(target, "主祢真伟大")).toBe(60);
    expect(sizeOf(target, "How awesome You are")).toBe(50);
    // secondary (pinyin) of both boxes untouched
    expect(sizeOf(target, "zhu ni zhen wei da")).toBe(31);

    const after = slideContaining(slides, "我心向祢");
    expect(sizeOf(after, "我心向祢")).toBe(60);
    expect(sizeOf(after, "献上感谢")).toBe(60);
  });

  it("slide-scope content font size reaches every box of that slide only", async () => {
    const slides = await runLyrics("slide-text", [
      GLOBAL_LINE,
      ...SONG_HEADER,
      "--- Verse",
      "清晨的光",
      "照亮大地",
      '{"$scope":"slide","content":{"main":{"text":{"fontSize":50}}}}',
      "主祢真伟大",
      "How awesome You are",
      "我心向祢",
      "献上感谢",
      "***",
    ]);

    const target = slideContaining(slides, "主祢真伟大");
    expect(sizeOf(target, "主祢真伟大")).toBe(50);
    expect(sizeOf(target, "How awesome You are")).toBe(50);
    expect(sizeOf(target, "zhu ni zhen wei da")).toBe(31);

    const after = slideContaining(slides, "我心向祢");
    expect(sizeOf(after, "我心向祢")).toBe(60);
    expect(sizeOf(after, "献上感谢")).toBe(60);
  });

  it("song-level override applies to the second box of every slide of that song", async () => {
    const slides = await runLyrics("song", [
      GLOBAL_LINE,
      SONG_HEADER[0],
      '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}',
      SONG_HEADER[1],
      "--- Verse",
      "清晨的光",
      "照亮大地",
      "主祢真伟大",
      "How awesome You are",
      "***",
      "---- 晨光之歌 Song of Morning Light",
      "# 晨光之歌 ## Song of Morning Light",
      "--- Verse",
      "我心向祢",
      "献上感谢",
      "***",
    ]);

    const first = slideContaining(slides, "清晨的光");
    expect(sizeOf(first, "清晨的光")).toBe(60);
    expect(sizeOf(first, "照亮大地")).toBe(50);

    const second = slideContaining(slides, "主祢真伟大");
    expect(sizeOf(second, "主祢真伟大")).toBe(60);
    expect(sizeOf(second, "How awesome You are")).toBe(50);

    // the next song is not affected
    const otherSong = slideContaining(slides, "我心向祢");
    expect(sizeOf(otherSong, "我心向祢")).toBe(60);
    expect(sizeOf(otherSong, "献上感谢")).toBe(60);
  });

  it("secondary content of the same box changes only when content.secondary is set too", async () => {
    const slides = await runLyrics("secondary", [
      GLOBAL_LINE,
      ...SONG_HEADER,
      "--- Verse",
      '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}',
      "清晨的光",
      "照亮大地",
      '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}},"secondary":{"textbox":{"textbox2":{"textboxFontSize":20}}}}}',
      "我心向祢",
      "献上感谢",
      "***",
    ]);

    const mainOnly = slideContaining(slides, "清晨的光");
    expect(sizeOf(mainOnly, "照亮大地")).toBe(50);
    expect(sizeOf(mainOnly, "qing chen de guang")).toBe(31);
    expect(sizeOf(mainOnly, "zhao liang da di")).toBe(31);

    const both = slideContaining(slides, "我心向祢");
    expect(sizeOf(both, "我心向祢")).toBe(60);
    expect(sizeOf(both, "wo xin xiang ni")).toBe(31);
    expect(sizeOf(both, "献上感谢")).toBe(50);
    expect(sizeOf(both, "xian shang gan xie")).toBe(20);
  });

  it("validateInlineOverrides accepts the new key and still checks its type", () => {
    const lyrics = (override: string) =>
      [...SONG_HEADER, "--- Verse", "清晨的光", override, "主祢真伟大"].join(
        "\n",
      );

    expect(
      validateInlineOverrides(
        lyrics(
          '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}',
        ),
      ),
    ).toEqual([]);

    // null means "unset" (what the web form stores for a cleared field)
    expect(
      validateInlineOverrides(
        lyrics(
          '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":null}}}}}',
        ),
      ),
    ).toEqual([]);

    expect(
      validateInlineOverrides(
        lyrics(
          '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":"50"}}}}}',
        ),
      ),
    ).toEqual([
      expect.objectContaining({
        code: "INLINE_OVERRIDE_VALUE_INVALID",
        path: "content.main.textbox.textbox2.textboxFontSize",
      }),
    ]);

    expect(
      validateInlineOverrides(
        lyrics(
          '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"fontSize":50}}}}}',
        ),
      ),
    ).toEqual([
      expect.objectContaining({
        code: "INLINE_OVERRIDE_KEY_UNKNOWN",
        path: "content.main.textbox.textbox2.fontSize",
      }),
    ]);
  });
});
