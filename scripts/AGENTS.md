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
lib/utils/ppt-generator/       Slide generation, shared by the web app and the CLI
  slide-planner.ts             planSlides: rendered lines + secondary lines + settings -> SlidePlan (pure)
  slide-writer.ts              writeSlidePlan: draws a SlidePlan with pptxgenjs
  ppt-generation.ts            createPptInstance: backgrounds, presentation, plan + write
  ppt-preview.ts               generatePreviewConfig / buildPreviewConfigFromPres: preview of a drawn deck
  line-to-slide-mapper.ts      Line-to-slide mappings from a plan (getLineMappingsFromPlan, LineToSlideMapper)
scripts/
  khen-ppt.ts                  Entry point: dispatches commands, prints output, sets the exit code
  cli/args.ts                  Argument parsing and --help text
  cli/workflow.ts              prepare, check, analyze, generate; the version 2 report; summarizeReport
  cli/inline-overrides.ts      Key/value checks for inline JSON overrides; override-schema output
  cli/text-overflow.ts         Playwright measurement for TEXT_WRAP / TEXT_NEAR_BOUNDARY
  cli/derive-live.ts           derive-live: onsite lyrics file -> live baseline (drops @khen-allow, @khen-onsite-*)
  cli/batch.ts                 --variant parsing and per-variant options
  cli/presets.ts               Preset IDs, display names, aliases
  cli/assets.ts                Embeds background images from public/ into settings
  preview-image-generator.ts   Renders the preview grid PNG with Playwright
  test-khen-ppt-cli.ts         npm run test:cli smoke test (shells out to the CLI)
  layout-compare.ts            Old-vs-new output comparison over a lyrics shelf (see below)
  generate-ppt-from-lyrics.ts  Legacy CLI, superseded by khen-ppt.ts. Do not extend it.
  presets/, samples/           JSON settings and sample lyrics used by the legacy CLI
__tests__/fixtures/lyrics/     Service files used by golden and contract tests
__tests__/fixtures/cli/        Older CLI fixtures (mixed-input, wrap-error, live-input)
__tests__/fixtures/layout-edge-cases/  Pagination corner cases for layout-compare.ts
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
   matches is an error), load preset and `--config` (a config `presetChosen`
   that differs from `--preset` is `PRESET_CONFLICT_WITH_CONFIG`, and the
   report names the `--preset` id), merge deck and song JSON,
   and record the preset each song is laid out with. Song JSON that is ignored
   (and does more than repeat the deck preset) is `SONG_SETTINGS_IGNORED`.

Then:

- `checkWorkflow` builds the report from those diagnostics. No slides, no browser.
- `analyzeWorkflow` stops with `rendered: false` if there is any error. Otherwise
  it lays out slides with `createPptInstance` (see Slide Layout below), takes
  the slide count, each song's slide range and the line mappings from the
  returned plan, runs the overflow detector,
  turns its warnings into report diagnostics (`toReportDiagnostic`: file line
  numbers, and a suggestion for `TEXT_WRAP` / `TEXT_NEAR_BOUNDARY` when the
  detector gave none) and optionally renders the preview grid.
- `generateWorkflow` runs the analysis and writes the PPTX only when `report.ok`.
  A blocked run writes no PPTX and leaves `outputs.pptx` absent; a file that an
  earlier run wrote to the same path is left untouched.

`buildReport` applies `@khen-allow` acknowledgements, sets `ok` with
`isBlocking` from `lib/lyrics/diagnostics.ts`, and splits diagnostics into
`errors`, `warnings` (unacknowledged), `acknowledged` and `info`. Song names
and presets in `sections` come from the parsed file and the resolved presets;
only slide ranges come from the slide plan.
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

The web app uses `lib/lyrics` for parsing and settings overrides. It also
computes `lyricWarnings` with `validateLyricsDocument`
(`lib/utils/ppt-generator/lyric-validation.ts`), but does not display them yet.

The secondary text of a cover slide comes from `getSecondaryCoverTitle` in
`syntax.ts`.

## Slide Layout

Slides are made in three steps, the same for the web app and the CLI
(`createPptInstance` in `lib/utils/ppt-generator/ppt-generation.ts`):

1. **Parse** (`lib/lyrics`): every rendered line with its `kind`.
2. **Plan** (`planSlides` in `slide-planner.ts`): a `SlidePlan`, plain data.
   Its `slides` list each slide's kind (cover, content, empty), why it was
   started, its song, PPTX section and background, and its textboxes with
   the main and secondary lines, their source line indices and the resolved
   settings (`DerivedPptConfig`) they are drawn with. `sections` lists the
   song and section lines, `lines` says for every line what it did and which
   slide was current (the line mappings), `songs` the named songs' line ranges.
3. **Write** (`writeSlidePlan` in `slide-writer.ts`): pptxgenjs calls only.
   Text options per textbox (position, font, colour, glow, ...) are built here.

