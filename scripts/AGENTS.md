# AGENTS.md - CLI Scripts

Guide for agents and maintainers changing the Khen PPT CLI. For how to use the
CLI, see [docs/CLI_PPT_GENERATOR_GUIDE.md](../docs/CLI_PPT_GENERATOR_GUIDE.md).

## Directory Map

```
bin/khen-ppt.mjs               Launcher: runs scripts/khen-ppt.ts through tsx from any directory
lib/lyrics/                    Lyric syntax, parsing and validation (shared with the web editor)
  syntax.ts                    classifyLyricLine: the only code that decides what a line is
  parse.ts                     parseLyrics: lines, songs, JSON roles, @khen-allow, @khen-*-note
  validate.ts                  validateLyricsDocument, validateSecondaryAlignment, applyAcknowledgements
  diagnostics.ts               LyricDiagnostic type and isBlocking
scripts/
  khen-ppt.ts                  Entry point: dispatches commands, prints output, sets the exit code
  cli/args.ts                  Argument parsing and --help text
  cli/workflow.ts              prepare, check, analyze, generate; the version 2 report; summarizeReport
  cli/inline-overrides.ts      Key/value checks for inline JSON overrides; override-schema output
  cli/text-overflow.ts         Playwright measurement for TEXT_WRAP / TEXT_NEAR_BOUNDARY
  cli/derive-live.ts           derive-live: onsite lyrics file -> live baseline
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
   errors from the secondary file, and `validateSecondaryAlignment`.
3. Resolve `--section-preset` selectors to song numbers (no match or several
   matches is an error), load preset and `--config`, merge deck and song JSON,
   and record the preset each song is laid out with. Song JSON that is ignored
   (and does more than repeat the deck preset) is `SONG_SETTINGS_IGNORED`.

Then:

- `checkWorkflow` builds the report from those diagnostics. No slides, no browser.
- `analyzeWorkflow` stops with `rendered: false` if there is any error. Otherwise
  it lays out slides with `createPptInstance`, runs the overflow detector,
  translates its line numbers to file line numbers (`toFileLineNumbers`) and
  optionally renders the preview grid.
- `generateWorkflow` runs the analysis and writes the PPTX only when `report.ok`.

`buildReport` applies `@khen-allow` acknowledgements and splits diagnostics
into `errors`, `warnings` (unacknowledged), `acknowledged` and `info`.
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

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run lint`,
`npm run type-check` and `npm test` on Node 22. Jest tests replace the
Playwright overflow detector with a stub (`textOverflowDetector` option,
`noOverflowDetector` in `__tests__/helpers/slide-digest.ts`), so they do not
need a browser.

`npm run test:cli` is not part of CI because it needs Playwright Chromium.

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

- A slide-scope override that changes the number of lines per textbox or
  textboxes per slide (`lineCountPerTextbox`, `textboxCountPerContentPerSlide`)
  can mis-paginate the following slides. Font, size and colour overrides are safe.
- Overflow detection (`TEXT_WRAP`, `TEXT_NEAR_BOUNDARY`) measures text in
  Chromium with the fonts installed on the machine. Results differ between
  machines; this is why an unused `@khen-allow` is `info`, not a warning.
- `batch` runs every variant on the same input. Deck and song JSON in the file
  (for example `presetChosen`) apply to every variant, so a live variant of an
  onsite file can keep onsite settings. Use `derive-live` to make a live file.
