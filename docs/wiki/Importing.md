# Importing transactions

Click **Import transactions** (arrow out of a tray) in the header (or just paste a screenshot anywhere).

![Import dialog](img/import-empty.png)

Choose the **Source** (account — a drop-down of the sources in your payments, or *Other…*
for a new one; nothing is pre-selected the first time, afterwards your last choice is remembered) and the **Period** (month — only transactions
of that month are imported), then add files: tap the box, drop them, or paste.

## What can be imported

| | |
|---|---|
| **Credit-card app screenshots** | the card app's transaction list (light or dark) |
| **SGKB app screenshots** | the account list |
| **Sparkasse app screenshots** | the *Transaction search* list — amounts in EUR |
| **Cembra statement CSV** | the *Certo! Mastercard* export — card repayments are skipped |

Screenshots are read on your device (text recognition in the browser); only the
transactions you save are sent to GitHub — never the image.

## Review

![Review](img/import-review.png)

Every transaction can be corrected before saving. The list is sorted by date.

- **Source** (next to the date): the account — the Source chosen at the top (it's never guessed
  from the screenshot); change it per transaction if needed.
- **Actual**: for money that is moved rather than spent — salary, transfers between your
  accounts, card repayments — clear *Amount* and put the value into *Actual*. Such entries are
  kept and can be managed, but don't count as spending.
- **Category / SubCategory**: pick from your existing ones or *Other…*. Rules from
  [mappings](Mappings.md) fill them automatically.
- **🔍** next to the text searches the web for an unknown merchant.
- **🪄** creates a [mapping rule](Mappings.md) from this transaction.
- **🗑** removes a transaction from the import.
- **Search all fields** and **Set all … categories to** work like in
  [Edit payments](Payments.md#edit-many-payments-at-once).
- Badges warn about anything to check: a missing amount, *Money in*, *Pending*, …

## Duplicates

Transactions that may already be in your data — same amount within ±2 days, or the same
amount and date twice in this import — are flagged. **Duplicates only** shows just those:

![Duplicates](img/import-duplicates.png)

Delete the real duplicates with 🗑, then **Save**.
