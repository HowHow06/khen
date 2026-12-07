# AGENTS.md - CLI Scripts

Guide for agents and maintainers changing the Khen PPT CLI. For how to use the
CLI, see [docs/CLI_PPT_GENERATOR_GUIDE.md](../docs/CLI_PPT_GENERATOR_GUIDE.md).

## Directory Map

```
bin/khen-ppt.mjs               Launcher: runs scripts/khen-ppt.ts through tsx from any directory
lib/lyrics/                    Lyric syntax, parsing and validation (also used by the web app, see below)
  syntax.ts                    classifyLyricLine: the only code that decides what a line is
  parse.ts                     parseLyrics: lines, songs, JSON roles, @khen-allow, @khen-*-note;
                               getRenderedLines / removeLinesNotRendered: what the generator sees
  validate.ts                  validateLyricsDocument, validateSecondaryAlignment, applyAcknowledgements
  diagnostics.ts               LyricDiagnostic type and isBlocking
scripts/
  khen-ppt.ts                  Entry point: dispatches commands, prints output, sets the exit code
  cli/args.ts                  Argument parsing and --help text
  cli/workflow.ts              prepare, check, analyze, generate; the version 2 report; summarizeReport
  cli/inline-overrides.ts      Key/value checks for inline JSON overrides; override-schema output
  cli/text-overflow.ts         Playwright measurement for TEXT_WRAP / TEXT_NEAR_BOUNDARY, and the
                               glyph ink rectangles for TEXT_OVERLAP
  cli/text-overlap.ts          TEXT_OVERLAP: which glyphs of two text boxes overlap (tolerance),
                               and the warning with its line number and suggestion
  cli/derive-live.ts           derive-live: onsite lyrics file -> live baseline (drops @khen-allow, @khen-onsite-*,
                               cover settings; a slide override keeps only its preset, nothing else)
  cli/batch.ts                 --variant parsing and per-variant options
  cli/presets.ts               Preset IDs, display names, aliases
  cli/assets.ts                Embeds background images from public/ into settings
  preview-image-generator.ts   Renders the preview grid PNG with Playwright
  test-khen-ppt-cli.ts         npm run test:cli smoke test (shells out to the CLI)
  generate-ppt-from-lyrics.ts  Legacy CLI, superseded by khen-ppt.ts. Do not extend it.
  presets/, samples/           JSON settings and sample lyrics used by the legacy CLI
__tests__/fixtures/lyrics/     Service files used by golden and contract tests
__tests__/fixtures/cli/        Older CLI fixtures (mixed-input, wrap-error, live-input)
```

## Flow

`prepareWorkflow` (in `cli/workflow.ts`) does everything that needs no slide
layout. It is shared by all three report commands:

1. Load the main lyrics; the secondary text comes from `--secondary`, from
   `--auto-pinyin`, or is the main text again.
2. `parseLyrics` both texts, then collect diagnostics: `validateLyricsDocument`
   (with `serviceConventions` when `--strict`), `validateInlineOverrides`,
   `NO_CONTENT` when the main file has no cover and no lyric line, errors from
   the secondary file, and `validateSecondaryAlignment`.
3. Resolve `--section-preset` selectors to song numbers (no match or several
   matches is an error), load the `--preset`, merge deck and song JSON,
   and record the preset each song is laid out with. Song JSON that is ignored
   (and does more than repeat the deck preset) is `SONG_SETTINGS_IGNORED`.

Then:

- `checkWorkflow` builds the report from those diagnostics. No slides, no browser.
- `analyzeWorkflow` stops with `rendered: false` if there is any error. Otherwise
  it lays out slides with `createPptInstance`, runs the overflow detector,
  turns its warnings into report diagnostics (`toReportDiagnostic`: file line
  numbers, and a suggestion for `TEXT_WRAP` / `TEXT_NEAR_BOUNDARY` when the
  detector gave none) and optionally renders the preview grid. The detector
  also returns `TEXT_OVERLAP` warnings (with their own suggestion). Both
  checks run in one page that embeds the fonts from `public/fonts` (without
  `local()` sources) and share the helpers in `browserHelpers`: the wrap check
  measures each text part, the ink collector lays each slide out and returns
  every glyph's ink rectangle and which parts wrapped; `cli/text-overlap.ts`
  pairs glyphs of different text boxes and attributes an overlap to the text
  that wrapped. A failure in the overlap stage becomes the info
  `TEXT_OVERLAP_SKIPPED`; an unreadable bundled font becomes
  `TEXT_FONT_MISSING`. `TEXT_OVERLAP` does not add to `overflowSlideIndices`.
