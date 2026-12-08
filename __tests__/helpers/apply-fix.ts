/**
 * Applies the `fix` text of ENGLISH_SONG_CHINESE_PRESET or of a
 * fontSuggestions entry to a lyrics text, word for word, the way an agent
 * that reads it would. Each instruction ends with the JSON line it names.
 * Throws when the text has no instruction this helper knows, or names a
 * line that is not unique without saying which, so a test notices when the
 * wording changes. Keeps the file's line endings.
 */
/** `the 2nd line "text"` or `"text"` in an instruction. */
const ANCHOR = String.raw`(?:the (\d+)(?:st|nd|rd|th) line )?"(.+?)"`;

/** The index of the line an anchor names; throws when it names no single line. */
function resolve(lines: string[], match: RegExpMatchArray): number {
  const [, occurrence, text] = match;
  const indices = lines.flatMap((line, index) =>
    line.trim() === text ? [index] : [],
  );
  if (occurrence === undefined && indices.length !== 1) {
    throw new Error(
      `The anchor "${text}" is ambiguous or missing: ${indices.length} lines have it.`,
    );
  }
  const index = indices[occurrence === undefined ? 0 : Number(occurrence) - 1];
  if (index === undefined) throw new Error(`No line ${occurrence} "${text}"`);
  return index;
}

const INSTRUCTIONS: Array<{
  pattern: RegExp;
  apply: (lines: string[], json: string, match: RegExpMatchArray) => string[];
}> = [
  {
    pattern: new RegExp(
      String.raw`Make the line directly below ${ANCHOR}(?: \(line \d+\))? this settings line, replacing the settings line there if there is one: $`,
    ),
    apply: (lines, json, match) => {
      const header = resolve(lines, match);
      const result = [...lines];
      if (result[header + 1]?.trim().startsWith("{")) {
        result[header + 1] = json;
      } else {
        result.splice(header + 1, 0, json);
      }
      return result;
    },
  },
  {
    pattern:
      /If the first line of the file is not a settings line, add this as its first line: $/,
    apply: (lines, json) =>
      lines[0]?.trim().startsWith("{") ? lines : [json, ...lines],
  },
  {
    pattern: /Replace the first line of the file with: $/,
    apply: (lines, json) => [json, ...lines.slice(1)],
  },
  {
    pattern: new RegExp(
      String.raw`Replace the slide override line directly above ${ANCHOR}(?: \(line \d+\))? with: $`,
    ),
    apply: (lines, json, match) => {
      const below = resolve(lines, match);
      if (below < 1 || !lines[below - 1].includes('"$scope":"slide"')) {
        throw new Error(`No slide override above "${match[2]}"`);
      }
      const result = [...lines];
      result[below - 1] = json;
      return result;
    },
  },
  {
    pattern: new RegExp(
      String.raw`Insert a new line directly above ${ANCHOR}(?: \(line \d+\))? \(skip this if the line directly above it is already this exact line\), and leave the song's settings line unchanged: $`,
    ),
    apply: (lines, json, match) => {
      const below = resolve(lines, match);
      if (below > 0 && lines[below - 1].trim() === json) return lines;
      const result = [...lines];
      result.splice(below, 0, json);
      return result;
    },
  },
];

/** The end of the JSON object that starts at `start`. */
function jsonEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (character === "\\") index++;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (character === "{") depth++;
    else if (character === "}" && --depth === 0) return index + 1;
  }
  throw new Error(`Unclosed JSON in: ${text.slice(start)}`);
}

export function applyFixText(lyrics: string, fix: string): string {
  const lineEnding = lyrics.includes("\r\n") ? "\r\n" : "\n";
  let lines = lyrics.split(/\r?\n/);
  let applied = 0;
  let rest = fix;
  for (let start = rest.indexOf("{"); start !== -1; start = rest.indexOf("{")) {
    const sentence = rest.slice(0, start);
    const end = jsonEnd(rest, start);
    const json = rest.slice(start, end);
    rest = rest.slice(end);
    const lastSentence = sentence.split(/(?<=\.) /).pop() ?? "";
    const instruction = INSTRUCTIONS.find(({ pattern }) =>
      pattern.test(lastSentence),
    );
    if (!instruction) {
      throw new Error(`Unknown instruction: ${lastSentence}`);
    }
    lines = instruction.apply(
      lines,
      json,
      lastSentence.match(instruction.pattern)!,
    );
    applied++;
  }
  if (applied === 0) throw new Error(`No instruction in: ${fix}`);
  return lines.join(lineEnding);
}
