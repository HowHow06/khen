"use client";
import { PPT_GENERATION_SETTINGS_META } from "@/lib/constant";
import { DIALOG_RESULT } from "@/lib/constant/general";
import useAutoOutputOverwrite from "@/lib/hooks/use-auto-output-overwrite";
import { useLocalStoragePersistence } from "@/lib/hooks/use-local-storage-persistence";
import { useLyricDiagnostics } from "@/lib/hooks/use-lyric-diagnostics";
import useMemoizedSettingsValues from "@/lib/hooks/use-memoized-settings-values";
import usePptSettingsDynamicTextboxCount from "@/lib/hooks/use-ppt-settings-dynamic-textbox-count";
import usePptSettingsSections from "@/lib/hooks/use-ppt-settings-sections";
import { removeLinesNotRendered } from "@/lib/lyrics/parse";
import { settingsSchema } from "@/lib/schemas";
import { PptSettingsStateType, SelectionItemsType } from "@/lib/types";
import { toNormalCase, traverseAndCollect } from "@/lib/utils/general";
import {
  LyricWarning,
  getLyricsSummary,
} from "@/lib/utils/ppt-generator/lyric-validation";
import { generatePpt } from "@/lib/utils/ppt-generator/ppt-generation";
import {
  combineWithDefaultSettings,
  generatePptSettingsInitialState,
  getPreset,
} from "@/lib/utils/ppt-generator/settings-generator";
import { stripSlideOverridesFromLyrics } from "@/lib/utils/ppt-generator/slide-overwrite";
import { zodResolver } from "@hookform/resolvers/zod";
import React, {
  Dispatch,
  ReactNode,
  SetStateAction,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  FieldError,
  FieldErrors,
  UseFormReturn,
  useForm,
} from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Form } from "../ui/form";
import { useAlertDialog } from "./AlertDialogContext";
import { useLineToSlideMapperContext } from "./LineToSlideMapperContext";

type LyricsSummary = {
  lineCount: number;
  songCount: number;
  subsectionCount: number;
  hasCover: boolean;
  estimatedSlides: number;
};

type PptGeneratorFormContextType = {
  mainText: string;
  secondaryText: string;
  setMainText: (text: string) => void;
  setSecondaryText: (text: string) => void;
  form: UseFormReturn<z.infer<typeof settingsSchema>>;
  settingsValues: PptSettingsStateType;
  sectionItems: SelectionItemsType;
  currentSection: string;
  setCurrentSection: Dispatch<SetStateAction<string>>;
  submit: () => void;
  // UX improvements
  lyricsSummary: LyricsSummary;
  /** Lyric errors and warnings to list under each editor, checked after typing pauses. */
  mainLyricDiagnostics: LyricWarning[];
  secondaryLyricDiagnostics: LyricWarning[];
  /** False while the editor's text has changed since its list was computed. */
  isMainLyricDiagnosticsCurrent: boolean;
  isSecondaryLyricDiagnosticsCurrent: boolean;
  clearSavedSession: () => void;
  saveLastPreset: (presetName: string) => void;
  getLastPreset: () => string | null;
  // Overflow detection
  overflowWarnings: LyricWarning[];
  overflowSlideIndices: Set<number>;
  setOverflowWarnings: (warnings: LyricWarning[]) => void;
  setOverflowSlideIndices: (indices: Set<number>) => void;
  // Separated overflow warnings by content type
  mainOverflowWarnings: LyricWarning[];
  secondaryOverflowWarnings: LyricWarning[];
};

const PptGeneratorFormContext = createContext<
  PptGeneratorFormContextType | undefined
>(undefined);

let defaultSettingsValue = generatePptSettingsInitialState(
  PPT_GENERATION_SETTINGS_META,
);

if (process.env.NEXT_PUBLIC_DEFAULT_PPT_SETTING) {
  const preset = getPreset(process.env.NEXT_PUBLIC_DEFAULT_PPT_SETTING);
  if (preset) {
    defaultSettingsValue = combineWithDefaultSettings(preset);
  }
}

type PptGeneratorFormProviderProps = {
  children: ReactNode;
};

export const PptGeneratorFormProvider: React.FC<
  PptGeneratorFormProviderProps