- `generateWorkflow` runs the analysis and writes the PPTX only when `report.ok`.
  A blocked run writes no PPTX and leaves `outputs.pptx` absent; a file that an
  earlier run wrote to the same path is left untouched.

`buildReport` applies `@khen-allow` acknowledgements, sets `ok` with
`isBlocking` from `lib/lyrics/diagnostics.ts`, and splits diagnostics into
`errors`, `warnings` (unacknowledged), `acknowledged` and `info`. Song names
and presets in `sections` come from the parsed file and the resolved presets;
only slide ranges come from the generator's line mappings.
`khen-ppt.ts` prints the full report, or `summarizeReport` output when
`--report` or `--summary` is given, and exits 0 (ok), 1 (errors or a thrown
error) or 2 (not ok without errors, i.e. warnings with `--fail-on-warning`).

The runtime modules are imported lazily in `loadRuntimeModules`, in a fixed
order. Static imports of the web app's generator modules from a script cause
`Cannot access 'X' before initialization` errors. Keep new runtime imports there.

## Lyric Syntax Rule

`lib/lyrics/syntax.ts` is the single place that classifies a lyric line. No
other module may match line prefixes (`----`, `---`, `#`, `**`, `***`, `@`,
`{`) itself: call `classifyLyricLine` or `parseLyrics` and use `kind`,
`jsonRole`, `metadata`, `songNumber`. This keeps the generator, the validator,
the web editor, `derive-live` and the report in agreement about every line.

Lines that are instructions to the tool are removed before slides are laid
out: deck and song JSON lines and `@khen-*` directive lines
(`isRemovedBeforeRendering` in `parse.ts`). They take no part in pairing a
secondary line with a main line, so a secondary file needs no counterpart for
them. Other metadata, such as `@author:`, stays in the rendered lines and must
be mirrored. The CLI uses `getRenderedLines`; the web generator
(`generatePreviewConfig`, `generatePpt`) uses `removeLinesNotRendered`, which
is the same rule on text. `removeAllOverwritesFromLyrics` removes only the JSON
settings lines, because the web editor uses it to rewrite the text in place.

The web app uses `lib/lyrics` for parsing and settings overrides. Its editors
list lyric errors and warnings (`LyricDiagnosticsPanel`) from
`validateEditorLyrics` in `lib/utils/ppt-generator/lyric-validation.ts`:
`validateLyricsDocument` without `serviceConventions`, plus
`validateSecondaryAlignment` unless the settings ignore the secondary lyrics.
`useLyricDiagnostics` checks the main and secondary text together, only after
neither has changed for 500 ms, so auto-generated pinyin (300 ms behind the
main text) is never compared with newer main text. The list only informs; the
web app generates regardless.

One place still matches a prefix directly and should move to `lib/lyrics` when
touched: the secondary cover-title split in
`lib/utils/ppt-generator/create-slides-from-lyrics-v2.ts`.

## Diagnostics

Every problem is a `LyricDiagnostic` (`lib/lyrics/diagnostics.ts`):

- `type`: `error` blocks generation; `warning` blocks only with
  `--fail-on-warning`; `info` never blocks.
- `code`: stable `UPPER_SNAKE_CASE` identifier. Agents and `@khen-allow` match on it.
- `message`: what is wrong, starting with `Line N` when there is a line.
- `suggestion`: what to change. Shown as `fix` in the summary.
- `lineNumber` (1-based line in the file) and `contentType` (`main` or `secondary`).
- Optional: `text`, `slideIndex`, `mainLineNumber`/`mainText`, `acknowledged`.

To add a diagnostic:

1. Put the check where the knowledge lives: lyric text rules in
   `lib/lyrics/validate.ts` (use the `report(line, type, code, message, suggestion)`
   helper), new line shapes as a `LyricSyntaxIssue` in `syntax.ts` with text in
   `SYNTAX_ISSUE_TEXT`, settings keys/values in `cli/inline-overrides.ts`, and
   anything that needs CLI options or merged settings in `prepareWorkflow`.
