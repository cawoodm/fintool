# Getting started

On the very first start FinTool asks whether to **import your data** or to **import the demo
data** (to look around first).

## 1. Your data folder

FinTool reads four CSV files from a folder in a GitHub repository — best a **private** one:

| File | What |
|---|---|
| `payments.csv` | every payment (required) |
| `income.csv` | one row per month: income, bank balance |
| `categories.csv` | spending per category and month (kept up to date by FinTool) |
| `mappings.csv` | optional rules that categorise imports automatically |

See [Data files](Data-files.md) for the columns.

## 2. Connect it

Click **Import** (arrow into a tray) in the header and enter

- the folder URL, e.g. `https://github.com/you/my-data/tree/main/fintool/data`
- a GitHub **token** (fine-grained, *Contents: read & write* on that repository) — not needed
  to read a public repository, but required to save

FinTool loads the files and from then on [syncs](Sync.md) them every minute. The ✕ next
to the token field clears it.

No GitHub? Drag the CSV files onto the window instead — they are then kept in this browser only.

## 3. Try it with demo data

The flask button switches to the demo data — the data in this guide's screenshots (Jan 2025 –
Nov 2026). It connects FinTool to the public demo folder
(`https://github.com/cawoodm/fintool/tree/main/demo`) and **removes your token** from this
browser, so the demo can't mix with or be saved into your own data. Your data on GitHub is not
touched; to get back, enter your folder URL and token in Import → GitHub, or open your share link.

## Share link — set up another device

The share button copies a link that contains your folder URL, token and chat API keys.
Open it on another device (send it privately — it contains your keys) and confirm the
prompt. The link stays in the address bar while it matches your settings, so on iPhone/iPad
you can then use **Share → Add to Home Screen** and the home-screen app keeps the settings.
It disappears from the address bar as soon as you change the token.

## Phone and tablet

FinTool works on phones: tables turn into cards, dialogs fill the screen.

![Phone](img/mobile-payments.png)
