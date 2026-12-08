# CLI PPT Generator Guide

This guide explains how AI agents and humans use the Khen PPT CLI to check lyrics, generate preview grids, and create PowerPoint files without opening the web app.

The entry point is `scripts/khen-ppt.ts`. Run it in one of these ways:

```bash
# from the repository root
npx tsx scripts/khen-ppt.ts <command> [options]
npm run --silent khen-ppt -- <command> [options]

# from any directory; file arguments are resolved against the current directory
node /path/to/khen/bin/khen-ppt.mjs <command> [options]
```

Use `--silent` with `npm run` when you parse stdout: without it npm prints its own banner before the JSON.

Maintainers changing the CLI code should read [scripts/AGENTS.md](../scripts/AGENTS.md).

## Prerequisites

- Node.js `>=20.9.0`
- Project dependencies installed with `npm install`
- Playwright Chromium for `analyze`, `generate` and `batch` (text-wrap detection and preview grids). `check` and `derive-live` do not start a browser.

```bash
node --version
npm install
npx playwright install chromium
```

If `npx tsx` fails with `listen EPERM` inside an agent sandbox, rerun with the sandbox permission needed for `tsx`. That error is the sandbox blocking the runner, not the PPT CLI failing.

The examples below run from the repository root, use the fixtures in `__tests__/fixtures/`, and write outputs under `/tmp/khen`.

## Commands

| Command           | What it does                                                                                  | Browser |
| ----------------- | --------------------------------------------------------------------------------------------- | ------- |
| `check`           | Validates the lyric files and options. Lays out no slides.                                    | No      |
| `analyze`         | Lays out the slides, detects text wrapping, optionally renders a preview grid. Writes no PPTX. | Yes     |
| `generate`        | Runs `analyze`, then writes the PPTX only if the report is ok.                                 | Yes     |
| `batch`           | Runs `generate` once per `--variant` on the same lyrics.                                       | Yes     |
| `derive-live`     | Turns an onsite lyrics file into a live lyrics baseline.                                       | No      |
| `presets`         | Lists preset IDs, display names and aliases.                                                   | No      |
| `override-schema` | Prints the inline JSON override schema.                                                        | No      |

If the first argument is not a command name, the CLI runs `generate`.

### `check`

Fast validation of the main file, the secondary file (or auto pinyin), inline overrides, and `--section-preset` selectors. Use it after every edit to a lyrics file.

```bash
npx tsx scripts/khen-ppt.ts check \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --strict
```

The report has `rendered: false`, `slideCount: 0` and empty `slideIndices`, because no slides are laid out.

### `analyze`

Builds the same slide model used for generation, checks every slide for wrapped text, and can render a preview grid. It does not write a PPTX. If the input has errors, it stops before laying out slides and reports `rendered: false`.

```bash
npx tsx scripts/khen-ppt.ts analyze \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --preview-grid /tmp/khen/onsite-preview.png \
  --report /tmp/khen/onsite-report.json
```

### `generate`

Runs the same analysis and writes the PPTX last, only when the report is ok (no errors, and no unacknowledged warnings when `--fail-on-warning` is set). A blocked run writes no PPTX, and `outputs.pptx` is absent from its report. A PPTX that an earlier run wrote to the same path is left untouched, so trust `outputs.pptx`, not the contents of the output folder.

```bash
npx tsx scripts/khen-ppt.ts generate \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --output /tmp/khen \
  --filename "20240101 PNW" \
  --report /tmp/khen/generate-report.json
```

This writes `/tmp/khen/20240101 PNW.pptx`: the file is named exactly `<--filename>.pptx` (a `.pptx` ending in the value is not doubled: `--filename deck.pptx` writes `deck.pptx`). The file name prefix and suffix settings, such as the `(live)` suffix of the live presets, apply only to downloads from the web app. Without `--filename` the name is the deck settings line's `file.filename`, or `Sample Presentation`. The report's `outputs.pptx` is the path written.

The name must be one plain file name: spaces, dots inside the name (`20261108_pnw_onsite.v2`), brackets and Chinese characters are fine. A `--filename` that is empty or only spaces, contains `/` or `\`, is `.` or `..` (also once a `.pptx` ending is taken off, so `.pptx` and `..pptx` are rejected), contains a control character (a tab or a line break), or is longer than 200 bytes in UTF-8 (a Chinese character is 3 bytes; with `batch`, counting `-<variant>`) stops the CLI before anything is read, with `Invalid --filename "...": <reason>` on stderr and exit code `1`; put the folder in `--output`. The same rule applies to a non-empty `file.filename` in the deck settings line, which is then the error `INLINE_OVERRIDE_VALUE_INVALID` on that line (`check`, `analyze` and `generate` alike; `""` still means the default name). When the deck line's name with a `batch` variant appended is over 200 bytes, `generate` stops with an error before the analysis.

### `batch`

Generates multiple PPTX variants from the same lyrics. Each `--variant` is `name=preset`. The `name` is appended to the output filename and the preview grid path. Because of that the `name` follows the `--filename` rule (not empty, no `/` or `\`, not `.` or `..`, no control characters); otherwise the CLI stops with `Invalid --variant "...": <reason>` and exit code `1`.

```bash
npx tsx scripts/khen-ppt.ts batch \
  --main __tests__/fixtures/cli/live-input.txt \
  --auto-pinyin \
  --variant onsite=onsite-chinese \
  --variant live=live-chinese \
  --output /tmp/khen \
  --filename sunday-songs \
  --preview-grid /tmp/khen/batch-preview.png \
  --report /tmp/khen/batch-report.json
```

This writes `sunday-songs-onsite.pptx`, `sunday-songs-live.pptx`, `batch-preview-onsite.png` and `batch-preview-live.png`. Without `--filename` the variant name is appended to the name `generate` would use, for example `Sample Presentation-live.pptx`.

The report file contains an array with one full report per variant. With `--report` or `--summary`, `batch` prints an array of short summaries, one per variant; otherwise it prints the array of full reports.

`batch` is for one lyrics file that does not name its own preset. A service file whose first line sets `presetChosen` keeps that preset for every variant, and each variant reports `PRESET_OVERRIDDEN_BY_FILE`. For onsite and live decks of a service, run `generate` once per file pair.

All variants read the same file. Deck and song JSON in that file (for example `"presetChosen":"onsiteChinesePreset"` on the first line) apply to every variant and take precedence over the variant's preset. For onsite and live decks of a service file that carries its own settings, run `derive-live` and generate each file separately.

### `derive-live`

Derives a live lyrics baseline from an onsite file. Adjacent lyric lines are joined when the result stays short (20 characters for mostly-Chinese lines, 50 otherwise), onsite preset IDs in JSON are translated to live ones, `cover` and `content` settings (font sizes and other text styling tuned for onsite) and literal `\n` title breaks are dropped, a slide override keeps only its `preset` (translated to the live preset) and drops every other setting in it, including sizes, positions and colours, because it was tuned for the onsite slide and its lines may be joined; a slide override without `preset` is removed, and `@khen-onsite-*` and `@khen-allow` lines are removed. An `@khen-allow` accepts a warning for the layout it was reviewed against, so the live file starts without any; review the live deck and add its own. Blank lines are dropped.

```bash
npx tsx scripts/khen-ppt.ts derive-live \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --out /tmp/khen/service-live.txt
```

Without `--out` the live text is printed to stdout. Review the result and run `check` / `analyze` on it with a live preset:

```bash
npx tsx scripts/khen-ppt.ts check \
  --main /tmp/khen/service-live.txt \
  --preset "Default Live Chinese" \
  --auto-pinyin \
  --strict
```

### `presets`

```bash
npx tsx scripts/khen-ppt.ts presets
```

Use this to resolve a human preset name such as `Default Onsite Chinese` or an alias such as `onsite-chinese`.

### `override-schema`

Prints the inline JSON override schema. By default the output is a simplified summary with field names, value types, and examples.

```bash
npx tsx scripts/khen-ppt.ts override-schema
```

Write it to a file, or add `--detail` for full field metadata (display names, default values, ranges, enums, and pattern constraints):

```bash
npx tsx scripts/khen-ppt.ts override-schema \
  --report /tmp/khen/inline-override-schema.json

