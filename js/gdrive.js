// Google Drive backup target. Runs entirely in the browser: Google Identity Services gives
// an access token in a popup (no backend, no client secret), the Drive API stores the file.
//
// Scope `drive.file`: FinTool can only see and change files it created itself — not the
// rest of the user's Drive. The token lives in memory only (never stored) and expires
// after about an hour; the next backup simply asks again (usually without a prompt).
//
// Needs a Google OAuth client ID (Web application) whose "Authorized JavaScript origins"
// include the site FinTool runs on — see docs/wiki/Backup.md.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const BACKUP_FOLDER = 'FinTool backups';
const GIS_URL = 'https://accounts.google.com/gsi/client';
const API = 'https://www.googleapis.com';

let gisLoading = null;
let cachedToken = null; // { token, expires }

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = GIS_URL;
      s.async = true;
      s.onload = () => (window.google?.accounts?.oauth2 ? resolve() : reject(new Error('Google sign-in did not load.')));
      s.onerror = () => { gisLoading = null; reject(new Error("Can't load Google sign-in (accounts.google.com) — offline or blocked?")); };
      document.head.append(s);
    });
  }
  return gisLoading;
}

// Access token for Drive (popup on first use / when expired). Must be called from a click.
export async function getDriveToken(clientId) {
  if (!clientId) throw new Error('No Google client ID configured.');
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.token;
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: r => {
        if (r.error) { reject(new Error(`Google sign-in failed: ${r.error_description || r.error}`)); return; }
        cachedToken = { token: r.access_token, expires: Date.now() + (Number(r.expires_in) || 3600) * 1000 };
        resolve(r.access_token);
      },
      error_callback: e => reject(new Error(e?.type === 'popup_closed' ? 'Google sign-in was closed.' : `Google sign-in failed (${e?.type || 'error'}).`)),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

async function api(token, url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 401) cachedToken = null;
    throw new Error(`Google Drive: ${json?.error?.message || `${res.status} ${res.statusText}`}`);
  }
  return json;
}

// The backup folder (created on first use). With drive.file FinTool only sees folders it made.
export async function backupFolderId(token) {
  const q = encodeURIComponent(`name='${BACKUP_FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = await api(token, `${API}/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`);
  if (found?.files?.length) return found.files[0].id;
  const made = await api(token, `${API}/drive/v3/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: BACKUP_FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
  });
  return made.id;
}

// Upload one file into the backup folder. Returns { id, name, webViewLink }.
export async function uploadToDrive(token, name, bytes, mimeType = 'application/zip') {
  const folder = await backupFolderId(token);
  const boundary = `fintool${Date.now()}`;
  const meta = JSON.stringify({ name, parents: [folder], mimeType });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
    `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`, bytes, `\r\n--${boundary}--`,
  ]);
  return api(token, `${API}/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
}