> = ({ children }) => {
  const [mainText, setMainText] = useState("");
  const [secondaryText, setSecondaryText] = useState("");
  const { showDialog } = useAlertDialog();
  const { lineMapper, clearMappings } = useLineToSlideMapperContext();
  const form = useForm<z.infer<typeof settingsSchema>>({
    resolver: zodResolver(settingsSchema),
    defaultValues: defaultSettingsValue,
  });
  // form.watch will make this component rerender on value change
  const settingsValues = useMemoizedSettingsValues({
    newSettingsValues: form.watch() as PptSettingsStateType,
  });
  const { sectionItems, currentSection, setCurrentSection } =
    usePptSettingsSections({
      mainText,
      settingsValues,
      formReset: form.reset,
    });
  usePptSettingsDynamicTextboxCount({ settingsValues, formReset: form.reset });
  useAutoOutputOverwrite({ settingsValues, mainText, setMainText });

  // Session persistence
  const {
    clearSavedData: clearSavedSession,
    saveLastPreset,
    getLastPreset,
  } = useLocalStoragePersistence({
    mainText,
    secondaryText,
    settingsValues,
    setMainText,
    setSecondaryText,
    formReset: form.reset,
  });

  // Lyrics summary (memoized for performance)
  const lyricsSummary = useMemo(() => getLyricsSummary(mainText), [mainText]);

  const {
    general: { ignoreSubcontent, useDifferentSettingForEachSection },
  } = settingsValues;
  // Ignored secondary lyrics are never paired with the main lyrics. With
  // auto-generated pinyin the check stays on: generation uses whatever the
  // secondary editor holds, and useLyricDiagnostics compares the two texts
  // only after the pinyin has caught up.
  const checkSecondaryAlignment = !(
    ignoreSubcontent && !useDifferentSettingForEachSection
  );
  const {
    main: mainLyricDiagnostics,
    secondary: secondaryLyricDiagnostics,
    isMainCurrent: isMainLyricDiagnosticsCurrent,
    isSecondaryCurrent: isSecondaryLyricDiagnosticsCurrent,
  } = useLyricDiagnostics({
    mainText,
    secondaryText,
    checkSecondary: checkSecondaryAlignment,
  });

  // Overflow detection state (set by HiddenOverflowDetector in PptGeneratorContent)
  const [overflowWarnings, setOverflowWarnings] = useState<LyricWarning[]>([]);
  const [overflowSlideIndices, setOverflowSlideIndices] = useState<Set<number>>(
    new Set(),
  );

  // Separated overflow warnings by content type (computed from overflowWarnings)
  const mainOverflowWarnings = useMemo(
    () =>
      overflowWarnings.filter(
        (w) => w.contentType === "main" || !w.contentType,
      ),
    [overflowWarnings],
  );
  const secondaryOverflowWarnings = useMemo(
    () => overflowWarnings.filter((w) => w.contentType === "secondary"),
    [overflowWarnings],
  );

  const onSubmit = useCallback(
    async (values: z.infer<typeof settingsSchema>) => {
      const submittedValues = values as PptSettingsStateType;
      const {
        general: { ignoreSubcontent, useDifferentSettingForEachSection },
      } = submittedValues;
      const primaryLinesArray = stripSlideOverridesFromLyrics(
        removeLinesNotRendered(mainText),
      ).split("\n");
      const secondaryLinesArray = stripSlideOverridesFromLyrics(
        removeLinesNotRendered(secondaryText),
      ).split("\n");
      const shouldIgnoreSubcontent =
        ignoreSubcontent && !useDifferentSettingForEachSection;

      if (
        !shouldIgnoreSubcontent &&
        primaryLinesArray.length !== secondaryLinesArray.length
      ) {
        const result = await showDialog("Are you sure?", {
          description: `There are ${primaryLinesArray.length} line(s) in the main lyrics, but there is only ${secondaryLinesArray.length} line(s) in the secondary lyrics, is this the desired behavior?`,
        });
        if (result === DIALOG_RESULT.CANCEL) {
          return;
        }
      }

      if (process.env.NODE_ENV === "development") {
        console.log("Submitted Value:", {
          submittedValues,
          mainText,
          secondaryText,
        });
      }

      clearMappings();
      generatePpt({
        settingValues: submittedValues,
        primaryLyric: mainText || "",
        secondaryLyric: secondaryText,
        lineMapper,
      });
    },
    [mainText, secondaryText, showDialog, clearMappings, lineMapper],
  );

  const onInvalidSubmit = useCallback(
    (errorsObject: FieldErrors<PptSettingsStateType>) => {
      if (process.env.NODE_ENV === "development") {
        console.log("Errors:", errorsObject);
      }
      const errors = traverseAndCollect<FieldError, true>(
        errorsObject,
        "message",
        {
          getParentObject: true,
          getPath: true,
        },
      );

      errors.forEach((error) => {
        const pathArray = error.path.split(".");
        const category = pathArray[0];
        const fieldName = pathArray[pathArray.length - 1];

        toast.error(`Error in ${category} section.`, {
          description: `${toNormalCase(fieldName)}: ${error.message}`,
          duration: 10 * 1000,
          closeButton: true,
          // action: { // TODO: focus on the field with error when button is clicked (khen-56)
          //   label: "Goto",
          //   onClick: () => {
          //   },
          // },
        });
      });
    },
    [],
  );

  const submit = useCallback(() => {
    form.handleSubmit(onSubmit, onInvalidSubmit)();
  }, [form, onSubmit, onInvalidSubmit]);

  return (
    <PptGeneratorFormContext.Provider
      value={{
        mainText,
        secondaryText,
        setMainText,
        setSecondaryText,
        form,
        settingsValues,
        sectionItems,
        currentSection,
        setCurrentSection,
        submit,
        // UX improvements
        lyricsSummary,
        mainLyricDiagnostics,
        secondaryLyricDiagnostics,
        isMainLyricDiagnosticsCurrent,
        isSecondaryLyricDiagnosticsCurrent,
        clearSavedSession,
        saveLastPreset,
        getLastPreset,
        // Overflow detection
        overflowWarnings,
        overflowSlideIndices,
        setOverflowWarnings,
        setOverflowSlideIndices,
        mainOverflowWarnings,
        secondaryOverflowWarnings,
      }}
    >
      <Form {...form}>
        <form onSubmit={submit} className="space-y-8">
          {children}
        </form>
      </Form>
    </PptGeneratorFormContext.Provider>
  );
};

export const usePptGeneratorFormContext = (): PptGeneratorFormContextType => {
  const context = useContext(PptGeneratorFormContext);
  if (context === undefined) {
    throw new Error(
      "usePptGeneratorFormContext must be used within a PptGeneratorFormProvider",
    );
  }
  return context;
};
