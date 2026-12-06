/**
 * Applying a set of settings (a preset, or the preset an inline override
 * names) on top of the current settings, for the whole deck or one section.
 */
import {
  MAIN_SECTION_NAME,
  PPT_GENERATION_SETTINGS_META,
  SETTING_CATEGORY,
} from "@/lib/constant";
import {
  PptSettingsStateType,
  SectionSettingsKeyType,
  SectionSettingsType,
} from "@/lib/types";
import { deepCopy } from "@/lib/utils/general";
import {
  generateSectionSettingsFromFullSettings,
  getSectionSettingsInitialValue,
} from "./settings-generator";

const generateFullSettingsForMainApplication = ({
  newSettings,
  originalSettings,
  isPreserveUseDifferentSetting = false,
  isPreserveExistingSectionSetting = true,
}: {
  newSettings: PptSettingsStateType;
  originalSettings: PptSettingsStateType;
  isPreserveUseDifferentSetting: boolean;
  isPreserveExistingSectionSetting: boolean;
}) => {
  let settingsToUse = newSettings;
  // 1. Preserve filename
  settingsToUse[SETTING_CATEGORY.FILE].filename =
    originalSettings.file.filename;

  // 2. Preserve / Reset section settings
  if (isPreserveExistingSectionSetting) {
    // preserve section values
    settingsToUse[SETTING_CATEGORY.SECTION] = {
      ...originalSettings[SETTING_CATEGORY.SECTION],
    };
  }

  if (
    !isPreserveExistingSectionSetting &&
    originalSettings[SETTING_CATEGORY.SECTION] !== undefined
  ) {
    // reset section values if section settings exist
    const sectionInitialValue = getSectionSettingsInitialValue({
      settings: PPT_GENERATION_SETTINGS_META,
    });
    const sectionSettings = originalSettings[SETTING_CATEGORY.SECTION] as {
      [key in SectionSettingsKeyType]: SectionSettingsType;
    };

    Object.entries(sectionSettings).forEach(([key, value]) => {
      settingsToUse[SETTING_CATEGORY.SECTION] = {
        ...settingsToUse[SETTING_CATEGORY.SECTION],
        [key]: sectionInitialValue,
      };
    });
  }

  // 3. Preserve use different setting
  if (isPreserveUseDifferentSetting) {
    settingsToUse[SETTING_CATEGORY.GENERAL].useDifferentSettingForEachSection =
      originalSettings.general.useDifferentSettingForEachSection;
  }

  return settingsToUse;
};

const generateFullSettingsForSectionApplication = ({
  newSettings,
  originalSettings,
  targetSectionName,
}: {
  newSettings: PptSettingsStateType;
  originalSettings: PptSettingsStateType;
  targetSectionName: SectionSettingsKeyType;
}) => {
  const sectionSettings = generateSectionSettingsFromFullSettings(newSettings);

  const outputSettings = originalSettings;
  outputSettings[SETTING_CATEGORY.SECTION] = {
    ...originalSettings[SETTING_CATEGORY.SECTION],
    [targetSectionName as SectionSettingsKeyType]: sectionSettings,
  };

  return outputSettings;
};

/**
 * The full settings (main and section) after applying `newSettings` to the
 * main settings or, with `isApplyToSection`, to the section
 * `targetSectionName`. Used by the presets menu and by inline overrides that
 * name a preset (`mergeOverwritesWithSettings`). `originalSettings` is not
 * changed.
 */
export const generateFullSettings = ({
  newSettings,
  originalSettings,
  isApplyToSection = false,
  isPreserveUseDifferentSetting = false,
  isPreserveExistingSectionSetting = true,
  targetSectionName,
}: {
  newSettings: PptSettingsStateType;
  originalSettings: PptSettingsStateType;
  isApplyToSection: boolean;
  isPreserveUseDifferentSetting: boolean;
  isPreserveExistingSectionSetting: boolean;
  targetSectionName: string;
}): PptSettingsStateType => {
  const originalSettingsCopy = deepCopy(originalSettings);
  if (isApplyToSection && targetSectionName !== MAIN_SECTION_NAME) {
    const resultSettings = generateFullSettingsForSectionApplication({
      newSettings,
      originalSettings: originalSettingsCopy,
      targetSectionName: targetSectionName as SectionSettingsKeyType,
    });
    return resultSettings;
  }

  const settingsToUse = generateFullSettingsForMainApplication({
    newSettings,
    originalSettings: originalSettingsCopy,
    isPreserveExistingSectionSetting,
    isPreserveUseDifferentSetting,
  });

  return settingsToUse;
};
