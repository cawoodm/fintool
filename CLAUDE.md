# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```sh
npm run dev                 # Vite dev server at http://localhost:5173/
npm run build               # Static dist/
npm run preview             # Serve dist/ locally
npm run publish             # Build with --base=/fintool/, push dist/* into ../cawoodm.github.io/fintool/

node examples/generate.mjs  # Regenerate the six-month sample CSVs (deterministic, seeded)

npm test                    # Vitest — parsers + importer suites, seeded from examples/*.csv
npm run test:private        # …plus the real-data import fixtures in ../my-data/fintool/test-fixtures
npm run fixtures:ocr -- <dir>   # snapshot the app's OCR for new screenshot fixtures (<name>.ocr.json)
```

No linter. `console.assert` calls in `app.js:main` warn in the browser console when row counts look unexpectedly low.

## Import fixtures (screenshots / statements)

`tests/screenshots.test.js` runs every `<name>.expected.json` in `tests/fixtures/` (synthetic, public) and in the folders of `FINTOOL_PRIVATE_FIXTURES` (real bank data — lives only in the private `my-data` repo, `fintool/test-fixtures/`, never here). Screenshots are tested through their OCR snapshot `<name>.ocr.json` (made by `tests/tools/ocr-fixtures.mjs` with the app's own browser OCR pipeline), statements through the `.csv`. Expected values are ground truth read off the image/file; a known OCR misread of a text is recorded as `acceptText` (+ `ocrIssue`). When a screenshot is shared for testing: real data → private folder; add a synthetic look-alike to `tests/fixtures/` for CI.

## Versioning (always)

After every completed, committed task: bump `package.json` `version` (semver — patch for fixes/tweaks, minor for new features), add a dated entry at the top of `CHANGELOG.md`, run `npm install --package-lock-only` so `package-lock.json` matches, and report the new version to the user (in summaries give the version number, not commit IDs). Every version must have its entry — the changelog is shown in the app when the version is clicked (`CHANGELOG.md?raw`). The version is shown next to the FinTool title (`__APP_VERSION__`, injected by `vite.config.js`).

## Architecture

Single-page vanilla-JS ES modules served by Vite. `index.html` loads PapaParse, Chart.js, and `marked` from CDN. No framework.

**Modules and ownership:**

- `js/app.js` — entry point. Owns the global `state` object: `{ income, categories, payments, rendered, tables, dateRange, chatDatasets }`. Tabs render lazily on first click via `state.rendered[name]`. `window.__data` exposes state for console debugging.
- `js/parsers.js` — CSV loaders (`loadIncome`, `loadCategories`, `loadPayments`) that read **exclusively from localStorage** and throw `NoDataError` when a slot is empty; date helpers (`parsePeriod`, `parseEuropeanDate` — DD.MM.YYYY only); the global date-range filters (`filterByDateString` for ISO dates, `filterByMonthIso` for YYYY-MM month strings).
- `js/tables.js` — generic `renderTable(container, rows, columns, opts)` factory returning `{ setGlobal, setExtraFilter, getVisible, refresh }`. 2000-row display cap; numeric column filters accept `>100 / <50 / =0`.
- `js/charts.js` — Chart.js wrappers. `mount(id, config)` destroys existing chart before creating — charts are replaced, not updated.
- `js/importer.js` — drag-and-drop modal + window-level overlay. Header signatures in `EXPECTED_HEADERS` must stay in sync with the parsers.
- `js/providers.js` — provider abstraction for chat. Two providers (`anthropic`, `openrouter`) behind one interface (`buildRequest` / `parseResponse` / `estimateInputTokens` / `getInputPrice`). `chat.js` builds a provider-neutral payload and each provider translates it: Anthropic passes through `/v1/messages` with `cache_control`; OpenRouter flattens to OpenAI `/chat/completions` (no caching). Anthropic estimates via `count_tokens`; OpenRouter via a `chars/4` heuristic. Curated model lists + per-model input prices live here.
- `js/chat.js` — direct browser → the active provider (Anthropic or OpenRouter, via `js/providers.js`). Owns conversation state (see Chat section below).
- `js/screenshot.js` + `js/ocr.js` + `js/ccparser.js` + `js/paymentrows.js` — screenshot importer (topbar camera button, or paste an image anywhere). User picks Source (default `CC`) and Period (month); screenshots are OCR'd as soon as they are added (`processQueue`, one worker, picks up images added mid-run) with local Tesseract.js, and each image keeps its OCR result so Taken-on/Period changes just re-parse; `ccparser.js` regroups OCR words into visual rows by bbox (never trusts reading order), then `detectLayout` picks a parser: card app (date headings → primary merchant + right-column amount → secondary details / pending / foreign amount) or SGKB account list (≥2 rows starting `DD.MM.YYYY`; payee + signed amount, date on the next line; returns `source: 'SGKB'`, which overrides the Source field per row; '-' → positive, '+' → negative to match existing SGKB rows). Test fixtures must stay synthetic — never real payees. Category and SubCategory are optional `combo()` controls — a `<select>` of values already in payments.csv plus "Other…" which swaps in a text box (SubCategory options follow the chosen Category; *Set all empty categories* fills only rows without a category); duplicates are date+amount matches. `github.js:appendPayments` appends rows to the **raw text** of `<github_url path>/payments.csv` (preserving BOM/CRLF; `base64ToUtf8` uses `ignoreBOM: true` for this) with SHA-conflict retry, then the new text is written to the `payments.csv` storage slot and the page reloads. Tesseract worker/core are copied from node_modules into `vendor/tesseract/` (gitignored) by the `vendor-tesseract` Vite plugin.
- `js/cembracsv.js` — Cembra (Certo! Mastercard) statement CSV import, accepted by the same import dialog (header upload button; pick, drop or paste a `.csv`). `isCembraCsv` checks the header (`Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)`); `parseCembraCsv` returns transactions in the parseScreenshot shape with `source: 'CC'`: Text = Description with spaces collapsed and the FX tail (`MM/DD/YY  12,35 EUR FX…`) removed, Date = the booking date (DD-MM-YYYY), as on the statement — the tail's transaction date is ignored, Debit → +, Credit → − (refund), card repayments (`Ihre Zahlung`) skipped and counted. In the dialog a CSV is an entry in `state.images` with `kind: 'csv'` (parsed immediately, no OCR). Duplicate check against existing payments matches the same amount within ±2 days (`findDuplicates(..., { days })`); within one import, only the exact date.
- Category spelling: the importer treats names that differ only in case / spacing / a trailing plural `s` as one category (`categoryKey`), and always uses the existing spelling with the most rows (`canonicalCategory`) — in the drop-downs, for Other…, Set all, mappings and on save — so variants like `Extras` next to `Extra` can't be re-created. Subcategories get the same treatment per category (`canonicalSub`, `state.subCanonical`: Extra → `Gifts`, not `Gift`). A category/subcategory typed via Other… is registered at once (`registerValues`) and the rows are redrawn, so it's offered in every drop-down of the dialog (rows and Set all).
- `js/recategorize.js` + recategorize mode of the import dialog — Payments tab "Recategorize" opens the dialog (`openRecategorize(state.tables.payments.getVisible())`) with exactly the rows the table shows. `state.mode = 'recat'`: setup hidden, Date/Text/Amount/Notes read-only, only Category/SubCategory editable (Set all empty, Other…, canonical spelling, "Apply mappings" overwrites from mappings.csv), trash = leave that payment as is, only changed rows are saved. `applyRecategorization(text, changes)` finds each payment in the latest payments.csv by content (`paymentKey`: Source, Date, Text, Amount, Category with empty ≡ Unclassified, SubCategory; identical rows consumed one by one) and rewrites only fields 5–6 of that line via raw-field splitting (other bytes untouched); not-found rows are reported. Saved with `updateRepoCsv` (SHA retry), then categories.csv is recomputed for the affected months; without a GitHub folder it changes local storage only.
- Dialog list: `renderRows` always sorts `state.rows` by date ascending (stable) before drawing (indices/#numbers follow that order; a changed date re-sorts). The "Duplicates only (n)" pill (`state.dupOnly`) shows just rows with a `dup` flag — view filter only, hidden rows are still imported/kept. A search box above the list (`state.search`, `rowMatchesSearch`: every word must appear in some field — date ISO or DD.MM.YYYY, Text, Amount, Category (empty = Unclassified), SubCategory, Notes, Source) narrows the view the same way; `visibleRows()` = both filters. "Set all shown categories to" (`setVisibleCategories`) overwrites the category of exactly the visible rows (unlike "Set all empty", which fills only empty ones). In recat mode the dup flag means another payments.csv row with the same amount within ±2 days (the payment's own exact match is removed from the list).
- `js/mappings.js` — automatic categorisation for both importers from `mappings.csv` in the GitHub data folder (`match,category,subcategory`; optional file). `match` is a PowerShell `-like` wildcard (case-insensitive, `*`/`?`, whole Text); the first matching row in file order wins. Loaded by Import → GitHub / Refresh (`fetchGithubCsvs` → `mappings` slot), auto-sync (`listDataFolder` includes it; stored, no re-render) and freshly when an import starts (`loadGithubExisting`). `screenshot.js:applyMapping` only fills rows without a category and marks them (`row.mapped` → "Category from mapping …" chip, cleared on manual change / Set all). Magic-wand button on every dialog row (`openRuleDialog`): Match defaults to the row's Text, Category/SubCategory to the row's; `addMappingRule` puts the rule first (after the header; same `match` replaces) and it is saved via `updateRepoCsv(..., { createIfMissing: true })` (local storage only without a GitHub folder), then applied to that row and to rows without a category (`applyRuleToRows`). The real rules contain family names — keep them out of this public repo; tests use synthetic rules.
- GitHub token handling: `github.js` strips invisible chars (`cleanToken`), remembers tokens that got a 401 (`github_pat_rejected`, hashed) so share links can't restore them, and shows a fingerprint in 401 errors; the Import dialog re-reads URL/token from storage on open and on `storage` events.
- Filter persistence: every filter survives reloads. Global header filters → `global_filters`; tab controls (search boxes, `cat-from/to/dimension`, `pay-source`) → `tab_filters` keyed by element id (`restoreControl` / `rememberControl` in app.js); per-table column filters + sort → `table_state_<key>` via `renderTable(..., { persistKey })`; chat dataset checkboxes → `chat_datasets`. New filters must be wired the same way.
- `js/income.js` — "+ Add income" dialog on the Income tab: one row per month in income.csv (`01.MM.YYYY`); prefills Pensum/Wage from the previous row and Expenses from categories.csv's `Total`, computes Profit/loss (Net Income − Expenses) and Balance Diff (Bank Balance − previous month's); refuses a month that already exists. Saves via `github.js:appendCsvLine` (generic safe append: fresh read, raw-text append, SHA retry) or, without a GitHub folder, to local storage only.
- `tables.js` column option `filterSelect: true` renders the column filter as a drop-down of the column's values + "(none)" + "Other…" (text box); drop-down picks are stored with an `EXACT` prefix and match exactly, typed text matches "contains". Used for Payments Source/Category/SubCategory.
- `js/categorysync.js` — keeps categories.csv in step with payments.csv. After a screenshot save, `screenshot.js` calls `github.js:updateRepoCsv` with `recomputeCategories(text, payments, months, netIncome)` for the months that got new payments: each category's Expenses = sum of that month's payments.csv `Amount` (rows without Amount ignored; categories not in categories.csv → `Unclassified`), `%` = share, Total = sum · 1 · Net Income (income.csv) · Net Income − sum. `Vs 3M Avg` (7th column, split out of `Income` on category rows; `1 − Expenses ÷ avg(previous 3 months)`, `-` when that average is 0) is recomputed for the month and the 3 months after it; `splitVs3mColumn` migrates a 6-column file. Per-category `Income` (legacy) and `Diff/Reason` notes are kept; other months stay byte-for-byte; a new month gets the file's own categories in the file's order. Recomputing overwrites manual adjustments in that month (by design, user decision). categories.csv is also exported from Excel (`excel/macros.vbs`, Overview sheet A–F): that export writes only 6 columns.
- `js/sync.js` — background auto-sync started after `main()`: every 60 s while the tab is visible (and on returning to it) it lists the GitHub data folder (1 request; blob SHAs remembered in `sync_seen`), downloads only files whose SHA changed, applies them only if the content differs (BOM ignored) and the header validates, then `app.js:reloadData` reloads state and `invalidateAndRerender`s (filters are kept) and shows a toast. A 401 pauses it until the token changes.
- `js/storage.js` — thin wrapper around `localStorage` that prefixes every key with `/fintool/`. **Every persistent value must go through this wrapper** — no direct `localStorage.*` calls elsewhere.

## Three patterns that cross module boundaries

### 1. Global Date Range filter

`state.dateRange = { preset, from, to, start, end }` is the single source of truth for what data the user sees. Set via the From/To month inputs (`#date-from`/`#date-to`) in `index.html`'s topbar — `preset` is `'custom'` (or `'all'` when both are empty; an empty side is unbounded). Every renderer (`renderOverview`, `renderIncomeTab`, `renderPaymentsTab`, `renderCategoriesTab` defaults, and the chat serializers) reads `state.dateRange` and filters through `filterByDateString` / `filterByMonthIso`. Changing either input invalidates `state.rendered` (keeping `chat` rendered to preserve listeners) and calls `noteContextChange()` in chat.js to drop an inline notice in the chat log.

