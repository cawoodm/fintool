# FinTool

**[User guide (with screenshots) →](https://github.com/cawoodm/fintool/wiki)** — also linked from the **?** icon in the app. Source: [`docs/wiki/`](docs/wiki/README.md), published to the wiki automatically by the *Wiki* GitHub Action (or `npm run wiki:publish`).

A personal finance overview with AI chat.

You can host the site yourself or try it out at: https://cawoodm.github.io/fintool

![Overview tab](docs/screenshots/overview.png)

---

## Highlights

- **Drop in your CSVs and go.** Two files — `income.csv` and `payments.csv` (categories are calculated from them) — with the headers you'd already export from a spreadsheet. Drag them onto the page; they're stored in your browser's localStorage.
- **Four views on the same data.** Overview KPIs and balance trend, Categories with pie + stacked bar, Payments as a fully-filterable table, and a Chat tab that talks to your data.
- **Global Date Range.** Filter every tab and every chat send to _Last 6 / 12 / 24 months_ or _All time_ with one dropdown in the top bar.
- **Talk to your data.** The Chat tab calls Claude directly from the browser. Multi-turn conversations persist across reloads. Aggregated payment data and prompt caching keep follow-up turns under common rate limits.
- **Cost preview.** Live token + price estimate as you type — shows both the _first send_ (cache write) and _cached follow-up_ numbers so you know what each request costs before you press send.
- **Zero infrastructure.** Static Vite build. Open `npm run dev` and use it locally, or `npm run build` for a static host.

---

## Quick start

```sh
git clone https://github.com/cawoodm/fintool
cd fintool
npm install
npm run dev          # http://localhost:5173
```

The app starts empty. Two ways to load data:

1. **Try the demo data** — On first visit with no data, the app asks whether to import your own data or the demo data. You can also click the **Demo data** button (flask) in the topbar at any time. The anonymized demo data (Jan 2025 – Nov 2026) lives in [`demo/`](https://github.com/cawoodm/fintool/tree/main/demo) and is fetched at runtime.

2. **Import your own** — Click **Import** (or drag CSV files anywhere on the page). See [Data format](#data-format) below.

You don't need all 3 files and can begin chatting and viewing with only one file.

For the Chat tab, paste an Anthropic API key in the settings row. The key is stored in your browser only (`localStorage` under the `/fintool/` namespace) and used for direct browser-to-Anthropic requests via the `anthropic-dangerous-direct-browser-access` header.

---

## Tour

### Categories

Pie + stacked bar of expenses broken down by category, plus a sortable table that combines the categories rows with subcategory totals derived from your payments.

![Categories tab](docs/screenshots/categories.png)

### Payments

Every transaction, filterable by source, category, subcategory, date range, and full-text search. Column-level filters support `>100`, `<50`, `=0` for numeric columns and `>2026-11-08` or `2026-11-08 - 2026-11-12` for dates. Sum updates live with the filter.

![Payments tab](docs/screenshots/payments.png)

### Screenshot import

The camera button (or pasting an image anywhere on the page) opens the screenshot importer. Screenshots of the banking app's transaction list are OCR'd **locally** with Tesseract.js (WASM in a Web Worker).

1. Choose the **Source** (default `CC`) and **Period** (default: current month). Transactions dated outside the period are skipped.
2. Paste / pick one or more screenshots — each is read immediately. `Today` / `Yesterday` resolve against each image's *Taken on* date (default today); changing it, or the Period, re-parses without re-running OCR. Removing a screenshot removes its transactions.
3. Scroll through the transactions: edit Date / Text / Amount, optionally pick a **Category** and **SubCategory** (drop-downs of the values already used in payments.csv, or *Other…* to type a new one; the SubCategory list follows the Category — *Set all empty categories to …* fills every row that has no category yet), add Notes, or delete with the trash icon. Rows matching an existing payment (or each other) on **date + amount** are flagged as possible duplicates.
4. **Save to GitHub** appends the rows to `payments.csv` in the folder configured under Import → GitHub (token needs Contents read & write; repo must be private), then loads the updated file into the app and reloads.

The header's upload button also takes a **Cembra (Certo! Mastercard) statement CSV**: rows get Source `CC`, Text in the same style as existing CC rows (foreign-currency details stripped), the booking date as on the statement, refunds as negative amounts, and card repayments ("Ihre Zahlung") are skipped. Possible duplicates are flagged when an existing payment has the same amount within ±2 days.

**Automatic categories.** If the data folder contains a `mappings.csv` (`match,category,subcategory`), imported rows get their Category/SubCategory from the first row whose `match` fits the Text — PowerShell-style wildcards, case-insensitive, matching the whole Text (`coop*`, `*sbb*`, `spar *`). Rows show which rule matched; you can still change them. Uncheck **Push to GitHub** next to *Save* to keep the changes in this browser only; the header's sync button then shows ↑n and pushes them in one commit when clicked. The **magic wand** next to a transaction's delete button creates a new rule from it (Match = its Text, editable; Category/SubCategory = what the row has selected) and saves it as the first rule in `mappings.csv` on GitHub.

```
match,category,subcategory
coop*,Food,Groceries
*sbb*,Vehicles,Transport
```

Three screenshot layouts are recognised automatically: the credit-card app (date headings such as *Today* / *25 November 2026*), the **Sparkasse** app's *Transaction search* list (Source `SPARK`, amounts in EUR as shown, − = money out) and the **SGKB** account list (booking date on the line under each payee). SGKB transactions get Source `SGKB` regardless of the Source field, Text `<descriptor> <payee>` (e.g. `TWINT-Belastung Hans Muster`), and SGKB's sign convention (outgoing positive, incoming negative). If OCR drops the decimal point (`+3000` for `+ 30.00`), it is restored from SGKB's fixed two decimals and flagged; amounts that still can't be read are left empty and flagged.

Rows are appended to the raw file text, so existing bytes (BOM, CRLF, quoting) are untouched. Writes use the blob SHA as an optimistic lock: on conflict the file is refetched and re-appended (max 3 retries); if a concurrent write added a date+amount match you're asked to review again; after a lost response the file is checked before retrying so nothing is appended twice. All recognised text — merchant, location/descriptor and foreign amount (`EUR 16.87`) — goes into Text; Notes is left for you.

Only the saved CSV rows go to GitHub — never the image or OCR text. The Tesseract worker and WASM core are self-hosted (`vendor/tesseract/`, copied from `node_modules` at build); only the English language data (~10 MB, data not code) is fetched from jsDelivr on first use.

### Recategorize

The **Edit / recategorize** button on the Payments tab opens the import dialog with exactly the payments the table currently shows (search, Source, column and header filters all apply). Every field can be edited, the trash icon marks a payment for deletion, and categories can also be set in bulk (*Set all …*) or with **Apply mappings** (rules from `mappings.csv`). Saving rewrites only the changed rows in `payments.csv` (rows with only a new category get just those two fields rewritten; everything else stays byte-for-byte).

### Auto-sync

While the app is open (and the tab visible) it checks the configured GitHub folder once a minute and pulls in any CSV that changed there — e.g. a payments.csv updated from another device. Filters and the chat are kept; a short notice says what was pulled. Steady state costs one GitHub API request per minute; a rejected token pauses syncing until it is replaced.

### Chat

Pick which datasets the model sees (Payments / Categories / Income), watch the live token estimate update as you type, send. Conversations persist across reloads. Changing the Date Range or dataset selection drops an inline notice in the log instead of wiping history.

![Chat tab](docs/screenshots/chat.png)

Under the hood:

- **Payments are sent as a monthly aggregate** grouped by `(Month, Source, Category, SubCategory)` with summed amount and transaction count. Cuts the chat payload by ~78% vs raw transactions.
- **Cache breakpoint on the data block** so follow-up turns within five minutes cost ~10% on the cached portion (still counts toward TPM — that's why aggregation matters).
- **Live `count_tokens` preview** for the would-be next send, with per-model pricing baked in.

---

## Data format

The app expects three CSVs. Column names are matched exactly (extras allowed — they're ignored).

### `income.csv`

```
Month,Pensum,Wage,Net Income,Bank Balance,Expenses,Profit/loss,Balance Diff
01.01.2026,0.8,8000.00,6512.32,17563.38,6448.94,63.38,63.38
```

One row per month. `Month` is `DD.MM.YYYY` (Swiss/European format) — the day part is decorative; the row represents a month.

### Categories (calculated) and `reasons.csv`

Categories are not a file: FinTool calculates them from `payments.csv` (sum per month and category, share of the month, `vs 3M avg` = 1 − Expenses ÷ the category's average over the previous 3 months) and `income.csv` (the `Total` row's Net Income and difference). The only thing you write is a **Diff/Reason** note per month and category — edited with the pencil in the Categories tab and kept in an optional `reasons.csv`:

```
Month,Category,Reason
2026-01,Flat,Annual insurance paid
```

### `payments.csv`

```
Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual
SGKB,01.01.2026,Hausverwaltung Müller — Miete,1850.00,Flat,Rent,,,
```

One row per transaction. `Date` is `DD.MM.YYYY`. `Amount` is positive (direction is implied by category).

Currency parsing is lenient — `CHF`, commas, and whitespace are stripped.

---

## Architecture

Vanilla JS ES modules served by Vite. PapaParse and Chart.js are loaded from CDN. No framework, no build step beyond what Vite provides for hot reload.

```
js/
├── app.js        entry point; owns the global state object, wires tabs and the Date Range filter
├── parsers.js    CSV loaders (loadIncome/Categories/Payments) reading from localStorage, date helpers, formatChf
├── tables.js     generic renderTable() factory — sort, search, column filters, 2000-row cap
├── charts.js     thin Chart.js wrappers; mount() destroys before re-create
├── chat.js       browser → Anthropic; multi-turn messages[], cache_control, count_tokens preview
├── importer.js   modal + drag-and-drop CSV importer; header validation per type
├── screenshot.js screenshot importer UI (paste → OCR → categorise → append to payments.csv)
├── ocr.js        Tesseract.js worker + canvas preprocessing (grayscale, dark-mode invert)
├── ccparser.js   layout-aware parser: OCR words → transactions (date headings, amount column)
├── paymentrows.js screenshot rows → payments.csv records, validation, date+amount duplicates, CSV append
├── github.js     Contents API: read CSVs; append to payments.csv with SHA-conflict retry
└── storage.js    localStorage wrapper, every key prefixed with /fintool/
```

All persistent state lives under a single namespace:

| Key                                                     | Stores                    |
| ------------------------------------------------------- | ------------------------- |
| `/fintool/anthropic_key`                                | Claude API key            |
| `/fintool/anthropic_model`                              | Last-used model           |
| `/fintool/chat_messages`                                | Persisted conversation    |
| `/fintool/chat_history`                                 | Recent prompts dropdown   |
| `/fintool/active_tab`                                   | Last-active tab on reload |
| `/fintool/income.csv` / `payments.csv` / `reasons.csv` / `mappings.csv` | Imported CSV text |

---

## Scripts

```sh
npm run dev       # Vite dev server on http://localhost:5173
npm run build     # Static dist/
npm run preview   # Serve dist/ locally

node examples/generate.mjs   # regenerate the 6-month example CSVs
```

Tests run with `npm test` (Vitest) — the suite covers the parsers and importer header validation, seeded from the six-month `examples/*.csv` fixtures. The `console.assert` calls in `app.js:main` warn in the browser console if row counts look unexpectedly low.

---

## Privacy

Everything that isn't a CSS or JS asset is local-first. CSVs live in `localStorage` (under `/fintool/`); the chat sends your data directly from the browser to `api.anthropic.com` with your API key. There is no fintool server.
