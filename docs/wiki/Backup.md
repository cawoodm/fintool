# Backup

The **Backup** button in the header (archive box) saves your data files — `payments.csv`,
`income.csv`, `mappings.csv`, `reasons.csv` — as **one ZIP**, exactly as FinTool shows them
right now (including changes not pushed to GitHub yet). Categories are calculated, so they're
not part of it.

![Backup](img/backup.png)

## Download

Saves `fintool-backup-YYYY-MM-DD-HHMM.zip` to your device.

## Google Drive

Uploads the ZIP into a folder **FinTool backups** in your Google Drive — one file per backup,
so older backups stay. FinTool asks Google only for access to **files it created itself**
(`drive.file`): it can't see anything else in your Drive. Sign-in happens in a Google popup;
the access is kept in memory only and expires after about an hour.

### One-time setup: a Google OAuth client ID

Google needs to know the app that asks for access. Create a free client ID once:

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project
   (e.g. *FinTool*).
2. **APIs & Services → Library**: enable the **Google Drive API**.
3. **Google Auth Platform / OAuth consent screen**: user type **External**, app name
   *FinTool*, your e-mail. Add the scope `…/auth/drive.file`. While the app is in *Testing*,
   add your Google account under **Test users**.
4. **Credentials → Create credentials → OAuth client ID → Web application**. Under
   **Authorized JavaScript origins** add the site you use FinTool on, e.g.
   `https://cawoodm.github.io` (and `http://localhost:5173` for development). No redirect URI
   is needed.
5. Copy the client ID (`…apps.googleusercontent.com`) and paste it into the Backup dialog the
   first time you choose Google Drive. It's not a secret.

More targets (e.g. Dropbox) will follow.