npx tsx scripts/khen-ppt.ts override-schema --detail \
  --report /tmp/khen/inline-override-schema-detail.json
```

## Options

| Option                | Applies To                              | What It Does                                                                                                              |
| --------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--main`, `-m`        | `check`, `analyze`, `generate`, `batch`, `derive-live` | Required path to the primary lyrics file.                                                                  |
| `--secondary`, `-s`   | `check`, `analyze`, `generate`, `batch` | Secondary lyrics file, usually pinyin or translation. Must mirror the main file (see [Secondary Lyrics File](#secondary-lyrics-file)). |
| `--auto-pinyin`, `-y` | `check`, `analyze`, `generate`, `batch` | Generates secondary pinyin from the primary lyrics. Use for Mandarin songs when no secondary file is supplied.             |
| `--preset`            | `check`, `analyze`, `generate`          | Preset for the whole deck. Accepts display names, IDs, or aliases.                                                        |
| `--section-preset`    | `check`, `analyze`, `generate`, `batch` | Preset for one song. Format: `2=Default Onsite English` or `Song Name=onsite-english`. May be repeated.                    |
| `--variant`           | `batch`                                 | Adds one generated variant. Format: `onsite=onsite-chinese`. May be repeated.                                             |
| `--output`, `-o`      | `generate`, `batch`                     | Output directory for PPTX files. Created automatically. Default: current directory.                                      |
| `--filename`, `-f`    | `generate`, `batch`                     | Output filename without extension; no preset suffix is added. No `/`, `\`, control characters, `.`/`..` or blank name.    |
| `--out`               | `derive-live`                           | File to write the live lyrics to. Default: stdout.                                                                        |
| `--preview-grid`      | `analyze`, `generate`, `batch`          | Writes a PNG contact sheet of all slides. Parent directories are created.                                                 |
| `--preview-slides`    | `analyze`, `generate`                   | With `--preview-grid`: the PNG shows only these slides, 960px wide (twice the grid size), two per row. Format: `3,7-9`; numbers are the `slide` numbers of warnings. A slide the deck does not have stops the run (exit `1`) before text is measured. Not with `batch`, whose variants number their slides differently. |
| `--report`            | `check`, `analyze`, `generate`, `batch`, `override-schema` | Writes the full JSON report to this file. Parent directories are created.                               |
| `--summary`           | `check`, `analyze`, `generate`          | Prints the short summary instead of the full report when `--report` is not set.                                           |
| `--strict`            | `check`, `analyze`, `generate`, `batch` | Also enforces the [service-file conventions](#service-file-conventions---strict).                                         |
| `--fail-on-warning`   | `check`, `analyze`, `generate`, `batch` | Treats unacknowledged warnings as blocking: the report is not ok, no PPTX is written, exit code `2`.                      |
| `--detail`            | `override-schema`                       | Full field metadata instead of the simplified schema.                                                                     |
| `--json`              | -                                       | Accepted for compatibility. It has no effect: the full report is printed whenever `--report` is not set.                  |
| `--help`, `-h`        | all                                     | Prints command help.                                                                                                      |

## Output And Exit Codes

For `check`, `analyze` and `generate`:

- Without `--report`, the full report is printed to stdout (or the summary with `--summary`).
- With `--report`, the full report goes to the file and the short summary is printed to stdout.

Exit codes:

| Code | Meaning                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| `0`  | The report is ok. Warnings may still be present unless `--fail-on-warning` is set.                          |
| `1`  | The report has errors, or the command itself failed (unknown option, unknown preset, missing file). In the second case the message is on stderr and no report is written. |
| `2`  | No errors, but unacknowledged warnings with `--fail-on-warning`.                                            |

Summary printed by the `analyze` example above:

```json
{
  "ok": true,
  "rendered": true,
  "slideCount": 26,
  "songs": [
    { "index": 1, "name": "晨光之歌 Song of Morning Light", "preset": "onsiteChinesePreset", "slides": "1-9" },
    { "index": 2, "name": "平安的河 River of Peace", "preset": "onsiteChinesePreset", "slides": "10-16" },
    { "index": 3, "name": "Song of the Harbor", "preset": "onsiteEnglishPreset", "slides": "17-26" }
  ],
  "errors": [],
  "warnings": [
    { "code": "TEXT_WRAP", "file": "main", "line": 48, "slide": 19, "message": "Line 48 may wrap on slide 19" }
  ],
  "acknowledged": [],
  "notes": [],
  "outputs": {
    "previewGrid": "/tmp/khen/onsite-preview.png",
    "report": "/tmp/khen/onsite-report.json"
  }
}
```

Summary entries for errors and warnings have `code`, `file` (`main` or `secondary`), `line`, `slide`, `message` and `fix` (the suggestion); fields without a value are omitted. The summary also carries `fontSuggestions` (see [Font Size Suggestions](#font-size-suggestions)), an empty array when there is nothing to suggest. `info` diagnostics are only in the full report. Text is measured with the Microsoft YaHei, Ebrima and Candara files bundled in `public/fonts`; other fonts (for example `Calibri` set in a slide override) come from the machine, so their `TEXT_WRAP` warnings can differ between machines.

## Presets

Run `presets` for the canonical list. Built-in CLI presets:

| Display Name             | ID                    | Common Aliases                             | Secondary Lyrics |
| ------------------------ | --------------------- | ------------------------------------------ | ---------------- |
| `Default Onsite Chinese` | `onsiteChinesePreset` | `onsite-chinese`, `default-onsite-chinese` | Used for pinyin. |
| `Default Onsite English` | `onsiteEnglishPreset` | `onsite-english`, `default-onsite-english` | Ignored.         |
| `Default Live Chinese`   | `liveChinesePreset`   | `live-chinese`, `online-chinese`           | Used for pinyin. |
| `Default Live English`   | `liveEnglishPreset`   | `live-english`, `online-english`           | Ignored.         |

Preset names are case-insensitive and can be written with spaces or dashes.

`--preset` sets the base settings. A `presetChosen` in the lyric file's first-line JSON is applied on top and wins. `sections[].preset` in the report always shows the preset each song was actually laid out with.

## Section Preset Overrides

The primary use case is a mixed-language medley:

```bash
npx tsx scripts/khen-ppt.ts check \
  --main __tests__/fixtures/cli/mixed-input.txt \
  --preset "Default Onsite Chinese" \
  --section-preset "2=Default Onsite English" \
  --auto-pinyin
```

This means:

- Songs use `Default Onsite Chinese` unless their own settings say otherwise.
- Song 2 uses `Default Onsite English`.
- Song numbering counts `---- ` song lines in the main lyrics, not `--- ` sections.
- English preset songs ignore secondary lyrics, so auto-generated pinyin does not render for that song.
- Any `--section-preset` turns on `useDifferentSettingForEachSection` for the deck.

You can also select a song by its full name as written after `---- ` (case-insensitive):

```bash
npx tsx scripts/khen-ppt.ts check \
  --main __tests__/fixtures/cli/mixed-input.txt \
  --preset "Default Onsite Chinese" \
  --section-preset "What a friend we have in Jesus=Default Onsite English" \
  --auto-pinyin
```

A selector that matches no song is the error `SECTION_PRESET_NO_MATCH`; a name shared by several songs is `SECTION_PRESET_AMBIGUOUS`. Select those songs by number instead.

The CLI merges the preset into the song's own JSON overwrite (the same mechanism the web app uses), so other settings on that song's JSON line are kept.

## Lyrics Format

The CLI uses the same syntax as the web PPT generator. Line classification lives in `lib/lyrics/syntax.ts` and is shared by the web editor and the CLI.

```text
---- 奇异恩典
# 奇异恩典 ## Amazing Grace
--- Verse 1
奇异恩典 何等甘甜
我罪已得赦免
***
---- What a friend we have in Jesus
# What a friend we have in Jesus
--- 1
What a friend we have in Jesus
all our sins and griefs to bear
***
```

Markers:

| Marker                | Meaning                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------- |
| `---- Song Name`      | Starts a song. Section preset overrides count these lines.                                  |
| `# Title ## Subtitle` | Creates a cover slide. The title and subtitle must be on the same line.                     |
| `--- Verse`           | Starts a section of a song, such as verse, chorus, bridge, or ending.                       |
| `**`                  | Ends the current slide early. Must be alone on its line.                                    |
| `***`                 | Creates an empty slide. Must be alone on its line.                                          |
| `@key: value`         | Metadata line, not rendered.                                                                |
| `{...}`               | JSON settings: on the first line of the file (deck) or directly below a `---- ` line (song). |
| `{"$scope":"slide"}`  | JSON settings for one slide, placed just above a lyric line.                                |

A marker needs a space and a name after it, and must start at the beginning of the line. Otherwise it renders as lyric text and is reported as `MARKER_MALFORMED` or `MARKER_INDENTED`.

For deeper lyric syntax details, see [PPT Generator User Guide](./PPT_GENERATOR_USER_GUIDE.md).

### Directives

Metadata lines whose key starts with `khen-` are directives for the CLI. Place them inside the song they apply to (below its `---- ` line); conventionally between the `# Title` line and the first `--- ` line. Like deck and song JSON, directives are removed before slides are laid out, so they need no counterpart in a secondary file.

| Directive                                   | Effect                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@khen-allow: CODE[, CODE] -- reason`       | Accepts those warning codes for this song. Accepted warnings move to `acknowledged[]` and never block. The reason is required. `derive-live` removes it. |
| `@khen-note: text`                          | An instruction for whoever prepares the deck. Reported in `notes[]`.                                           |
| `@khen-onsite-note: text`                   | Same as `@khen-note`, for the onsite deck. `derive-live` removes it.                                           |
| `@khen-live-note: text`                     | Same as `@khen-note`, for the live deck.                                                                       |

Rules:

- Only warnings can be accepted. Errors cannot.
- An `@khen-allow` code that matches no warning in that song is reported as `ALLOW_UNUSED` (info, never blocking).
- A directive before the first song is an error (`ALLOW_OUTSIDE_SONG`, `NOTE_OUTSIDE_SONG`). An unknown `@khen-*` key is the warning `DIRECTIVE_UNKNOWN`.
- Directives are read from the main file only.

Example, in the third song of `service-onsite.txt`:

```text
---- Song of the Harbor
{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteEnglishPreset"}}
# Song of the Harbor
@khen-allow: TEXT_WRAP -- the long verse line reads fine on two lines
@khen-note: Check the key with the band before Sunday
--- Verse 1
```

With these lines, `analyze --fail-on-warning` reports the `TEXT_WRAP` warning under `acknowledged` with its reason, exits `0`, and lists the note under `notes`.

### Secondary Lyrics File

Secondary lyrics are paired with main lyrics line by line. A `--secondary` file must mirror the main file: the same markers (`---- `, `# `, `--- `, `**`, `***`, `@` metadata lines, slide overrides) on the same lines, one secondary lyric line for each main lyric line. Deck and song JSON lines and `@khen-*` directive lines are skipped on both sides and may be present or absent. Other metadata lines, such as `@author:`, must be mirrored.

The check runs per song and reports the first difference in each song:

- `SECONDARY_SONG_COUNT`: the files have a different number of `---- ` songs.
- `SECONDARY_MISALIGNED`: the first line in a song where the two files stop matching. The message names both lines; `lineNumber` is in the secondary file and `mainLineNumber` in the main file.

Only errors from the secondary file are reported; settings and directives are read from the main file. `__tests__/fixtures/lyrics/pair-onsite.txt` and `pair-onsite-secondary.txt` are a mirrored pair:

```bash
npx tsx scripts/khen-ppt.ts check \
  --main __tests__/fixtures/lyrics/pair-onsite.txt \
  --secondary __tests__/fixtures/lyrics/pair-onsite-secondary.txt \
  --preset "Default Onsite Chinese"
```

### Service-File Conventions (`--strict`)

`--strict` adds the conventions used for curated service files. The generator does not need them, so they are off by default. A service file looks like this:

```text
---- Song name             optional song JSON on the next line
# Title ## Subtitle
@metadata: ...
--- Verse 1
lyric lines, with ** to end a slide early
***                        ends the song
```

Enforced rules:

- Each song has one `# Title` line, before any metadata, section or lyric (`TITLE_DUPLICATE`, `METADATA_BEFORE_TITLE`, `SECTION_BEFORE_TITLE`, `CONTENT_BEFORE_TITLE`, `SONG_END_BEFORE_TITLE`).
- Metadata sits between `# Title` and the first `--- ` line (`METADATA_AFTER_SECTION`).
- Lyrics, `**` and slide overrides are inside a `--- ` section (`LYRIC_OUTSIDE_SECTION`, `SLIDE_BREAK_OUTSIDE_SECTION`, `SLIDE_OVERRIDE_OUTSIDE_SECTION`).
- Markers have names (`NAME_MISSING`).
- No blank lines (`BLANK_LINE`). A final newline is not reported, but it is not harmless: see [Known Limitations](#known-limitations).
- The file ends with `***` (`MISSING_FINAL_SONG_END`).
- A song without any `--- ` section is a warning (`SONG_WITHOUT_SECTION`).
- Lyric lines with punctuation are reported as info (`LYRIC_PUNCTUATION`).

`--strict` applies to the main file only.

## How To Section New Lyrics

When formatting a brand-new song for the CLI, prefer this workflow:

1. Start each song with `---- 中文标题 English Title`.
2. Add the cover line as `# 中文标题 ## English Title`.
3. Add confirmed metadata lines immediately after the cover when available.
4. Split the song into musical sections using `--- Verse`, `--- Chorus`, `--- Bridge`, `--- Coda`, `--- Ending`, or numbered variants such as `--- Verse 2`.
5. Let the preset auto-split most lyric slides. Do not add `**` every two lines by default.
6. Only introduce manual line breaks when:
   - the meaning reads more naturally as two stacked lines on one slide, or
   - `analyze` / preview shows wrapping or visual imbalance.

### Practical segmentation rules

- Prefer section boundaries that match the actual song structure, not arbitrary fixed line counts.
- Within a section, keep adjacent lines together when they form one lyrical thought.
- For Mandarin onsite slides, a common good result is two short lyric lines per slide after auto-splitting.
- When one long lyric thought should stay on the same slide, split it into two physical lines instead of forcing a new slide.

Example:

```text
--- Verse
大山可以挪开
小山可以迁移
但主的慈爱
却永远不离开
尝尽祢的美善
深知与我同在
因主的慈爱
比生命更美好
```

In this example, `但主的慈爱 / 却永远不离开` and `因主的慈爱 / 比生命更美好` read more naturally as two stacked lines on the same slide than as one long line.

## Inline Override Rules

A JSON line's position decides what it does:

| Position                                  | Scope                                     |
| ----------------------------------------- | ----------------------------------------- |
| Before the first `---- ` line             | Whole deck.                               |
| Directly below a `---- ` line             | That song.                                |
| `"$scope":"slide"`, just above a lyric line | The slide that starts at that lyric line. |
| Anywhere else                             | Error `JSON_MISPLACED`: it would render as lyric text. |

Only one JSON line is applied per position (`JSON_DUPLICATE`). The JSON must be a valid object on one line (`JSON_INVALID`, `JSON_UNCLOSED`).

### Recommended minimum template for song-specific overrides

Song settings apply only when the deck enables per-song settings and the song opts out of the main settings. The first line of the file sets:

```text
{"general":{"useDifferentSettingForEachSection":true,"presetChosen":"onsiteChinesePreset"}}
```

and the song's JSON line, directly below its `---- ` line, starts from:

```text
{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"}}
```

Why this matters:

- `useMainSectionSettings:false` tells Khen not to keep inheriting the main section settings for that song. Without it the song JSON is reported as `INLINE_OVERRIDE_MISSING_REQUIRED_FIELD`.
- `presetChosen` makes the base preset explicit, so the override has a clear settings base to merge onto and readers can tell which preset it modifies.
- If song settings would be ignored (no `useDifferentSettingForEachSection` on the deck, or `useMainSectionSettings` not false), the CLI reports the error `SONG_SETTINGS_IGNORED`. A song JSON that only repeats the deck preset is not reported. Any `--section-preset` option turns on `useDifferentSettingForEachSection`.

`__tests__/fixtures/lyrics/service-onsite.txt` follows this pattern for its English song.

### Where settings go

- Use `--preset` (or `presetChosen` in the deck JSON line) for the deck's settings baseline.
- Use the deck JSON line (first line of the file) for changes to the whole deck.
- Use song JSON for one song, and a per-slide override for one slide.
- It is valid to combine a global preset with a song-local inline override.

Settings live in the lyrics file, so the file alone reproduces the deck. There is no option to load a separate settings file.

### Per-slide overrides

Use a per-slide override when most of a song should keep its settings, but one slide needs different behavior. The common case is a Mandarin song with one or two English lyric lines that should ignore pinyin.

Place the directive immediately before the first lyric line of the slide it should change:

```text
让我们一同齐声赞美
名叫平安的君王
耶稣降生在世上
一切再也不一样
{"$scope":"slide","preset":"onsiteEnglishPreset"}
So we say
"Merry Christmas" Today
```

Rules:

- `"$scope":"slide"` is required. JSON without it in the middle of lyrics is the error `JSON_MISPLACED`.
- A slide override directly below a `---- ` line is applied to the whole song and reported as `SLIDE_OVERRIDE_MISPLACED`.
- A slide override with no lyric or title line after it in its song styles nothing and is reported as `SLIDE_OVERRIDE_UNUSED`.
- Of two valid slide overrides in a row (with no lyric, title or blank line between them; a line with broken JSON is `JSON_INVALID` and does not count), only the second styles the slide; the first is dropped, not merged, and is reported as `SLIDE_OVERRIDE_UNUSED` on its line, with a `fix` to merge them into one JSON line. When the last override of the run has no lyric or title line after it in its song either, the message says that none of them styles a slide, and the last one gets its own `SLIDE_OVERRIDE_UNUSED`.
- `preset` must be an internal preset ID such as `onsiteEnglishPreset`, not `Default Onsite English` or `onsite-english`.
- The directive is consumed and does not render as lyric text.
- The next lyric line starts a new slide, and the override applies to that whole slide. The following slides return to the song's normal settings.
- Allowed keys are `$scope`, `preset`, `general`, `cover` and `content`.
- A slide override can change `lineCountPerTextbox` or `textboxCountPerContentPerSlide`: its slide is laid out with those counts, and the next slide goes back to the song's counts. A `textboxCountPerContentPerSlide` above the number of textboxes the settings define fails with `undefined target textbox settings`.

You can also use explicit settings:

```text
{"$scope":"slide","general":{"ignoreSubcontent":true},"content":{"main":{"text":{"font":"Ebrima","fontSize":44}}}}
```

In reports, the directive appears in `lineMappings[]` as `lineType: "slide_override"` so agents can tell it was consumed intentionally. `__tests__/fixtures/lyrics/slide-override.txt` is a minimal example.

### Per-textbox font size

`textboxFontSize` sets the font size of one textbox, overriding `content.<main|secondary>.text.fontSize` for that box only. It lives under `content.<main|secondary>.textbox.textbox<N>`. When unset (absent or `null`), the box uses the content font size. The value must be a number of at least 1.

On one slide, make the second main textbox 50pt (here in `service-onsite.txt`, above line 10, so the slide holding `我心向祢 / 献上感谢` changes):

```text
--- Verse
清晨的光
照亮大地
{"$scope":"slide","content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}
我心向祢
献上感谢
```

The secondary (pinyin) text in the same box keeps its size unless `content.secondary.textbox.textbox2.textboxFontSize` is set too. On a song JSON line, the same setting applies to that textbox on every slide of the song:

```text
{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"content":{"main":{"textbox":{"textbox2":{"textboxFontSize":50}}}}}
```

A value of the wrong type, such as `"50"`, is reported as `INLINE_OVERRIDE_VALUE_INVALID`.

### Long cover title example

This is a concrete example of a good song-local cover fix for a long Chinese title with an English subtitle:

```text
---- 我的心祢要称颂耶和华 Praise The Lord, O My Soul
{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"cover":{"main":{"coverTitlePositionY":33,"coverTitleFontSize":74},"secondary":{"coverTitlePositionY":66,"coverTitleFontSize":46}}}
# 我的心\\n祢要称颂耶和华 ## Praise The Lord, O My Soul
```

Why this works:

- `\\n` splits the long Chinese title into two visual lines on the same cover slide.
- `cover.main` reduces crowding by controlling the main title size and vertical position.
- `cover.secondary` moves the English subtitle lower so it does not clash with the Chinese title.

### Important preview note

`analyze` may still report zero warnings even when a cover is visually suboptimal. Always inspect the preview grid for:

- title and subtitle collision,
- missing or clipped subtitle text,
- unexpected pinyin or secondary text on the cover,
- semantically awkward long lines that technically fit but read poorly.

## Standard Worship Workflow: Onsite + Live Chinese

For normal church worship use, assume **two deliverables by default** unless the operator explicitly asks for only one:

- `Default Onsite Chinese` for in-room projection
- `Default Live Chinese` for the live-stream operator using green-screen / chroma workflow

These two presets are intentionally different. Even with the same lyric content, they may produce different:

- backgrounds,
- text sizes,
- vertical positions,
- slide densities,
- slide counts.

### Standard CLI sequence

1. Check the onsite file after every edit:

```bash
npx tsx scripts/khen-ppt.ts check \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --strict
```

2. Analyze the onsite deck:

```bash
npx tsx scripts/khen-ppt.ts analyze \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --preview-grid /tmp/khen/onsite-preview.png \
  --report /tmp/khen/onsite-report.json
```

3. Repair lyric line breaks or cover overrides if the onsite preview is visually weak.
4. Derive the live file and analyze it with the live preset:

```bash
npx tsx scripts/khen-ppt.ts derive-live \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --out /tmp/khen/service-live.txt

npx tsx scripts/khen-ppt.ts analyze \
  --main /tmp/khen/service-live.txt \
  --preset "Default Live Chinese" \
  --auto-pinyin \
  --preview-grid /tmp/khen/live-preview.png \
  --report /tmp/khen/live-report.json
```

5. Compare the onsite and live previews before generating PPTX files.
6. Only after both previews are acceptable, run `generate` for each file.

### What to check in each version

For `Default Onsite Chinese`, prioritize:

- large readable lyrics for the room,
- natural two-line grouping,
- clean cover slides,
- semantic line breaks when long phrases should stay on the same slide.

For `Default Live Chinese`, prioritize:

- green / chroma-ready background,
- lower text placement appropriate for live compositing,
- smaller text and pinyin sizing,
- simpler slide density that is easy for the live operator to advance.

### Important trap: preset differences can be hidden by lyric-level settings

Top JSON settings and inline song overrides take precedence over `--preset`, and can partially or fully hide the visual differences between onsite and live presets. `service-onsite.txt` sets `"presetChosen":"onsiteChinesePreset"` on its first line, so running it with `--preset "Default Live Chinese"` still lays it out with the onsite preset. `sections[].preset` in the report shows this.

If onsite and live previews look suspiciously similar:

- check `sections[].preset` in both reports,
- check whether the lyric file contains a top-level JSON block,
- check for song-local inline overrides after `---- Song Name`,
- use `derive-live`, which translates onsite preset IDs to live ones, drops cover tuning and content styling and keeps only the `preset` of a slide override,
- or rerun a stripped-input comparison: keep the same lyric content while temporarily removing top JSON and song-local overrides.

## Preview Grid

`--preview-grid` writes a PNG image containing the rendered slide previews in a grid.

Use the preview grid when an agent needs visual feedback before creating the final deck:

- Check whether long lyric lines wrap unexpectedly.
- Verify Mandarin lyrics and pinyin appear together.
- Verify English songs ignore pinyin when an English preset is applied.
- Locate the slide number that needs lyric edits.

When `analyze` detects wrapped or overlapping text, the preview grid marks affected slides with an amber outline and one badge, for the worst problem on the slide: `OVERLAP` when text on the slide overlaps other text (`TEXT_OVERLAP`), else `WRAP` when text on the slide wraps (`TEXT_WRAP`), else `NEAR EDGE` when its text only comes near the edge of the content area (`TEXT_NEAR_BOUNDARY`). A slide with several kinds shows only the first of these. Accepted warnings are badged too. The JSON report remains the source of truth for the exact line numbers.

To look closely at a few slides, add `--preview-slides` with their numbers (the `slide` of a warning). The image at the `--preview-grid` path then holds only those slides, enlarged, each labelled with its number and section, and with the same badges:

```bash
npx tsx scripts/khen-ppt.ts analyze \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --preview-grid /tmp/khen/onsite-slides.png \
  --preview-slides 2,19-20 \
  --report /tmp/khen/onsite-report.json
```

No preview grid is written when the input has errors, because no slides are laid out.

The preview grid is an inspection aid, not a byte-for-byte substitute for PowerPoint rendering. For final acceptance, inspect the generated PPTX as well.

## Report JSON

`--report` writes the full report. For `batch` the file holds an array of reports, one per variant.

Top-level fields:

| Field                  | How To Read It                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `version`              | Report schema version. Currently `2`.                                                                                                |
| `ok`                   | `true` when nothing blocks generation: no errors, and no unacknowledged warnings if `--fail-on-warning` is set.                      |
| `rendered`             | `false` for `check`, and when input errors stopped the run before slides were laid out. Slide counts and indices are then empty.     |
| `input`                | Input paths and options: `main`, `secondary`, `autoPinyin`, `preset` (the resolved deck preset ID), `sectionPresets`, `strict`.     |
| `summary`              | `mainLineCount`, `secondaryLineCount` (lines the generator sees, without settings and `@khen-*` lines), `songCount`, `subsectionCount`, `slideCount`, `hasCover`. |
| `outputs`              | Paths written by the command: `pptx`, `previewGrid`, `report`.                                                                       |
| `overflowSlideIndices` | Slide numbers where wrapped text was detected, in lyric, pinyin, translation, or cover text.                                        |
| `fontSuggestions`      | For each song and setting with unaccepted `TEXT_WRAP` / `TEXT_NEAR_BOUNDARY` on lyric or secondary lines, the largest font size that clears them. See [Font Size Suggestions](#font-size-suggestions). Empty for `check`. |
| `sections`             | One entry per song: `index`, `name`, `preset` (the preset the song was actually laid out with), `slideIndices`.                      |
| `notes`                | `@khen-note` / `@khen-onsite-note` / `@khen-live-note` lines: `songIndex`, `songName`, `key`, `text`, `lineNumber`.                  |
| `lineMappings`         | Each rendered line of the main file mapped to a slide: `lineNumber`, `slideIndex`, `lineType`, `sectionName`, `isSpecialLine`.       |
| `errors`               | Diagnostics of type `error`. Any error makes `ok` false and exits `1`.                                                               |
| `warnings`             | Diagnostics of type `warning` that no `@khen-allow` accepts.                                                                         |
| `acknowledged`         | Warnings accepted by `@khen-allow`, each with `acknowledged.reason` and `acknowledged.lineNumber`. They never block.                 |
| `info`                 | Diagnostics of type `info`. They never block.                                                                                        |

Line and slide numbering:

- Every `lineNumber` is the 1-based line number in the file named by `contentType` (`main` or `secondary`), counting JSON and metadata lines. Open the file at that line to find the text.
- `slideIndex`, `overflowSlideIndices[]` and `sections[].slideIndices` are 1-based slide numbers. In `lineMappings`, a `---- ` song line maps to the number of slides before the song (0 for the first song).
- `lineType` is one of `section` (`---- `), `subsection` (`--- `), `cover`, `metadata`, `normal`, `skipped` (a lyric line merged onto the previous line's slide), `fill_slide` (`**`), `empty_slide` (`***`), `slide_override`.

Each diagnostic has `type`, `code`, `message`, and where available `suggestion`, `lineNumber`, `contentType`, `text`, `slideIndex`. `SECONDARY_MISALIGNED` also has `mainLineNumber` and `mainText`; inline override warnings have `path`, `expected`, `actual` and `scope`.

Example checks an agent can perform:

```text
ok == true
summary.slideCount == expected slide count
sections[2].preset == "onsiteEnglishPreset"
warnings.length == 0
outputs.previewGrid exists before asking a vision model to inspect it
```

### `TEXT_WRAP` Warnings

`TEXT_WRAP` means a slide text part rendered taller than its single-line measurement, which is the same kind of warning surfaced by the web UI line-number highlighting. It can point to normal lyrics, secondary lyrics, or cover text. `TEXT_NEAR_BOUNDARY` means the text may extend past the visible content area of the preset.

Example from the `analyze` run on `service-onsite.txt`:

```json
{
  "type": "warning",
  "code": "TEXT_WRAP",
  "message": "Line 48 may wrap on slide 19",
  "lineNumber": 48,
  "contentType": "main",
  "slideIndex": 19,
  "lineType": "normal",
  "text": "Through the night and through the storm",
  "sourceText": "Through the night and through the storm",
  "mainLineNumber": 48
}
```

Agents should use `lineNumber`, `lineType`, `contentType`, `text`, and `sourceText` to decide whether to edit the source lyrics. A Mandarin line may produce both a `main` warning and a `secondary` pinyin warning for the same source line. Cover warnings use `lineType: "cover"` and point to the `# ... ## ...` source line.

Text is measured in Chromium with the Microsoft YaHei, Ebrima and Candara files (regular and bold) bundled in `public/fonts` (the fonts the presets use and the preview grid draws with), so for those fonts the warnings are the same on every machine. Other fonts, such as `Calibri` set in a slide override, are not bundled and are measured with a font installed on the machine. If a bundled font file cannot be read, the report has an `info` diagnostic `TEXT_FONT_MISSING`.

### Font Size Suggestions

When `analyze` or `generate` reports `TEXT_WRAP` or `TEXT_NEAR_BOUNDARY` on lyric or secondary lines (not covers) that no `@khen-allow` accepts, the same run also works out the largest whole-point font size at which those warnings are gone, and reports it in `fontSuggestions`, in the full report and in the summary. There is one entry per song, file and setting.

Where the size goes follows one rule: lower the size for the whole song, unless only one slide of the song is too wide; then change that slide alone. So when all of a song's warned lines (main and secondary together) that have no slide override are on one slide, the fix inserts a new slide override line directly above that slide's first lyric line (the slide's first line, even when the wide line is its second) and leaves the song's settings line alone (`"scope": "slide"`, with `insertAboveLine`). When they are on two or more slides, the fix is the song's settings line (`"scope": "song"`). Lines already styled by a slide override get that override line changed, on any number of slides (`"scope": "slide"`, with `slideOverrideLine`). The song's line is used for one slide too when a new slide override cannot be placed there: the slide's first line directly follows the `---- ` line (an override there would be the song's settings) or is not a lyric line, or the run has a `--secondary` file (which would have to mirror the new line).

A real entry (`20260816_choir_onsite.txt` with its song size removed), with warnings on four slides:

```json
"fontSuggestions": [
  {
    "song": 1,
    "file": "main",
    "setting": "content.main.text.fontSize",
    "scope": "song",
    "currentSize": 44,
    "fitSize": 41,
    "slides": [7, 14, 15, 21],
    "fix": "Make the line directly below \"---- Faith to Carry On\" (line 2) this settings line, replacing the settings line there if there is one: {\"general\":{\"useMainSectionSettings\":false,\"presetChosen\":\"onsiteEnglishPreset\"},\"content\":{\"main\":{\"text\":{\"fontSize\":41}}}}."
  }
]
```

| Field               | Meaning                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `song`              | Song number (`---- ` lines counted from 1), as in `songs[].index`.                                        |
| `file`              | `main` (lyrics) or `secondary` (pinyin or translation).                                                   |
| `setting`           | The setting that sizes the lines: `content.<file>.text.fontSize`, or `content.<file>.textbox.textboxN.textboxFontSize` when the lines are in a textbox with its own size. |
| `scope`             | Where `fix` writes the size: `song` (the song's settings line, the whole song) or `slide` (a slide override line, that slide only). |
| `slideOverrideLine` | Only when the lines are styled by a slide override that is already in the file: the line of that `{"$scope":"slide",...}` JSON. The size goes there, not on the song's line. |
| `insertAboveLine`   | Only when one slide without a slide override is too wide: the line number of that slide's first lyric line. `fix` inserts a new slide override line directly above it. Not given with `fitSize: null`. |
| `currentSize`       | The size the lines are drawn at now, after deck, song, slide and textbox settings.                        |
| `fitSize`           | The largest size at which none of that song's lines sized by this setting warns, and no other line of the song starts to. `null` when nothing down to 10 points below `currentSize` does: split the line instead. |
| `slides`            | The slides with the warnings.                                                                             |
| `fix`               | What to change, word for word. Each instruction ends with the exact line to write. With `fitSize: null` it says to split the line. |

Apply `fix` as written. Its instructions are:

- `Make the line directly below "---- Name" (line N) this settings line, replacing the settings line there if there is one: {...}.` The song's settings line. It keeps what the song line had and, for a song that used the deck's settings, what the deck line sets (sizes, colours), with `"useMainBackgroundColor":true` / `"useMainBackgroundImage":true` when the deck line sets `mainBackgroundColor` / `mainBackgroundImage`, so only the suggested size changes.
- `If the first line of the file is not a settings line, add this as its first line: {...}.` or `Replace the first line of the file with: {...}.` Per-song settings must be on in the deck line for a song line to apply.
- `Replace the slide override line directly above "lyric line" (line N) with: {...}.`
- `Insert a new line directly above "lyric line" (line N) (skip this if the line directly above it is already this exact line), and leave the song's settings line unchanged: {"$scope":"slide","content":{"main":{"text":{"fontSize":43}}}}.` One slide only. The JSON has a part for each entry of the slide (`main`, `secondary`, or a `textbox.textboxN.textboxFontSize`).

Entries that change the same line share one `fix` that sets all of their sizes (a song's main and secondary sizes are one song line, or one new slide override line). Every instruction finds its place by the text of a nearby line; when several lines of the file have that text, it says which one, e.g. `directly below the 2nd line "---- Same Title"` or `directly above the 2nd line "主祢真伟大"` (counted from the top of the file, among lines with exactly that text). Applying an instruction a second time gives the same file, so the fixes of all entries can be applied one after another. The `(line N)` numbers in every `fix` are those of the file as analyzed; when several fixes are applied one after another, earlier fixes can move lines, so find each place by the quoted text, not by the number. A warning that an entry clears says so in its own `fix` (`Lower the font size to 41 ...`, or `Lower the font size of this slide only to 41 ...` for a `slide` entry).

The size is not estimated: each candidate is written into a copy of the lyrics file with these same edits (for one slide, as the new slide override line), and the copy is laid out and measured with the same check that gives the warnings, in the same browser. So `fitSize` clears the warnings when the `fix` is applied, and `fitSize + 1` does not. All entries go down one point per round; a round lays the deck out again and runs the wrap and edge check (not the overlap check), at most 10 rounds, plus one when an entry is `null`, to measure the found sizes alone. On a laptop a round of an 88-slide deck takes about 30 ms, so the search adds up to about 0.3 to 0.5 s; expect several times that on a small host. Overlap (`TEXT_OVERLAP`) is not part of the search: rerun `analyze` after the change. A song with an unaccepted `ENGLISH_SONG_CHINESE_PRESET` gets no entry: its fix is the English preset. If the search itself fails, the warnings are still complete and `info[]` has `FONT_SUGGESTIONS_SKIPPED`.

### Repair Loop For Agents

When `warnings[]` contains `TEXT_WRAP`:

1. Read `lineNumber`, `lineType`, `contentType`, `text`, and `sourceText`.
2. Inspect the preview grid slide if `outputs.previewGrid` exists.
3. If the wrap is visually bad and the line should stay whole, set the size from `fontSuggestions`; otherwise edit the source line by adding a manual line break.
4. For normal lyrics, split the long lyric line into two lyric lines.
5. For cover text, split the title/subtitle in the cover source line, for example by inserting `\n` where the title should break.
6. If the wrap looks fine, accept it with `@khen-allow: TEXT_WRAP -- reason` in that song.
7. Rerun `analyze`.
8. Repeat until warnings are gone or accepted.

`TEXT_WRAP` is a warning, not an automatic failure. It tells the user or agent where to inspect; the correct action can be "fix it" or "accept it because it looks fine."

### `TEXT_OVERLAP` Warnings

`TEXT_OVERLAP` means the rendered text of two different text boxes on the same slide runs into each other. The most common case is a cover slide whose long main title wraps onto a second line and covers the secondary title (English title or pinyin) underneath. A small preview grid easily hides this, so check `warnings[]` rather than relying on the image.

The check lays out every slide in Chromium the way the preview grid and PowerPoint place text (box position, vertical anchor, wrapping, line spacing; text centred on a short box runs out above and below it) and compares the ink rectangle of every glyph. Text box frames are not compared: frames may overlap or be larger than their text. Two glyphs from different boxes count as overlapping when they run into each other by more than a tenth of the smaller font size both across and down; touching or grazing glyphs do not count. Text with a font size below 4pt (how presets hide a text they do not use) is ignored. It uses the same measuring page and bundled fonts as `TEXT_WRAP`, so the two warnings agree. If the check itself fails, the other warnings are still reported and `info[]` has `TEXT_OVERLAP_SKIPPED` with the reason.

```json
{
  "type": "warning",
  "code": "TEXT_OVERLAP",
  "message": "Line 2: on slide 1 the text \"谁能使我与神的爱隔绝无论是患难或是困苦\" overlaps the text \"Who Can Separate Us From The Love Of God\".",
  "lineNumber": 2,
  "contentType": "main",
  "slideIndex": 1,
  "lineType": "cover",
  "text": "谁能使我与神的爱隔绝无论是患难或是困苦",
  "otherText": "Who Can Separate Us From The Love Of God",
  "suggestion": "Split the title with a literal `\\n` at a natural phrase boundary on the `# ` line and add a song-level cover override that moves the titles apart, ...",
  "mainLineNumber": 2
}
```

`text` is the text to change: the one that wrapped onto more lines than it has (when neither or both wrapped, the first that maps to a source line). `lineNumber` and `contentType` name the file and line it comes from: for a cover slide the `# ... ## ...` line, for a content slide the lyric line in the main file, or in the secondary file when it is the translation that wrapped. `otherText` is a text it runs into; the message names every one. There is one warning per slide and line.

To fix a cover overlap, do both: split the title with a literal `\n` at a natural phrase boundary on the `# ` line, and add a song-level cover override that moves the titles apart. A split alone is not enough: with the presets' title sizes any main title on two lines reaches the secondary title. These values work for a two-line title (use the song's preset in `presetChosen`; the deck settings line must set `"useDifferentSettingForEachSection":true`):

```text
---- 谁能使我与神的爱隔绝
{"general":{"useMainSectionSettings":false,"presetChosen":"onsiteChinesePreset"},"cover":{"main":{"coverTitlePositionY":33,"coverTitleFontSize":75},"secondary":{"coverTitlePositionY":68}}}
# 谁能使我\n与神的爱隔绝 ## Who Can Separate Us
```

Tune `cover.main.coverTitlePositionY`, `cover.main.coverTitleFontSize`, `cover.secondary.coverTitlePositionY` and `cover.secondary.coverTitleFontSize` further if the warning stays. To fix a content overlap, split the lyric line into two physical lines; when the secondary text wrapped (`contentType: "secondary"`), shorten the translation or split the line at the same place in both files. If the overlap is acceptable, add `@khen-allow: TEXT_OVERLAP -- reason` below the song's title line.

A wrapped line that causes an overlap usually also has a `TEXT_WRAP` warning, which puts the slide in `overflowSlideIndices`. `TEXT_OVERLAP` itself does not add slides to `overflowSlideIndices`: that field lists slides with text that does not fit its box. The preview grid gives a slide with `TEXT_OVERLAP` the `OVERLAP` badge.

### Repair Loop For Long Titles And Cover Slides

Cover tuning often needs one or more of these changes together:

1. Insert `\\n` inside the cover title source line to create a deliberate two-line title.
2. Add a song-local inline override with explicit `general.useMainSectionSettings:false` and `general.presetChosen`.
3. Adjust `cover.main.coverTitlePositionY` and `cover.main.coverTitleFontSize`.
4. Adjust `cover.secondary.coverTitlePositionY` and `cover.secondary.coverTitleFontSize`.
5. Rerun `analyze` with `--preview-grid` and inspect the cover visually, even if `warnings[]` is empty.

## Diagnostic Codes

`error` blocks generation. `warning` blocks only with `--fail-on-warning` and can be accepted with `@khen-allow`. `info` never blocks.

Lyric syntax (always checked; `lib/lyrics/syntax.ts`, `lib/lyrics/validate.ts`):

| Code                       | Type    | Meaning                                                                                  |
| -------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `MARKER_MALFORMED`         | error   | Looks like `----`, `---` or `#` but lacks the space and name, so it renders as lyric text. |
| `MARKER_INDENTED`          | error   | A marker with leading whitespace, which renders as lyric text.                            |
| `MARKER_TRAILING_TEXT`     | error   | Text after `**` or `***` on the same line; that text is dropped.                          |
| `METADATA_MALFORMED`       | error   | Starts with `@` but is not `@key: value`; the line is not rendered.                       |
| `JSON_UNCLOSED`            | error   | Starts with `{` but does not end with `}`, so it renders as lyric text.                   |
| `JSON_MISPLACED`           | error   | JSON in a position where it has no effect and renders as lyric text.                      |
| `JSON_INVALID`             | error   | Not a valid JSON object; its settings are ignored.                                        |
| `JSON_DUPLICATE`           | error   | A second settings line in the same position; only the first is applied.                   |
| `SLIDE_OVERRIDE_MISPLACED` | error   | `"$scope":"slide"` where song or deck settings go; it applies to the whole song.          |
| `SLIDE_OVERRIDE_UNUSED`    | warning | A slide override with no lyric or title line after it in its song, or one followed by another slide override before its slide starts (merge the two); it styles nothing. |
| `ALLOW_MALFORMED`          | error   | `@khen-allow` without codes or without a `-- reason`.                                     |
| `ALLOW_OUTSIDE_SONG`       | error   | `@khen-allow` before the first song.                                                      |
| `NOTE_OUTSIDE_SONG`        | error   | `@khen-*-note` before the first song.                                                     |
| `DIRECTIVE_UNKNOWN`        | warning | An `@khen-*` key that is not a known directive.                                           |
| `ALLOW_UNUSED`             | info    | An `@khen-allow` code that matched no warning in its song.                                |

Service-file conventions (only with `--strict`; `lib/lyrics/validate.ts`):

| Code                             | Type    | Meaning                                                    |
| -------------------------------- | ------- | ---------------------------------------------------------- |
| `NAME_MISSING`                   | error   | A `---- `, `--- ` or `# ` marker without a name.           |
| `BLANK_LINE`                     | error   | A blank line, which leaves an empty line slot on a slide.  |
| `TITLE_DUPLICATE`                | error   | A second `# Title` line in the same song.                  |
| `METADATA_BEFORE_TITLE`          | error   | Metadata above the song's `# Title` line.                  |
| `METADATA_AFTER_SECTION`         | error   | Metadata inside the lyrics, after a `--- ` line.           |
| `SECTION_BEFORE_TITLE`           | error   | A `--- ` section before the song's `# Title` line.         |
| `CONTENT_BEFORE_TITLE`           | error   | Lyric text before the song's `# Title` line.               |
| `LYRIC_OUTSIDE_SECTION`          | error   | Lyric text outside a `--- ` section.                       |
| `SLIDE_BREAK_OUTSIDE_SECTION`    | error   | `**` outside a section.                                    |
| `SLIDE_OVERRIDE_OUTSIDE_SECTION` | error   | A slide override outside a section.                        |
| `SONG_END_BEFORE_TITLE`          | error   | `***` before any `# Title` line.                           |
| `MISSING_FINAL_SONG_END`         | error   | The file does not end with `***`.                          |
| `SONG_WITHOUT_SECTION`           | warning | A song that ends without any `--- ` section.               |
| `LYRIC_PUNCTUATION`              | info    | A lyric line contains punctuation.                         |

Secondary lyrics (`lib/lyrics/validate.ts`):

| Code                   | Type  | Meaning                                                              |
| ---------------------- | ----- | -------------------------------------------------------------------- |
| `SECONDARY_SONG_COUNT` | error | Main and secondary files have a different number of `---- ` songs.   |
| `SECONDARY_MISALIGNED` | error | The first line in a song where the secondary file stops mirroring the main file. |

Settings and options (`scripts/cli/workflow.ts`, `scripts/cli/inline-overrides.ts`):

| Code                                     | Type    | Meaning                                                                                    |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `SECTION_PRESET_NO_MATCH`                | error   | A `--section-preset` selector matches no song.                                             |
| `SECTION_PRESET_AMBIGUOUS`               | error   | A `--section-preset` name matches several songs.                                           |
| `SONG_SETTINGS_IGNORED`                  | error   | A song has its own JSON settings, but they are ignored and the deck settings are used.     |
| `NO_CONTENT`                             | error   | The main file has no cover line and no lyric line, so there is nothing to put on a slide.   |
| `PRESET_OVERRIDDEN_BY_FILE`              | warning | `--preset` names one preset, the deck settings line in the file names another; the file wins. |
| `INLINE_OVERRIDE_KEY_UNKNOWN`            | error   | The JSON contains a key Khen does not recognize or will not apply in that position.        |
| `INLINE_OVERRIDE_VALUE_INVALID`          | error   | A value has the wrong type, range, enum value, or color format, or `file.filename` is not a plain file name (see [`generate`](#generate)). |
| `INLINE_OVERRIDE_PRESET_INVALID`         | error   | `general.presetChosen` or slide `preset` is not an internal preset ID.                     |
| `INLINE_OVERRIDE_MISSING_REQUIRED_FIELD` | warning | Song JSON without `general.useMainSectionSettings`.                                        |
| `ENGLISH_SONG_CHINESE_PRESET`            | warning | A song whose lyric lines have letters but no Chinese (CJK) character is laid out with `onsiteChinesePreset` or `liveChinesePreset`. `fix` gives the exact song settings line that switches it to the matching English preset (keeping a `mainBackgroundColor` / `mainBackgroundImage` the deck line sets; otherwise the song gets the English preset's background), and the deck line change it needs, in the words of a `fontSuggestions` fix (see [Font Size Suggestions](#font-size-suggestions)), so the fixes of several songs can be applied one after another. When `--section-preset` chose the Chinese preset, `fix` says to change that option. Not reported for a song with `SONG_SETTINGS_IGNORED`. A song that is meant to use the Chinese preset (for example a song of only `Hallelujah` lines) can be accepted with `@khen-allow`. |

Rendered slides (`analyze`, `generate`, `batch`; `scripts/cli/text-overflow.ts`):

| Code                 | Type    | Meaning                                                      |
| -------------------- | ------- | ------------------------------------------------------------ |
| `TEXT_WRAP`          | warning | A line may wrap on the slide.                                |
| `TEXT_NEAR_BOUNDARY` | warning | A line may extend past the visible content area of the preset. |
| `TEXT_OVERLAP`       | warning | The text of two different text boxes on one slide is drawn over each other, typically a long cover title wrapping into the secondary title. |
| `TEXT_OVERLAP_SKIPPED` | info  | The overlap check failed and was skipped; the message says why. The other warnings are complete. |
| `FONT_SUGGESTIONS_SKIPPED` | info | The font size search for `fontSuggestions` failed; the message says why. The warnings are complete. |
| `TEXT_FONT_MISSING`  | info    | A bundled font file in `public/fonts` could not be read; text in it was measured with an installed font. |

Inline `general.presetChosen` and slide `preset` must use internal preset IDs such as `onsiteChinesePreset`, not display names like `Default Onsite Chinese` and not CLI aliases like `onsite-chinese`. Dump the valid shape whenever unsure:

```bash
npx tsx scripts/khen-ppt.ts override-schema \
  --report /tmp/khen/inline-override-schema.json
```

## Blocking On Warnings: `--fail-on-warning`

`--fail-on-warning` makes every unacknowledged warning blocking: the report is not ok, `generate` writes no PPTX, and the exit code is `2`. This includes `TEXT_WRAP`, `TEXT_NEAR_BOUNDARY`, `TEXT_OVERLAP`, inline override warnings and `SONG_WITHOUT_SECTION`. Warnings accepted with `@khen-allow` do not count.

```bash
npx tsx scripts/khen-ppt.ts generate \
  --main __tests__/fixtures/lyrics/service-onsite.txt \
  --preset "Default Onsite Chinese" \
  --auto-pinyin \
  --fail-on-warning \
  --output /tmp/khen \
  --report /tmp/khen/strict-report.json
```

On a machine where line 48 wraps, this exits `2` and writes no PPTX.

Recommended use:

- Use plain `analyze` while repairing lyrics because some wraps may be visually acceptable.
- Accept the wraps that look fine with `@khen-allow`, then use `--fail-on-warning` as the gate before generating.
- `--strict` is a different option: it adds the service-file conventions and does not change how warnings are treated.

## Acceptance Fixture

The mixed-language verification fixture is:

```bash
npx tsx scripts/khen-ppt.ts analyze \
  --main __tests__/fixtures/cli/mixed-input.txt \
  --preset "Default Onsite Chinese" \
  --section-preset "2=Default Onsite English" \
  --auto-pinyin \
  --preview-grid /tmp/khen/preview.png \
  --report /tmp/khen/analyze-report.json
```

Expected behavior:

- The command writes `/tmp/khen/analyze-report.json` and `/tmp/khen/preview.png`, and prints the summary.
- Song 1 uses `onsiteChinesePreset`.
- Song 2 uses `onsiteEnglishPreset`.
- Song 4 uses its own `onsiteEnglishPreset` JSON, because `--section-preset` enables per-song settings. Without `--section-preset`, this fixture reports `SONG_SETTINGS_IGNORED` for line 66.
- The generated slide model matches the referenced `20240101 PNW.pptx` look for the fixture lyrics.

To generate the corresponding PPTX:

```bash
npx tsx scripts/khen-ppt.ts generate \
  --main __tests__/fixtures/cli/mixed-input.txt \
  --preset "Default Onsite Chinese" \
  --section-preset "2=Default Onsite English" \
  --auto-pinyin \
  --output /tmp/khen \
  --filename "20240101 PNW" \
  --report /tmp/khen/generate-report.json
```

## Error Fixture

The wrapped-line regression fixture is:

```bash
npx tsx scripts/khen-ppt.ts analyze \
  --main __tests__/fixtures/cli/wrap-error.txt \
  --preset "Default Onsite Chinese" \
  --section-preset "2=Default Onsite English" \
  --auto-pinyin \
  --preview-grid /tmp/khen/wrap-preview.png \
  --report /tmp/khen/wrap-report.json
```

Expected behavior:

- `warnings[]` contains `TEXT_WRAP` for line 4 main lyrics.
- `warnings[]` also contains `TEXT_WRAP` for line 4 secondary pinyin when `--auto-pinyin` is used.
- `warnings[]` contains `TEXT_WRAP` for the wrapped cover text on line 27 (`lineType: "cover"`).
- `warnings[]` contains `INLINE_OVERRIDE_MISSING_REQUIRED_FIELD` for the song JSON on line 26.
- `overflowSlideIndices[]` includes slides with wrapped lyric or cover text.
- The preview grid marks wrapped slides with the amber `WRAP` badge.

## Testing The CLI

Run the Jest suite while editing parser, report, preset, or workflow logic. It does not start a browser; the overflow detector is stubbed.

```bash
npm test
```

Relevant test files:

- `__tests__/lyrics.test.ts`: line classification, validation, secondary alignment, `@khen-allow`.
- `__tests__/cli-contract.test.ts`: report contents, line numbers, when a PPTX is or is not written.
- `__tests__/golden-slides.test.ts`: snapshots of every slide for the fixtures in `__tests__/fixtures/lyrics/`. A diff means pagination or styling changed; see [scripts/AGENTS.md](../scripts/AGENTS.md) before updating snapshots.
- `__tests__/textbox-font-size.test.ts`: `textboxFontSize` at slide and song scope.
- `__tests__/cli-derive-live.test.ts`: `derive-live`.

CI (`.github/workflows/ci.yml`) runs lint, type-check and `npm test` on every push to `main` and every pull request.

`npm run test:cli` shells out to the real CLI with Playwright and writes ignored files under `tmp/khen-cli-redo/test-cli/<timestamp>`.

## Known Limitations

- A final newline leaves an empty last line, and the generator renders it as one extra empty slide at the end of the deck. `--strict` does not report it.
- A slide override (`"$scope":"slide"`) placed between two lyric lines of the same slide starts a new slide at the next lyric line.
- A slide override with no lyric line after it in its song applies to the next song's cover slide.
- A slide-scope override that changes `lineCountPerTextbox` or `textboxCountPerContentPerSlide` can mis-paginate the following slides. Font, size and colour overrides are safe.

## Future TODOs

- Add normalized PPTX comparison for generated decks: slide count, text, fonts, sizes, colors, and layout. Byte-for-byte PPTX equality is still not the priority because zip metadata and generated IDs can differ even when the deck is visually equivalent.

## Troubleshooting

### Only A Summary Appears In The Terminal

With `--report`, the full report goes to the file and stdout gets the summary. Read the report file for line mappings and full diagnostics:

```bash
less /tmp/khen/onsite-report.json
```

### No PPTX Was Written

`generate` writes the PPTX only when `ok` is true. Check `errors[]`, and `warnings[]` if `--fail-on-warning` was set. If `rendered` is false, input errors stopped the run before slides were laid out; fix them and rerun.

### Unknown Preset

Run:

```bash
npx tsx scripts/khen-ppt.ts presets
```

Then use one of the display names, IDs, or aliases from the output.

### Secondary Lyrics Misaligned

`SECONDARY_MISALIGNED` names the first line in a song where the secondary file stops mirroring the main file. Fix that line (usually a missing or extra lyric line, or a marker on a different line) and rerun `check`; later lines in that song are shifted until it is fixed. For Mandarin songs without a custom secondary file, use `--auto-pinyin`, which always mirrors the main file.

### Text Wrap Warning

`TEXT_WRAP` means a lyric, secondary lyric, translation, or cover text part is too long for the current preset/textbox. Split that source line manually and rerun `analyze`, or accept it with `@khen-allow`. If the warning is for `contentType: "secondary"`, the pinyin or translation for that same source line is too long.

### Text Overlap Warning

`TEXT_OVERLAP` means two texts on one slide are drawn over each other. On a cover slide, split the `# ` title with `\n` and move the titles apart with a song-level `cover` override; on a content slide, split the lyric line (or shorten the translation) that wrapped. See [`TEXT_OVERLAP` Warnings](#text_overlap-warnings).

### Preview Grid Missing

Confirm the path was passed to `--preview-grid` and check `outputs.previewGrid` in the report. No grid is written when `rendered` is false.

### Wrong Song Uses English Or Chinese Settings

Check `sections[]` in the report. Song numbers count `---- ` lines, not `--- ` section lines. A `presetChosen` in the file's JSON takes precedence over `--preset`. If a song's own JSON is not applied, look for `SONG_SETTINGS_IGNORED` or `INLINE_OVERRIDE_MISSING_REQUIRED_FIELD`.

### Final PPTX Looks Different From Preview

The preview grid is produced from the same slide model, but browser image rendering and PowerPoint rendering are not identical. Use the preview grid for line wrapping and layout triage, then inspect the PPTX for final acceptance.
