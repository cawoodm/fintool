// Backup ("dump") dialog: package the data files of this browser into one ZIP and send it to
// a target — a local download or Google Drive (more targets, e.g. Dropbox, slot into
// TARGETS). The ZIP holds what FinTool shows right now: GitHub's files plus any changes not
// pushed yet. Categories are calculated, so they're not a file.

import { getItem, setItem } from './storage.js';
import { makeZip } from './zip.js';
import { getDriveToken, uploadToDrive, BACKUP_FOLDER } from './gdrive.js';

export const BACKUP_FILES = ['payments.csv', 'income.csv', 'mappings.csv', 'reasons.csv'];

// Google OAuth client ID for the hosted FinTool (empty until one is configured); a value
// entered in the dialog (stored as gdrive_client_id) takes precedence.
export const DEFAULT_GOOGLE_CLIENT_ID = '';
const googleClientId = () => getItem('gdrive_client_id') || DEFAULT_GOOGLE_CLIENT_ID;

const pad = n => String(n).padStart(2, '0');
export function backupName(d = new Date()) {
  return `fintool-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
}

export function collectBackupFiles() {
  return BACKUP_FILES.map(name => ({ name, text: getItem(name) })).filter(f => f.text);
}

function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const TARGETS = [
  {
    id: 'download',
    title: 'Download',
    desc: 'Save a ZIP of your data files to this device.',
    async run(bytes, name) {
      download(bytes, name);
      return `✓ ${name} downloaded.`;
    },
  },
  {
    id: 'gdrive',
    title: 'Google Drive',
    desc: `Upload the ZIP into a "${BACKUP_FOLDER}" folder in your Google Drive. FinTool can only see files it created there.`,
    needsSetup: () => !googleClientId(),
    async run(bytes, name) {
      const token = await getDriveToken(googleClientId());
      const file = await uploadToDrive(token, name, bytes);
      return { text: `✓ Uploaded ${file.name} to Google Drive (${BACKUP_FOLDER}).`, link: file.webViewLink };
    },
  },
];

let modal = null;

export function openBackupDialog() {
  modal?.remove();
  const files = collectBackupFiles();
  modal = document.createElement('div');
  modal.className = 'import-modal';
  modal.id = 'backup-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'backup-title');
  modal.innerHTML = `
    <div class="import-backdrop"></div>
    <div class="import-dialog welcome-dialog backup-dialog">
      <div class="import-header"><h2 id="backup-title">Backup</h2><button type="button" class="import-close" aria-label="Close">✕</button></div>
      <p class="import-hint"></p>
      <div class="welcome-options backup-targets"></div>
      <div class="backup-setup" hidden>
        <label class="cc-field">Google OAuth client ID
          <input type="text" class="backup-client-id" autocomplete="off" spellcheck="false" placeholder="…apps.googleusercontent.com" /></label>
        <div class="gh-hint">Needed once for Google Drive — how to create one: <a href="https://github.com/cawoodm/fintool/blob/main/docs/wiki/Backup.md" target="_blank" rel="noopener">Backup guide</a>.</div>
      </div>
      <div class="cc-status backup-status" role="status" aria-live="polite"></div>
    </div>`;
  const close = () => { modal?.remove(); modal = null; };
  modal.querySelector('.import-backdrop').addEventListener('click', close);
  modal.querySelector('.import-close').addEventListener('click', close);
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  modal.querySelector('.import-hint').textContent = files.length
    ? `Backs up ${files.map(f => f.name).join(', ')} as one ZIP — your data as FinTool shows it now (including changes not pushed to GitHub yet). Categories are calculated, so they don't need a backup.`
    : 'There is no data in this browser to back up yet.';
  const status = modal.querySelector('.backup-status');
  const setStatus = (msg, kind = '', link = null) => {
    status.className = `cc-status backup-status ${kind}`;
    status.replaceChildren(msg, ...(link ? [' ', Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener', textContent: 'Open' })] : []));
  };
  const setup = modal.querySelector('.backup-setup');
  const clientInput = modal.querySelector('.backup-client-id');
  clientInput.value = getItem('gdrive_client_id') || '';
  clientInput.addEventListener('change', () => { setItem('gdrive_client_id', clientInput.value.trim()); });

  const list = modal.querySelector('.backup-targets');
  for (const t of TARGETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'welcome-option';
    btn.dataset.target = t.id;
    btn.disabled = !files.length;
    btn.innerHTML = '<strong></strong><span></span>';
    btn.querySelector('strong').textContent = t.title;
    btn.querySelector('span').textContent = t.desc;
    btn.addEventListener('click', async () => {
      if (t.needsSetup?.()) {
        setup.hidden = false;
        clientInput.focus();
        setStatus('Enter a Google OAuth client ID first (see the guide), then click Google Drive again.', 'err');
        return;
      }
      for (const b of list.querySelectorAll('button')) b.disabled = true;
      setStatus(t.id === 'download' ? 'Preparing…' : `Backing up to ${t.title}…`);
      try {
        const name = backupName();
        const bytes = makeZip(collectBackupFiles());
        const r = await t.run(bytes, name);
        const msg = typeof r === 'string' ? r : r.text;
        setStatus(msg, 'ok', typeof r === 'string' ? null : r.link);
        setItem('last_backup', JSON.stringify({ at: new Date().toISOString(), target: t.id }));
      } catch (e) {
        setStatus(e.message, 'err');
      } finally {
        for (const b of list.querySelectorAll('button')) b.disabled = !files.length;
      }
    });
    list.append(btn);
  }
  document.body.append(modal);
  list.querySelector('button')?.focus();
}
