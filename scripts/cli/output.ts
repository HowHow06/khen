export function shouldPrintReportToStdout(reportPath: string | undefined) {
  return !reportPath;
}

const PATH_SEPARATOR = /[/\\]/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Why `name` cannot be the PPTX file name, or undefined when it can. The
 * name is used literally inside the output folder, so it must be one plain
 * file name: not empty, no folder part, not `.` or `..`, no control
 * characters. Spaces, dots inside, brackets and any script are fine. The
 * checks hold for the name as it is written: without a `.pptx` ending
 * (`parsePptFilename` takes it off) and trimmed.
 */
export function pptxFilenameProblem(name: string): string | undefined {
  if (name.trim() === "") return "the name is empty.";
  if (PATH_SEPARATOR.test(name)) {
    return 'a file name cannot contain "/" or "\\". Put the folder in --output.';
  }
  if (CONTROL_CHARACTER.test(name)) {
    return "the name contains a control character (such as a tab or a line break).";
  }
  // As parsePptFilename in lib/utils/ppt-generator/settings-utils.ts.
  const written = name.replace(/\.pptx$/i, "").trim();
  if (written === "") {
    return 'the name is empty once the ".pptx" ending is taken off.';
  }
  if (written === "." || written === "..") {
    return '"." and ".." are not file names.';
  }
  return undefined;
}

/**
 * Why a `batch` variant name cannot be appended to the PPTX and preview file
 * names (`<name>-<variant>.pptx`), or undefined when it can: the same rule as
 * for a file name.
 */
export function variantNameProblem(name: string): string | undefined {
  const quoted = JSON.stringify(name);
  if (name.trim() === "") return "the name is empty.";
  if (PATH_SEPARATOR.test(name)) {
    return `the name ${quoted} cannot contain "/" or "\\".`;
  }
  if (CONTROL_CHARACTER.test(name)) {
    return `the name ${quoted} contains a control character (such as a tab or a line break).`;
  }
  if (name.trim() === "." || name.trim() === "..") {
    return `the name ${quoted} is not allowed: "." and ".." are not names.`;
  }
  return undefined;
}