2. Pick the type by whether the output would be wrong (`error`), possibly wrong
   (`warning`) or only worth a look (`info`). Only warnings can be acknowledged.
3. Write the message and suggestion for someone who has not read the code.
4. Add a test: lyric rules in `__tests__/lyrics.test.ts`, report behaviour in
   `__tests__/cli-contract.test.ts`, override keys in `__tests__/cli-inline-overrides.test.ts`.
5. Add the code to the table in `docs/CLI_PPT_GENERATOR_GUIDE.md`.

## Tests

```bash
npm test                                         # all Jest tests (what CI runs, with lint and type-check)
npm test -- __tests__/cli-contract.test.ts       # one file
npm run lint && npm run type-check
npm run test:cli                                 # real CLI + Playwright smoke test, writes under tmp/
```

Checks that need a real browser (`TEXT_WRAP`, `TEXT_OVERLAP` on the fixtures in
`__tests__/fixtures/cli/`) live in `scripts/test-khen-ppt-cli.ts`. The pure
overlap geometry is tested in `__tests__/cli-text-overlap.test.ts`.

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run lint`,
`npm run type-check` and `npm test` on Node 22. Jest tests replace the
Playwright overflow detector with a stub (`textOverflowDetector` option,
`noOverflowDetector` in `__tests__/helpers/slide-digest.ts`), so they do not
need a browser.

CI then installs Playwright's `chromium-headless-shell` and runs
`npm run test:cli` (about 30 seconds).

## Golden Snapshots

`__tests__/golden-slides.test.ts` analyzes the fixtures in
`__tests__/fixtures/lyrics/` and snapshots a text digest of every slide (text,
position, size, font, colour) plus line mappings, in
`__tests__/__snapshots__/golden-slides.test.ts.snap`.

A snapshot diff means pagination or styling changed. Update only when the
change is intended (a deliberate layout or preset change, a bug fix whose new
output you checked slide by slide, or a new fixture):

```bash
npm test -- __tests__/golden-slides.test.ts -u
```

Review the `.snap` diff before committing. Never run `-u` to make a refactor
pass: a refactor of parsing or validation should leave the snapshots unchanged.

## Known Limitations

- A final newline leaves an empty last line, which the generator renders as one
  extra empty slide at the end of the deck. The golden snapshots include it.
  `--strict` does not report it.
- A slide override placed between two lyric lines of the same slide starts a
  new slide at the next lyric line.
- A slide override with no lyric line after it in its song applies to the next
  song's cover slide.

- A slide-scope override that changes the number of lines per textbox or
  textboxes per slide (`lineCountPerTextbox`, `textboxCountPerContentPerSlide`)
  can mis-paginate the following slides. Font, size and colour overrides are safe.
- Text measurement (`TEXT_WRAP`, `TEXT_NEAR_BOUNDARY`, `TEXT_OVERLAP`) uses
  the Microsoft YaHei and Ebrima files in `public/fonts`. `Segoe Print` (the
  onsite English cover font) and any other font are not bundled and are
  measured with a fallback installed on the machine, so English covers can
  give different results on different machines; this is why an unused
  `@khen-allow` is `info`, not a warning.
- The measurement differs from the preview grid
  (`scripts/preview-image-generator.ts`) in two places: line height is 1.2 x
  `lineSpacingMultiple` (the preview always uses 1.2), and a percentage
  position or size is read with `parseFloat` (the preview truncates with
  `parseInt`). The wrap check still uses the browser's `normal` line height
  when no `lineSpacing` is set; it compares heights, so this does not matter
  for wrapping.
- PowerPoint's default text box insets (0.1in left and right, 0.05in top and
  bottom; the PPTX sets no `lIns`/`rIns`) are not modelled: text is measured
  across the full box width, so PowerPoint can wrap a line slightly earlier.
- `batch` runs every variant on the same input. Deck and song JSON in the file
  (for example `presetChosen`) apply to every variant, so a live variant of an
  onsite file can keep onsite settings. Use `derive-live` to make a live file.
