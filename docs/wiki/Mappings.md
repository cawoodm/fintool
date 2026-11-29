# Automatic categories (mappings)

`mappings.csv` in your data folder holds rules like

```
match,category,subcategory
Frischmarkt*,Food,Groceries
*parking*,Vehicles,Parking
```

`match` is compared with the whole transaction text, ignoring upper/lower case; `*` means
"any text", `?` one character. The **first** matching rule wins. Imported transactions
without a category get it from the rules (shown as *Category from mapping …*);
**Apply mappings** in [Edit payments](Payments.md#edit-many-payments-at-once) applies them
to existing payments.

## The magic wand 🪄

The wand next to a transaction creates a rule from it: the text is pre-filled (shorten it
and add `*`), category and subcategory are taken from the transaction. The dialog shows how
many transactions the rule matches.

![New mapping rule](img/mapping-rule.png)

The new rule is saved at the **top** of `mappings.csv` (so it wins over older ones) and
applied straight away to that transaction and to all others in the list without a category.
