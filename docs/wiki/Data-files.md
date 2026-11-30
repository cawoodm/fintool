# Data files

All files are plain CSV (comma-separated, UTF-8). FinTool keeps your files' formatting
(line endings, byte-order mark) when it writes to them.

## payments.csv

| Column | Example | |
|---|---|---|
| Source | `CC` | account / card |
| Date | `28.11.2026` | DD.MM.YYYY |
| Text | `Frischmarkt Nord` | |
| Amount | `61.24` | money out positive, money in negative |
| Category | `Food` | empty = *Unclassified* |
| SubCategory | `Groceries` | optional |
| Notes | | optional |
| Balance | | optional |
| Actual | `-6500` | instead of Amount for moved money (Salary, Transfer …) — not counted as spending |

## income.csv

`Month` (`01.11.2026`), `Pensum`, `Wage`, `Net Income`, `Bank Balance`, `Expenses`,
`Profit/loss`, `Balance Diff` — one row per month.

## reasons.csv (optional)

`Month` (`2026-11`), `Category`, `Reason` — the Diff/Reason notes of the
[Categories](Categories.md) tab. The categories themselves are calculated from `payments.csv`
and `income.csv`; there is no categories file.

## mappings.csv

`match`, `category`, `subcategory` — see [Automatic categories](Mappings.md).
