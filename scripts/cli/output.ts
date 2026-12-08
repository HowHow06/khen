export function shouldPrintReportToStdout(reportPath: string | undefined) {
  return !reportPath;
}

/**
 * Why `name` cannot be the PPTX file name, or undefined when it can. The
 * name is used literally inside the output folder, so it must be one plain
 * file name: not empty, no folder part, not `.` or `..`, no control
 * characters. Spaces, dots inside, brackets and any script are fine.
 */
export function pptxFilenameProblem(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") return "the name is empty.";
  if (/[/\\]/.test(name)) {
    return 'a file name cannot contain "/" or "\\". Put the folder in --output.';
  }
  if (trimmed === "." || trimmed === "..") {
    return '"." and ".." are not file names.';
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    return "the name contains a control character (such as a tab or a line break).";
  }
  return undefined;
}
