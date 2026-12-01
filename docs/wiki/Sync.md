# Saving & sync

## Push — or save just here

![Save](img/import-save.png)

Every editor (import, edit payments, edit one payment) has **Save** with a **Push**
checkbox:

- **checked** (default) — the change is saved here, the dialog closes right away and the
  push to your GitHub data folder runs in the background (the ⟳ icon spins; a message tells
  you when it's done or if it failed — then it stays queued for the sync button).
- **unchecked** — the change is saved in this browser only and waits to be pushed.
  Handy offline or to collect several changes into one commit.

## The sync button ⟳

![Pending changes](img/sync-pending.png)

- **↑14** — 14 payment changes are waiting to be pushed. Click to push them (one commit,
  applied on top of whatever is on GitHub by then) and reload the latest data.
- **↓** — GitHub has a file that couldn't be loaded (hover for the reason).
- no badge — in sync; clicking re-loads everything from GitHub.

## Auto-sync

While FinTool is open it checks your data folder every minute (and when you come back to
the tab) and loads changed files — e.g. an import made on your phone appears on your laptop
a minute later. Your unpushed changes are kept on top.
