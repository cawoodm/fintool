# CHANGELOG

# 02.12.2026 (v0.44.0 – v0.44.0)

- **v0.44.0** · Import: the **Source** is no longer guessed from the screenshot or statement (no more automatic SGKB / SPARK / CC). Pick it from a drop-down of the sources in your payments (or *Other…*); nothing is pre-selected the first time, afterwards your last choice is remembered. Each transaction can still get its own Source

# 01.12.2026 (v0.43.0 – v0.43.1)

- **v0.43.1** · Importing also pushes in the background: Save stores the transactions here, closes at once and the push runs while you keep working (sync icon spins, message when done; a failed push stays queued). The checkbox is now just **Push**
- **v0.43.0** · Overview: the **savings rate** counts Pension payments as saving, not spending (expenses minus the month's Pension category); the misleading "(12m)" is gone from the tiles — they always cover the months selected in the header

# 30.11.2026 (v0.35.0 – v0.42.1)

- **v0.42.1** · Edit payment (pencil): Source, Category and SubCategory are drop-downs of the existing values (plus "Other…" to type a new one), like in the import dialog; SubCategory follows the chosen Category
- **v0.42.0** · Payments Date filter understands ranges: `>2026-11-08`, `<=2026-11` (a month or year counts as a whole), `2026-11-08 - 2026-11-12` (also `..` or `8.11.2026 - 12.11.2026`; inclusive). Other text still filters by "contains"
- **v0.41.0** · Editing payments (pencil, or Edit / recategorize) no longer waits for GitHub: the change is saved here, the dialog closes at once and the push runs in the background — the sync icon spins and a message shows the result (a failed push stays queued for the sync button)
- **v0.40.3** · Payments table: amounts are coloured as bank debits/credits — positive (money out) red, "-" (money in, refunds) green; same for Actual
- **v0.40.2** · The user guide is published to the GitHub wiki automatically (GitHub Action) whenever it changes on main
- **v0.40.1** · The **?** icon now opens the user guide in the project's GitHub wiki (github.com/cawoodm/fintool/wiki)
- **v0.40.0** · New **Backup** button (archive box in the header): saves payments, income, mapping rules and notes as one ZIP — as a **download**, or to **Google Drive** (folder "FinTool backups", one file per backup; FinTool only gets access to files it created). Google Drive needs a one-time Google client ID — see the Backup page of the user guide
- **v0.39.0** · New **Actual** field in the import and Edit / recategorize dialogs (and the payment editor): for Salary, Transfer and other moved money, leave Amount empty and fill Actual. Such entries are now shown in the Payments table (new Actual column) and can be edited, but don't count as spending
- **v0.38.0** · categories.csv is gone: the Categories tab is now **calculated** from payments.csv (sums, shares, vs 3M avg) and income.csv (Total row), so it's always in step — no more recomputing after imports or edits. Every category gets its own row (e.g. Insurance is no longer folded into Unclassified). The only thing you write is the **Diff/Reason** note: click a category row → pencil; notes are kept in a small reasons.csv in the data folder
- **v0.37.0** · First start: a welcome dialog asks whether to **Import my data** (the Import dialog as before) or **Import demo data** (the anonymized demo, read-only)
- **v0.36.0** · Import / Edit dialog: every transaction has its own **Source** drop-down (next to the date). It's pre-filled with the detected source (SGKB, SPARK, CC statement) or the Source chosen at the top, and can be changed per transaction — also when editing existing payments
- **v0.35.0** · Income table: click a row to get a pencil and a trash icon. The pencil edits that month (same form as "+ Add income"), the trash deletes it after a confirmation; the next month's Balance Diff is recalculated either way. Saved to GitHub like Add income

# 29.11.2026 (v0.16.2 – v0.34.0)

- **v0.34.0** · The Demo data button now switches FinTool to the public demo folder (github.com/cawoodm/fintool/tree/main/demo) and removes your token from the browser — one data source at a time, and nothing can be written, so demo and real data can't get mixed. The confirmation says how to get back (Import → GitHub with your folder URL and token, or your share link) and warns about changes not pushed yet. Replaces the "Back to my data" demo mode from v0.33.1. Without a token the editors show "read-only" and Push to GitHub is disabled
- **v0.33.2** · Demo data: payments and categories now have notes again (made-up ones like "Weekly shop" or "School trip", about one payment in six) instead of none
- **v0.33.1** · Fix: the Demo data button showed your own data again after a few seconds (auto-sync pulled it back) and could mix demo payments with your real categories. The demo is now a proper mode: while it's shown, nothing is synced with or saved to your GitHub folder, and the header shows **Demo data · Back to my data** to return
- **v0.33.0** · The Demo data button (flask) now loads the anonymized demo data — about 2,250 payments from January 2025 to November 2026, with income, categories and mapping rules — instead of the small six-month sample. The demo data was cut to half (the older half dropped)
- **v0.32.2** · Without a token, files are read from raw.githubusercontent.com instead of the GitHub API — public data folders load reliably (the anonymous API limit of 60 requests/hour is shared by everyone on the same network)
- **v0.32.1** · Demo data now lives in this repository (`demo/`) and can be loaded with Import → GitHub `https://github.com/cawoodm/fintool/tree/main/demo` — no token needed for a public repository. Without a token, auto-sync checks every 10 minutes (GitHub's limit for anonymous use) and "Push to GitHub" starts unchecked
- **v0.32.0** · New user guide with screenshots (demo data) for every feature — getting started, the tabs, editing payments, importing, mapping rules, saving & sync, chat, data files. Opened with the new **?** icon in the header
- **v0.31.4** · Share link: the link now stays in the address bar after it's opened, so "Add to Home Screen" on iPhone/iPad keeps the credentials. It's removed only when it no longer matches your settings — when you change the token (or URL / an API key) or decline the link. A link that was already handled never asks again (e.g. a home-screen icon that always opens it)
- **v0.31.3** · iPhone/iPad: "Add to Home Screen" now uses the FinTool icon (blue ₣) and suggests the name "FinTool" — iOS ignores SVG favicons and showed a plain letter tile. Browser tab title no longer shows an old version number
- **v0.31.2** · Income table: sorted by month, newest first, by default (a sort you pick by clicking a column header is still remembered)
- **v0.31.1** · Sparkasse screenshots: when OCR skips an amount (it happens to a lone amount line now and then), the app now re-reads just that part of the screenshot and usually recovers it — e.g. the −1.200,00 € that was missing before. Only if that fails too is the payment listed with an empty amount to fill in
- **v0.31.0** · New screenshot importer for the Sparkasse app ("Transaction search" list, light or dark): payments get Source SPARK, payee + purpose as Text (cut-off "…" tails dropped), the date of each card, and the amount in EUR as shown — "−" = money out (positive), green = money in (negative), like the existing SPARK rows. A payment whose amount couldn't be read is kept with an empty amount and a warning
- **v0.30.3** · The version next to the FinTool title now opens the changelog on GitHub in a new tab (instead of a pop-up in the app)
- **v0.30.2** · Import / Edit dialog: all inputs and drop-downs have the same height; on iPhone the date field was taller (and wider) than the fields next to it
- **v0.30.1** · Fix: auto-sync now notices when the data in this browser is no longer GitHub's (e.g. after "Demo data" or dragging in an older CSV) and pulls GitHub's files again within a minute — previously it only reacted to changes on GitHub, so a replaced local copy (e.g. missing all SPARK payments) stayed until a manual refresh
- **v0.30.0** · Income, Categories and Payments tables no longer have their own scroll bar: they scroll with the page, and the column headers (with the filters) stay visible just below the top bar
- **v0.30.0** · Drop-down column filters start with two special options: "(All)" and "(Blanks)" (rows where that column is empty)
- **v0.30.0** · New drop-down filters for Month and Category on the Categories table and Month on the Income table; the Payments "Source" filter above the table now also says "(All)"
- **v0.29.0** · Payments tab: "Recategorize" is now "Edit / recategorize" — the dialog works like the import dialog: date, text, amount, category, subcategory and notes can all be changed for every payment shown
- **v0.29.0** · The trash icon marks a payment for deletion (struck through, "Will be deleted"); click the undo icon to keep it. Nothing changes until you Save
- **v0.29.0** · Each changed payment shows what changed ("Amount: 115.96 → 11.11"); invalid values block saving
- **v0.29.0** · Saving honours "Push to GitHub" like everywhere else (one commit, categories.csv recomputed for the affected months). Payments whose only change is the category still get just those two fields rewritten
- **v0.28.0** · Payments table: click a row to select it — a pencil and a trash icon appear on it (click the row again to unselect)
- **v0.28.0** · Pencil: edit the payment's date, source, text, amount, category, subcategory and notes. Trash: delete it after a confirmation
- **v0.28.0** · Both have a "Push to GitHub" checkbox (checked by default): checked, the change is committed to payments.csv on GitHub at once (with categories.csv recomputed for the affected months); unchecked, it is saved in this browser and shows up as ↑n on the header sync button
- **v0.27.0** · Import / Recategorize: the button is now just "Save", with a "Push to GitHub" checkbox next to it (checked by default). Unchecked, the payments are saved in this browser only (categories updated locally too) and queued for a later push
- **v0.27.0** · The header sync button shows the sync state: ↑n = n payment changes not pushed yet (orange), ↓ = changes on GitHub that couldn't be pulled. Clicking it pushes the queued changes in one commit (applied on top of whatever is on GitHub by then, categories.csv recomputed), then pulls the latest data
- **v0.27.0** · Auto-sync keeps unpushed changes: when newer data is pulled from GitHub, the queued changes are re-applied on top of it. Auto-sync now also checks once right after the app starts
- **v0.26.1** · iPad: the import dialog no longer stays narrow after switching to another app and back. Its width now comes from the screen area itself instead of the viewport unit Safari can leave stale, and the dialog re-lays itself out whenever the page becomes visible again or is resized
- **v0.26.0** · Import / Recategorize: magnifying-glass button next to every transaction's Text — opens a Google search for that text in a new window (handy to find out what an unknown merchant is)
- **v0.25.0** · Import / Recategorize: search box above the transactions — filters on every field (date also as DD.MM.YYYY, text, amount, category incl. "Unclassified", subcategory, notes, source); several words must all match. Shows "n of m shown"; hidden transactions are still imported
- **v0.25.0** · New "Set all shown categories to" drop-down: sets the category of every transaction currently shown (after search and Duplicates only), overwriting existing categories. "Set all empty categories to" still fills only those without one
- **v0.24.0** · Import / Recategorize: new magic-wand button next to the delete button on every transaction. It opens a small dialog to create a mapping rule: Match is pre-filled with the transaction's Text (use * / ? as wildcards), Category and SubCategory with what is selected on the row. The rule is saved to mappings.csv on GitHub (created if missing) as the first rule, so it wins over older ones; a rule with the same match is replaced
- **v0.24.0** · The new rule is applied straight away to that transaction and to every transaction in the list without a category whose Text matches
- **v0.23.1** · Cembra CSV import: transactions now get the booking date from the statement instead of the transaction date hidden in the foreign-currency details (e.g. a toll booked 09.11 is no longer imported as 06.11)
- **v0.23.0** · Import / Recategorize: transactions are always listed by date, oldest first (also after adding files or changing a date)
- **v0.23.0** · New "Duplicates only (n)" pill above the list shows just the transactions flagged as possible duplicates; the others stay part of the import/recategorization and are only hidden
- **v0.23.0** · Recategorize now also flags possible duplicates: another payment with the same amount within ±2 days
- **v0.22.3** · Import / Recategorize: deleting a transaction (or any redraw of the list, e.g. after Set all empty, Apply mappings or a new category via Other…) keeps the scroll position instead of jumping back to the top of the dialog
- **v0.22.2** · Import / Recategorize: "Set all categories to" is now **"Set all empty categories to"** — it only fills transactions without a category, leaving ones you chose or that came from a mapping; it reports how many it filled and returns to "— none —"
- **v0.22.1** · Import / Recategorize: a new category or subcategory typed via "Other…" is immediately offered in every drop-down of the dialog (all rows and "Set all categories to")
- **v0.22.1** · Subcategories get one spelling per category, like categories: case / plural variants (e.g. Gift / Gifts under Extra) are shown and saved as the spelling used most
- **v0.22.1** · Data: merged subcategory spellings in payments.csv — Extra: Gift → Gifts, App → Apps; Vehicles: Fine → Fines; Other: Fines → Fine (23 rows)
- **v0.22.0** · Payments tab: **Recategorize** button opens the import dialog with exactly the payments the table currently shows (all filters applied). Change Category/SubCategory one by one, with "Set all categories to", or with **Apply mappings** (rules from mappings.csv); rows can be removed from the list to leave them unchanged
- **v0.22.0** · Saving rewrites only the Category/SubCategory of the changed payments in payments.csv (every other byte is kept; identical rows are handled one by one; payments changed elsewhere meanwhile are reported, not touched) and recomputes categories.csv for the affected months
- **v0.21.2** · Import: category names that differ only in case or a plural "s" (e.g. Extras / extra / Extra) count as one category. The drop-downs show only the existing spelling used most, and anything typed, set via Set all or coming from mappings.csv is saved with that spelling — so a duplicate like "Extras" can't be re-created
- **v0.21.2** · Data: the last "Extras" row in payments.csv (added by an import on 28.11.) was merged into "Extra"
- **v0.21.1** · Import dialog uses the full width up to 1200px, and each transaction's fields wrap by the space available: one line when wide (Date · Text · Amount · Category · SubCategory · Notes), two lines on tablets in portrait, four on phones — no more squeezed fields and overlapping labels on iPad. Full-screen sheet now only on phones
- **v0.21.0** · Automatic categories on import: screenshots and Cembra statements get Category/SubCategory from `mappings.csv` in the data folder (`match,category,subcategory`; PowerShell-style wildcards such as `coop*` or `*sbb*`, case-insensitive, first match wins). Each row shows the rule that matched and can still be changed
- **v0.21.0** · `mappings.csv` is loaded with Import → GitHub, Refresh and auto-sync, and refreshed when an import starts; the file is optional
- **v0.20.1** · Import tests for screenshots and statements: every format has a fixture with hand-checked expected results — synthetic card-app (light/dark), SGKB list and Cembra CSV in this repo; the real SGKB screenshot and Cembra statement in the private data repo (`npm run test:private`)
- **v0.20.1** · SGKB parser: an amount that sits between the payee and the date line (instead of on the payee line) is now matched to the payee above it
- **v0.20.0** · The header's camera button is now an upload button: the import dialog takes screenshots **and Cembra (Certo! Mastercard) statement CSVs** (pick, drop or paste)
- **v0.20.0** · Statement rows get Source CC and follow the existing CC rows: Text without the foreign-currency details, the transaction date for foreign purchases (else the booking date), refunds negative; card repayments ("Ihre Zahlung") are skipped and counted
- **v0.20.0** · Possible duplicates now also match the same amount within ±2 days of an existing payment (screenshots and statements often date a purchase a day apart)
- **v0.19.1** · Tables: the first click on any column header sorts descending (largest / newest / Z first), the second click ascending; empty cells stay at the bottom either way
- **v0.19.0** · categories.csv: the comparison with the previous 3 months (1 − Expenses ÷ their average) is split out of the Income column into its own last column, `Vs 3M Avg`; Income on category rows is now empty (Total rows keep Net Income). Existing data was migrated (293 values moved)
- **v0.19.0** · Categories tab shows it as `vs 3M avg` — e.g. `+22%` (red) = 22% above the 3-month average, `−69%` (green) = below
- **v0.19.0** · When a screenshot import recomputes a month in categories.csv, `Vs 3M Avg` is recalculated for that month and the 3 months after it
- **v0.18.0** · Saving a screenshot import now also updates categories.csv on GitHub: every month that got new payments is recomputed from payments.csv (each category = sum of its payments, unknown categories → Unclassified, % recalculated, Total row = sum, Net Income from income.csv and their difference). Notes in Diff/Reason and the per-category Income value are kept; other months are untouched. Note: this replaces manual adjustments in a recomputed month
- **v0.17.1** · Click the version next to the FinTool title to see this changelog in the app
- **v0.17.1** · Categories table: subcategory rows (computed from payments.csv, since categories.csv has none) no longer show "(from payments)" in Diff/Reason — they are indented under their category instead, and Diff/Reason only shows your own notes
- **v0.17.0** · Payments table: the Source, Category and SubCategory column filters are drop-downs of the values in the table (plus "(none)"), with "Other…" to type free text; saved across sessions like the other filters
- **v0.17.0** · Income tab: "+ Add income" adds a month to income.csv (on GitHub, or locally without a GitHub folder). Pensum/Wage are carried over, Expenses comes from categories.csv's Total, Profit/loss and Balance Diff are calculated; an existing month is refused
- **v0.17.0** · Phones: header month pickers no longer cut off ("December 2(")
- **v0.16.2** · Charts fill a fixed-height box (340px, 280px on tablets/phones) instead of keeping a 2:1 aspect ratio — on iPad the "spend per month" bars were squeezed into a thin strip
- **v0.16.2** · Spend-per-month chart: compact legend below the chart, horizontal month labels, and the y-axis starts at 0 unless negative amounts are material

# 28.11.2026 (v0.12.1 – v0.16.1)

- **v0.16.1** · Payments tab: removed the local Category, SubCategory and From/To filters (the global header filters cover them); Source and search remain. Saved values for the removed filters are cleaned up
- **v0.16.0** · Auto-sync: while the app is open it checks the GitHub data folder every minute (and when you return to the tab) and pulls in any changed CSV, keeping filters and chat; a short notice says what was pulled. One API request per minute when nothing changed; a rejected token pauses it until replaced
- **v0.15.0** · Payments tab: Category and SubCategory drop-down filters next to Source (SubCategory lists only the chosen category's subcategories; "(none)" finds rows without a subcategory); both persist across sessions and combine with the global header filters
- **v0.14.0** · All filters persist across sessions: tab search boxes, Categories chart dimension/From/To, Payments Source/From/To, every table's column filters and sort order, and the Chat dataset checkboxes (global Date Range / Category / SubCategory already did)
- **v0.13.6** · CLAUDE.md: every completed task bumps the version, updates the changelog and reports the version
- **v0.13.5** · Phones: no more auto-zoom that cut off the right side of the page. Viewport is capped at scale 1 and form fields are 16px on small screens (iOS Safari zooms into smaller fields on focus)
- **v0.13.4** · Import → GitHub: ✕ inside the token field clears it (and the saved token) in one click
- **v0.13.3** · Screenshot import: as soon as screenshots are selected the setup (Source, Period, drop zone, thumbnails, raw OCR) collapses and the dialog shows only the transactions; a one-line bar keeps "＋ Add screenshots" and "Screenshots & settings" to reopen the setup
- **v0.13.2** · SGKB: when OCR drops the decimal point (e.g. "+3000" for "+ 30.00"), the amount is restored from SGKB's fixed two decimals (→ -30.00, money in) and flagged for checking, instead of being left empty
- **v0.13.1** · SGKB sign handling made explicit: "+" (money in) is saved negative and "−" (money out) positive, matching payments.csv; an amount whose sign OCR didn't recognise is flagged instead of silently treated as money out
- **v0.13.1** · Review list labels negative amounts "Money in"
- **v0.13.0** · Screenshot import recognises the SGKB (St.Galler Kantonalbank) account list: date from the line under each payee, Text = "<descriptor> <payee>", outgoing amounts positive / incoming negative (as in existing SGKB rows), and those transactions get Source SGKB automatically
- **v0.13.0** · An amount OCR can't read reliably (e.g. "+3000" for "+ 30.00") is left empty and flagged instead of guessed
- **v0.12.10** · Screenshot import puts all recognised text (merchant, location/descriptor, foreign amount) into Text; Notes is left empty
- **v0.12.9** · Screenshot import on iPhone: full-screen sheet sized to the visible viewport (dvh) with a fixed header (✕ close) and a fixed footer (Cancel / Save to GitHub) plus safe-area padding — only the list scrolls, so neither button can end up off-screen
- **v0.12.9** · New Cancel button discards the import (asks first if there are transactions); ✕ just closes and keeps your work; the OCR stop button is now "Stop reading"
- **v0.12.8** · Duplicate warnings show the date and amount of the possible duplicate, e.g. "Possible duplicate: 25.11.2026 · CHF 8.90 · SGKB …"
- **v0.12.7** · Fix: GitHub token kept getting lost/replaced. Import → GitHub now always shows the currently saved token (also across tabs) instead of a copy from page load; importing with an empty token field no longer deletes the saved token; share links ask explicitly before replacing a saved token and never re-import a token GitHub already rejected; the browser is asked to keep storage persistent
- **v0.12.7** · "Set all categories to" applies immediately — no Apply button or confirm
- **v0.12.7** · Every Category / SubCategory drop-down has "Other…", which switches it to a text box (▾ returns to the list)
- **v0.12.6** · Screenshot import reads screenshots as soon as they are added — no "Read screenshots" button
- **v0.12.6** · Changing a screenshot's "Taken on" date or the Period re-parses it instantly; removing a screenshot removes its transactions
- **v0.12.5** · Import → GitHub: "Test token" button reports whether GitHub accepts the token, write access and whether payments.csv is readable
- **v0.12.5** · 401 errors show which token was sent (start…end and length) so it can be compared with GitHub's token list
- **v0.12.5** · Tokens are stripped of whitespace and invisible characters (e.g. from phone copy/paste) before use
- **v0.12.4** · Screenshot import: "Set all categories to …" applies one category to every transaction
- **v0.12.4** · SubCategory is a drop-down of the subcategories already used with the chosen category in payments.csv
- **v0.12.3** · GitHub token is shown in plain text in Import → GitHub and in the share-link import prompt (no autocapitalize/autocorrect on iOS)
- **v0.12.2** · Fix: share links could carry a stale GitHub token. The `#cfg=` hash is now removed after it is handled, so later reloads no longer re-offer (and restore) old values
- **v0.12.2** · GitHub URL/token typed in Import → GitHub are saved immediately, not only after a successful import
- **v0.12.1** · Version number shown next to the FinTool title
- **v0.12.1** · Screenshot import: Category is optional and picked from a drop-down of existing categories
- **v0.12.1** · GitHub errors show GitHub's own message from the response; long messages wrap on phones

# 27.11.2026 (v0.12.0)

- **v0.12.0** · Screenshot import: paste/pick banking-app screenshots, OCR locally (Tesseract.js), pick Source + Period, optionally set Category (drop-down of existing categories) / SubCategory per transaction, delete unwanted ones
- **v0.12.0** · Transactions are appended to `payments.csv` on GitHub (conflict-safe) and loaded straight into the app
- **v0.12.0** · Possible duplicates flagged on date + amount
- **v0.12.0** · Phones (≤600px, e.g. iPhone 15 Pro Max): data tables render as cards with labelled fields; column headers become wrapping sort chips

# 10.08.2026 (v0.11.1)

- **v0.11.1** · Chat payments data is no longer grouped by Source — the column is not sent
- **v0.11.1** · GitHub Action publishes the site to GitHub Pages on every push to main

# 24.06.2026 (v0.9.0 – v0.9.1)

- **v0.9.1** · Toolbar buttons (Demo, Import, Refresh, Settings) are now icon-only
- **v0.9.1** · Removed the "Loaded …" status caption from the header
- **v0.9.1** · Dev server accepts tunnelled hosts (allowedHosts) for ngrok previews
- **v0.9.0** · Global header filters (Date Range, Category, SubCategory) persist across browser refreshes
- **v0.9.0** · Cost estimate is now manual (a button) instead of automatic — avoids hitting rate limits
- **v0.9.0** · Skip importing payment lines that have no Amount (e.g. Salary / Transfer balance entries)
- **v0.9.0** · Settings: pick colors per subcategory too; Settings moved to a top-right cog icon
- **v0.9.0** · Toolbar buttons use SVG icons (Demo, Import, Refresh, Settings)

# 23.06.2026 (v0.6.0 – v0.8.0)

- **v0.8.0** · Settings tab with a Category colors section — pick a color per category; charts always use it
- **v0.7.0** · Global Category / SubCategory header filters are now multi-select (checkbox dropdowns)
- **v0.6.0** · Save individual chat responses (★ Save) — kept permanently in a dropdown, even after the chat is cleared

# 22.06.2026 (v0.4.0 – v0.5.0)

- **v0.5.0** · Global Category / SubCategory filters in the header — apply across all tabs and the chat data
- **v0.5.0** · Categories chart can switch between Category and Subcategory grouping; charts respond to all table filters
- **v0.5.0** · Payments "Text" column fills remaining width instead of growing without limit
- **v0.5.0** · Docker: container build + run with restart-always; dev server listens on the LAN
- **v0.4.0** · Import CSVs directly from a GitHub folder (public, or private via a Personal Access Token)
- **v0.4.0** · Refresh button re-pulls the latest data from the saved GitHub source

# 15.06.2026 (v0.3.0)

- **v0.3.0** · Consistent UI/Data naming
- **v0.3.0** · Demo Data Load

# 14.06.2026 (v0.2.0)

- **v0.2.0** · Global Date Range selector (6/12/24mo/all) in the header filters every tab
- **v0.2.0** · Importer:
  - Drag in CSV files anywhere to import data (auto-reload)
  - Validates headers of CSVs (enforce known headers, ignore rest)
- **v0.2.0** · Chat
  - Data is compressed to save tokens
  - Render responses as markdown
  - Choose which data is sent as context
  - Data is cached to save costs
  - Show live cost (token spend) preview
  - Conversation history saved
- **v0.2.0** · Technical
  - All local data prefixed with `/fintool/`

# 13.06.2026 (v0.1.0)

- **v0.1.0** · Save prompt history for re-use
- **v0.1.0** · Model selection (Haiku/Sonnet/Opus) and API key saved (localStorage)
