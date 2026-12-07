/**
 * @jest-environment node
 */

import { readFileSync } from "fs";
import path from "path";
import { parseLyrics, validateLyricsDocument } from "../lib/lyrics";
import { deriveLiveLyrics } from "../scripts/cli/derive-live";

const derive = (lines: string[]) =>
  deriveLiveLyrics(lines.join("\n")).trimEnd().split("\n");

describe("deriveLiveLyrics", () => {
  it("joins two short Chinese lines and keeps long ones apart", () => {
    // 10 + 1 + 9 = 20 characters: the limit.
    expect(derive(["一二三四五六七八九十", "一二三四五六七八九"])).toEqual([
      "一二三四五六七八九十 一二三四五六七八九",
    ]);
    // 10 + 1 + 10 = 21 characters.
    expect(derive(["一二三四五六七八九十", "一二三四五六七八九十"])).toEqual([
      "一二三四五六七八九十",
      "一二三四五六七八九十",
    ]);
  });

  it("joins two short English lines and keeps long ones apart", () => {
    const a = "a".repeat(25);
    expect(derive([a, "b".repeat(24)])).toEqual([`${a} ${"b".repeat(24)}`]);
    expect(derive([a, "b".repeat(25)])).toEqual([a, "b".repeat(25)]);
  });

  it("pairs lines in order and leaves an odd last line alone", () => {
    expect(derive(["一", "二", "三", "四", "五"])).toEqual([
      "一 二",
      "三 四",
      "五",
    ]);
  });

  it("pairs from the start of each run, so an odd run shifts nothing after it", () => {
    expect(derive(["一", "二", "三", "**", "四", "五"])).toEqual([
      "一 二",
      "三",
      "**",
      "四 五",
    ]);
  });

  it.each(["**", "***", "--- Chorus"])("never joins across %s", (marker) => {
    expect(derive(["一", marker, "二"])).toEqual(["一", marker, "二"]);
  });

  it("drops blank lines and ends with a single newline", () => {
    expect(deriveLiveLyrics("一\n\n二\n\n")).toBe("一 二\n");
  });

  it("translates onsite presets to live presets in deck and song settings", () => {
    expect(
      derive([
        '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}',
        "---- Song",
        '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"}}',
        "一",
        '{"$scope":"slide","preset":"onsiteEnglishPreset"}',
        "二",
      ]),
    ).toEqual([
      '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"liveChinesePreset"}}',
      "---- Song",
      '{"general":{"useMainSectionSettings":false,"presetChosen":"liveEnglishPreset"}}',
      "一",
      '{"$scope":"slide","preset":"liveEnglishPreset"}',
      "二",
    ]);
  });

  it("drops cover tuning, and the whole line when only cover tuning was in it", () => {
    expect(
      derive([
        "---- Song",
        '{"cover":{"position":{"y":2}}}',
        '{"general":{"presetChosen":"onsiteChinesePreset","cover":{"size":{"w":3}}}}',
        "一",
      ]),
    ).toEqual([
      "---- Song",
      '{"general":{"presetChosen":"liveChinesePreset"}}',
      "一",
    ]);
  });

  it("drops content styling from deck and song lines: onsite font sizes do not fit the live layout", () => {
    expect(
      derive([
        '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"},"content":{"secondary":{"text":{"fontSize":30}}}}',
        "---- Song",
        '{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"},"content":{"main":{"text":{"fontSize":40}}}}',
        "Amazing grace",
      ]),
    ).toEqual([
      '{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"liveChinesePreset"}}',
      "---- Song",
      '{"general":{"useMainSectionSettings":false,"presetChosen":"liveEnglishPreset"}}',
      "Amazing grace",
    ]);
  });

  it("keeps only the preset of a slide override: slide sizes were tuned for the onsite layout", () => {
    expect(
      derive([
        "---- Song",
        "--- Chorus",
        '{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}',
        "主祢真伟大",
        "How awesome You are",
        '{"$scope":"slide","preset":"onsiteEnglishPreset","content":{"main":{"text":{"fontSize":42}}}}',
        "So we say",
      ]),
    ).toEqual([
      "---- Song",
      "--- Chorus",
      "主祢真伟大 How awesome You are",
      '{"$scope":"slide","preset":"liveEnglishPreset"}',
      "So we say",
    ]);
  });

  it("drops onsite-only metadata and @khen-allow, and keeps all other metadata", () => {
    // An acknowledgement belongs to the onsite layout it was reviewed for.
    expect(
      derive([
        "---- Song",
        "@author: Someone",
        "@khen-note: for everyone",
        "@khen-onsite-note: onsite only",
        "@khen-live-note: live only",
        "@khen-allow: TEXT_WRAP -- checked",
        "一",
      ]),
    ).toEqual([
      "---- Song",
      "@author: Someone",
      "@khen-note: for everyone",
      "@khen-live-note: live only",
      "一",
    ]);
  });

  it("puts titles on one line with single spaces", () => {
    expect(
      derive([
        "# 晨光\\n之歌   ## Song of\\nMorning   Light",
        "#   Plain   Title",
      ]),
    ).toEqual(["# 晨光之歌 ## Song ofMorning Light", "# Plain Title"]);
  });

  it("derives a live file that passes the service-file checks", () => {
    const onsite = readFileSync(
      path.join(__dirname, "fixtures/lyrics/service-onsite.txt"),
      "utf8",
    );
    const live = deriveLiveLyrics(onsite);

    const errors = validateLyricsDocument(parseLyrics(live), {
      serviceConventions: true,
    }).filter((diagnostic) => diagnostic.type === "error");

    expect(errors).toEqual([]);
    expect(live).toContain('"presetChosen":"liveEnglishPreset"');
    expect(live).toContain("清晨的光 照亮大地");
  });
});
