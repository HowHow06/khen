import {
  convertToSimplified,
  convertToTraditional,
} from "@/lib/utils/character-converter";
import { getPinyin } from "@/lib/utils/pinyin";

describe("convertToSimplified", () => {
  it.each(["么", "多 么", "什 么", "干么", "么么", "多么", "为什么"])(
    "keeps 么 in already simplified text: %s",
    (text) => {
      expect(convertToSimplified(text)).toBe(text);
    },
  );

  it.each([
    ["多 麼", "多 么"],
    ["這麼 甚麼", "这么 甚么"],
    ["讚美主 多么 奇異恩典", "赞美主 多么 奇异恩典"],
    ["計畫\n多 么\n罣慮", "计划\n多 么\n挂虑"],
  ])("converts the text around it: %s", (text, expected) => {
    expect(convertToSimplified(text)).toBe(expected);
  });

  it("does not turn a real 幺 into 么", () => {
    expect(convertToSimplified("老幺")).toBe("老幺");
  });
});

describe("convertToTraditional", () => {
  it("converts 么 to 麼", () => {
    expect(convertToTraditional("多 么")).toBe("多 麼");
  });
});

describe("getPinyin", () => {
  it.each(["多 么", "多么", "多 麼", "多麼"])("reads %s as duo me", (text) => {
    expect(getPinyin({ text, hasTone: false }).split(/\s+/)).toEqual([
      "duo",
      "me",
    ]);
  });
});
