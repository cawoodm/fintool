# Payments

![Payments](img/payments.png)

Every payment, newest first. The badges show how many rows match and their sum.

## Finding payments

- **Search** box: text and notes.
- **Source**: the account (e.g. CC = credit card, BANK).
- **Column filters** under the headings: type text, or `>100`, `<50`, `=0` for amounts.
  Dates take `>2026-11-08`, `<=2026-11` (a month or year counts as a whole) or a range
  `2026-11-08 - 2026-11-12` (also `..`, or `8.11.2026 - 12.11.2026`; inclusive).
  Drop-down filters start with **(All)** and **(Blanks)** (rows where that field is empty);
  *Other…* lets you type.
- All filters are remembered.

## Edit or delete one payment

Click a row to select it — a pencil and a trash icon appear on the right.

![Row actions](img/payments-row-actions.png)

The **pencil** edits every field of that payment; the **trash** deletes it (after a
confirmation).

![Edit one payment](img/payment-edit.png)

## Edit many payments at once

**Edit / recategorize** opens all payments the table currently shows (so filter first) in
the same editor as the [import](Importing.md):

![Edit payments](img/edit-dialog.png)

- Change any field, including the Source — each changed payment shows what changed (`Amount: 5.76 → 88.40`).
- The **trash** marks a payment for deletion (undo with the arrow); nothing happens until *Save*.
- **Set all empty categories to** / **Set all shown categories to** fill categories in bulk
  (the second one also overwrites, for every payment the search shows).
- **Apply mappings** sets categories from your [mapping rules](Mappings.md).
- Only changed payments are saved — see [Saving & sync](Sync.md).
