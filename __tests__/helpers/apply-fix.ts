/**
 * Applies the `fix` text of ENGLISH_SONG_CHINESE_PRESET or of a
 * fontSuggestions entry to a lyrics text, word for word, the way an agent
 * that reads it would. Each instruction ends with the JSON line it names.
 * Throws when the text has no instruction this helper knows, so a test
 * notices when the wording changes.
 */
const INSTRUCTIONS: Array<{
  pattern: RegExp;
  apply: (lines: string[], json: string, match: RegExpMatchArray) => string[];
}> = [
  {
    pattern:
      /Make the line directly below "(.+?)"(?: \(line \d+\))? this settings line, replacing the settings line there if there is one: $/,
    apply: (lines, json, match) => {
      const header = lines.indexOf(match[1]);
      if (header === -1) throw new Error(`No line "${match[1]}"`);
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
    pattern:
      /Replace the slide override line directly above "(.+?)"(?: \(line \d+\))? with: $/,
    apply: (lines, json, match) => {
      const below = lines.indexOf(match[1]);
      if (below < 1 || !lines[below - 1].includes('"$scope":"slide"')) {
        throw new Error(`No slide override above "${match[1]}"`);
      }
      const result = [...lines];
      result[below - 1] = json;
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
  let lines = lyrics.split("\n");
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
  return lines.join("\n");
}
