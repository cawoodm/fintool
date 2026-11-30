# Income

![Income](img/income.png)

One row per month from `income.csv`: pensum, wage, net income, bank balance, expenses,
profit/loss and the change in bank balance. Newest month first; click a column header to
sort (your choice is remembered).

## Adding a month

**+ Add income** opens a small form for the next month. Pensum and wage are taken over from
the previous month, *Expenses* comes from that month's category total, and *Profit/loss* and
*Balance diff* are calculated for you.

![Add income](img/income-add.png)

## Changing or deleting a month

Click a row to select it — a pencil and a trash icon appear on the right (as on the
[Payments](Payments.md) tab). The **pencil** opens the same form for that month (the month
itself can't be changed); the **trash** deletes the month after a confirmation. Either way the
next month's *Balance diff* is recalculated, because it depends on this month's bank balance.
