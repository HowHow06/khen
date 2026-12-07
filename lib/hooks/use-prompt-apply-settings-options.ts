import { useOptionsDialog } from "@/components/context/OptionsDialogContext";
import { MAIN_SECTION_NAME, PPT_GENERATION_SETTINGS_META } from "../constant";
import { DIALOG_RESULT } from "../constant/general";

/**
 * Asks where a preset goes (main settings or the current section) and whether
 * it may change "use different settings for each section".
 */
const usePromptApplySettingsOptions = () => {
  const { showOptionsDialog } = useOptionsDialog();
  const promptToGetApplySettingsOptions = async ({
    hasSectionSettings,
    currentSectionName,
  }: {
    hasSectionSettings: boolean;
    currentSectionName: string;
  }) => {
    let isApplyToSection = false;
    let isPreserveUseDifferentSetting = true;

    if (hasSectionSettings && currentSectionName !== MAIN_SECTION_NAME) {
      const result = await showOptionsDialog("Apply settings to:", {
        optionItems: [
          {
            text: "Main Section",
            value: "main-section",
          },
          {
            text: `Current Section`,
            value: "current-section",
          },
        ],
      });
      if (result === DIALOG_RESULT.CANCEL) {
        return;
      }
      isApplyToSection = result === "current-section";
    }

    if (
      hasSectionSettings &&
      (currentSectionName === MAIN_SECTION_NAME || !isApplyToSection)
    ) {
      const result = await showOptionsDialog(
        `Override the value of "${PPT_GENERATION_SETTINGS_META.general.useDifferentSettingForEachSection.fieldDisplayName}" field?`,
        {
          optionItems: [
            {
              text: "Yes",
              value: "yes",
            },
            {
              text: `No`,
              value: "no",
              variant: "default",
            },
          ],
        },
      );
      if (result === DIALOG_RESULT.CANCEL) {
        return;
      }
      isPreserveUseDifferentSetting = result === "no";
    }

    return {
      isApplyToSection,
      isPreserveUseDifferentSetting,
    };
  };

  return {
    promptToGetApplySettingsOptions,
  };
};

export default usePromptApplySettingsOptions;
