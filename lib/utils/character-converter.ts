import * as OpenCC from "opencc-js";

const customTraditionalToSimplifiedDict: [string, string][] = [
  ["罣虑", "挂虑"],
  ["擡", "抬"],
  ["計畫", "计划"]
];

export function convertToSimplified(text: string) {
  const converter = OpenCC.Converter({ from: "tw", to: "cn" });
  // OpenCC reads a lone 么 as the Traditional form of 幺 (yāo), but in lyrics it
  // is the Simplified 麼 (me), so only the text around it is converted.
  const convertedText = text.split("么").map(converter).join("么");
  const customConverter = OpenCC.CustomConverter(
    customTraditionalToSimplifiedDict,
  );
  return customConverter(convertedText);
}

export function convertToTraditional(text: string) {
  const converter = OpenCC.Converter({ from: "cn", to: "tw" });
  const convertedText = converter(text);
  return convertedText;
}
