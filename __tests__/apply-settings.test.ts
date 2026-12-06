import {
  MAIN_SECTION_NAME,
  PPT_GENERATION_SETTINGS_META,
} from "@/lib/constant";
import { PptSettingsStateType } from "@/lib/types";
import { deepCopy } from "@/lib/utils/general";
import { generateFullSettings } from "@/lib/utils/ppt-generator/apply-settings";
import {
  combineWithDefaultSettings,
  generatePptSettingsInitialState,
  generateSectionSettingsFromFullSettings,
  getPreset,
} from "@/lib/utils/ppt-generator/settings-generator";

/** The settings that presets, and inline presetChosen overrides, are applied to. */
const currentSettings = (): PptSettingsStateType => {
  const settings = generatePptSettingsInitialState(
    PPT_GENERATION_SETTINGS_META,
  );
  settings.file.filename = "Sunday service";
  settings.general.useDifferentSettingForEachSection = true;
  settings.section = {
    "section-1": generateSectionSettingsFromFullSettings(
      combineWithDefaultSettings(getPreset("liveChinesePreset")!),
    ),
  };
  return settings;
};

const preset = () =>
  combineWithDefaultSettings(getPreset("liveEnglishPreset")!);

describe("generateFullSettings (applying a preset)", () => {
  it("applies the preset to the main settings and keeps the filename and section settings", () => {
    const original = currentSettings();
    const before = deepCopy(original);

    const result = generateFullSettings({
      newSettings: preset(),
      originalSettings: original,
      isApplyToSection: false,
      isPreserveUseDifferentSetting: true,
      isPreserveExistingSectionSetting: true,
      targetSectionName: MAIN_SECTION_NAME,
    });

    expect(result.general.presetChosen).toBe("liveEnglishPreset");
    expect(result.file.filename).toBe("Sunday service");
    expect(result.general.useDifferentSettingForEachSection).toBe(true);
    expect(result.section).toEqual(original.section);
    expect(original).toEqual(before);
  });

  it("drops useDifferentSettingForEachSection when not asked to keep it", () => {
    const result = generateFullSettings({
      newSettings: preset(),
      originalSettings: currentSettings(),
      isApplyToSection: false,
      isPreserveUseDifferentSetting: false,
      isPreserveExistingSectionSetting: true,
      targetSectionName: MAIN_SECTION_NAME,
    });

    expect(result.general.useDifferentSettingForEachSection).toBe(
      preset().general.useDifferentSettingForEachSection,
    );
  });

  it("applies the preset to one section only, leaving the main settings alone", () => {
    const original = currentSettings();

    const result = generateFullSettings({
      newSettings: preset(),
      originalSettings: original,
      isApplyToSection: true,
      isPreserveUseDifferentSetting: true,
      isPreserveExistingSectionSetting: true,
      targetSectionName: "section-2",
    });

    expect(result.general).toEqual(original.general);
    expect(result.section?.["section-1"]).toEqual(
      original.section?.["section-1"],
    );
    expect(result.section?.["section-2"]?.general.presetChosen).toBe(
      "liveEnglishPreset",
    );
  });
});
