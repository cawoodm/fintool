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
| Balance, Actual | | optional |

## income.csv

`Month` (`01.11.2026`), `Pensum`, `Wage`, `Net Income`, `Bank Balance`, `Expenses`,
`Profit/loss`, `Balance Diff` — one row per month.

## categories.csv

`Month` (`2026-11`), `Category`, `Expenses`, `%`, `Income`, `Diff/Reason`, `Vs 3M Avg` —
one row per category and month plus a `Total` row. FinTool recalculates a month whenever its
payments change.

## mappings.csv

`match`, `category`, `subcategory` — see [Automatic categories](Mappings.md).