### 2. Chat conversation flow

Module-level `messages = []` in chat.js, persisted to `/fintool/chat_messages`. Loaded and re-rendered into `#chat-log` in `initChat`. Three control paths:

- **`clearConversation(notice?)`** — full wipe, used only by the manual _Clear chat_ button.
- **`noteContextChange(notice)`** — preserves history; bumps `sendGeneration` to invalidate any in-flight send; appends an italic notice in the log. Called from the Date Range dropdown (in app.js) and dataset checkbox toggles (in chat.js).
- **`sendInFlight` + `sendGeneration`** — serialize sends; a response whose `myGen !== sendGeneration` at commit time is discarded.

### 3. Chat payload assembly

`buildSystemBlocks()` constructs a two-block system message: a stable persona, then a single cacheable data block (`cache_control: { type: 'ephemeral' }`) containing whichever of `income / categories / payments` the user checked in `state.chatDatasets`. **Payments is shipped as a monthly aggregate**, grouped by `(Month, Category, SubCategory)` with summed Amount and Count — see `buildPaymentsCsv`. The `Source` column (paying account) is intentionally not sent. This is critical: raw rows are ~8K tokens, the aggregate is ~2K, which keeps consecutive sends under typical 10K-input-TPM limits.

`buildPayload({ model, pendingQuestion })` is used for both `/v1/messages` sends **and** `/v1/messages/count_tokens` previews. The cost preview path destructures `max_tokens` out before posting (count_tokens rejects it). Pricing table in `INPUT_PRICE_PER_1M` — keep in sync with `shared/models.md` semantics.