Pagination in the planner: a slide has `lineCountPerTextbox ×
textboxCountPerContentPerSlide` line slots, textbox N holds the Nth group of
`lineCountPerTextbox` slots. A cursor walks the lines. A run of lyric lines
(at most one textbox worth; it stops at any other line) is placed at the
cursor and moves it on; it starts a new slide when the cursor is at a slide
start. Covers and `***` always start a slide; `**`, section lines and covers
move the cursor to the next slide start; metadata lines do nothing. Slide
overrides style the slide that starts at the next cover or lyric line.

To add a marker: give it a kind in `lib/lyrics/syntax.ts` (`classifyLyricLine`),
map the kind in `layoutKindOf` in `slide-planner.ts`, handle it in
`SlidePlanner.planLine` (state why it starts a slide, if it does), add a role
to `PlannedLineRole` and `LineType` if its lines need their own mapping type,
and add a case to `__tests__/slide-planner.test.ts`. The writer needs no change
unless the marker draws something new.

The planner reproduces the old generator's output exactly, including the
surprising cases. Each is marked `QUIRK_*` in `slide-planner.ts` with the fix
it would need; see Known Limitations. Read consumers (preview, CLI report,
overflow check) should take layout facts from the plan, not from pptxgenjs.
`buildPreviewConfigFromPres` is the one place that reads pptxgenjs internals,
to describe the drawn deck for the preview and the overflow check.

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

## Old-vs-New Layout Comparison

`scripts/layout-compare.ts` checks that a refactor leaves the output unchanged.
It runs every lyric file of a lyrics shelf (`version-3`, `version-2`,
`version-1`, `legacy-version`; a `*_secondary.txt` file is the secondary input
of its sibling) plus the lyric fixtures of this repo, including the edge cases
in `__tests__/fixtures/layout-edge-cases/`, through a reference checkout and
this one, with the four default presets (auto pinyin for the Chinese ones, and
the sibling secondary file when there is one). It compares the CLI report
(sections, line mappings, diagnostics), the overflow check's inputs, the
preview config of the web and CLI paths and every part of the written PPTX.
No browser is started; the whole sweep takes about two minutes.

```bash
git worktree add --detach ../khen-base origin/main && (cd ../khen-base && npm ci)
npx tsx scripts/layout-compare.ts --base ../khen-base --shelf ~/Projects/lyrics-shelf
npx tsx scripts/layout-compare.ts --base ../khen-base --only "version-3/2026" --full   # see what differs
```

Without `--base` it compares this checkout with itself, which must always be
identical (a determinism check). A file that throws is compared by its error.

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

Layout quirks, kept so the output does not change; each is one `QUIRK_*`
comment in `lib/utils/ppt-generator/slide-planner.ts`:

- A final newline leaves an empty last line, which the generator renders as one
  extra empty slide at the end of the deck. The golden snapshots include it.
  `--strict` does not report it. (`QUIRK_FINAL_NEWLINE`)
- A slide override placed between two lyric lines of the same slide starts a
  new slide at the next lyric line. (`QUIRK_OVERRIDE_MID_SLIDE`)
- A slide override with no lyric line after it in its song applies to the next
  song's cover slide. (`QUIRK_OVERRIDE_CARRIES_ACROSS_SONGS`)
- A slide-scope override that changes the number of lines per textbox or
  textboxes per slide (`lineCountPerTextbox`, `textboxCountPerContentPerSlide`)
  can mis-paginate the following slides. Font, size and colour overrides are
  safe. (`QUIRK_OVERRIDE_LINE_COUNTS`)
- A metadata line or marker inside an override's slide ends the override for
  the rest of that slide. (`QUIRK_OVERRIDE_ENDS_AT_ANY_LINE`)
- A metadata line between lyric lines of one textbox splits it into runs drawn
  at the same textbox position, on top of each other, and the slide does not
  fill up as expected. (`QUIRK_RUN_STARTS_INSIDE_TEXTBOX`)
- Lines above the first song (or section) share a slide with the lines below
  it, and a cover in the deck's first section does not end its slide.
  (`QUIRK_FIRST_SECTION_KEEPS_SLIDE`, `QUIRK_COVER_IN_FIRST_SECTION`)
- With per-song settings, a song whose slide size differs from the song before
  (or that follows an unnamed song) can put its first lyric line on the
  previous song's last slide. (`QUIRK_SONG_START_CURSOR`)
- A numbered section name (`--- 3. Verse`) sets the song number used by
  automatic numbering. (`QUIRK_NUMBERED_SECTION_SETS_SONG_NUMBER`)
- The line mapping of a `***` line points at the slide before the empty slide.
  (`QUIRK_EMPTY_SLIDE_LINE_POINTS_BACK`)
- Overflow detection (`TEXT_WRAP`, `TEXT_NEAR_BOUNDARY`) measures text in
  Chromium with the fonts installed on the machine. Results differ between
  machines; this is why an unused `@khen-allow` is `info`, not a warning.
- `batch` runs every variant on the same input. Deck and song JSON in the file
  (for example `presetChosen`) apply to every variant, so a live variant of an
  onsite file can keep onsite settings. Use `derive-live` to make a live file.