The active provider is chosen via the `#chat-provider` dropdown (persisted to `/fintool/provider`, default `anthropic`). Each provider has its own key (`anthropic_key` / `openrouter_key`) and last-model (`anthropic_model` / `openrouter_model`); OpenRouter also supports a free-text model slug (`openrouter_model_custom`) that overrides the dropdown. Prompt caching and the `count_tokens` cost preview are Anthropic-only — OpenRouter uses a local heuristic estimate and never sends `cache_control`. OpenRouter requests set `usage: { include: true }`, so the response reports the actual USD credit cost in `usage.cost`; that value is normalized onto the neutral `usage.cost` field and shown in the per-message meta line (Anthropic `/v1/messages` reports no dollar cost, so its `usage.cost` is `null`).

**Files API is intentionally not used.** `POST /v1/files` does not honor `anthropic-dangerous-direct-browser-access` — preflight is CORS-blocked. The legacy `payments_file_id` key is cleared at chat.js module load.

## Data files

- `examples/*.csv` — checked-in six-month sample data. Single source of truth for two consumers: (a) the **Demo data** button (and first-visit prompt) fetches them at runtime from `/examples/` — `vite.config.js` has a `closeBundle` plugin that copies them into `dist/examples/` so prod builds serve them too; (b) the Vitest suite seeds them into localStorage as fixtures. `examples/generate.mjs` re-emits them deterministically.
- `data/*.csv` — gitignored. Holds the maintainer's real private CSVs. **The app never reads this directory.** It's purely a place humans can stash files they intend to drag-import.
- `exampledata/` no longer exists; ignore any leftover references.

Loaders read localStorage only. On first visit with empty storage, `main()` catches `NoDataError` and triggers a one-shot demo-data prompt (host-agnostic).

Date format is **DD.MM.YYYY** in `income.csv:Month` (interpreted as month-of-year) and `payments.csv:Date`. `categories.csv:Month` uses ISO `YYYY-MM`. Currency parsing strips `CHF`, commas, and whitespace; null/undefined returns `null` (rendered as empty cells, ignored by Chart.js).

## Publishing

`npm run publish` runs `ci/publish.ps1` (PowerShell — required because `vite build --base=/fintool/` is mangled by git-bash's MSYS path translation). The script builds, then copies `dist/*` into a sibling `../cawoodm.github.io/fintool/` working tree and commits with `fintool-{version}-{yyyyMMddHHmm}`. First run creates the `fintool/` subfolder in the github.io repo. The git push is currently commented out — manual push after review.
