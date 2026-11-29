// Auto-sync: while the app is open and visible, check the configured GitHub data
// folder once a minute and pull in any CSV that changed there.
//
// Cheap by design: one request per check (the folder listing gives each file's blob
// SHA). A file is only downloaded when its SHA differs from the last one seen, and only
// applied when its content differs from what is loaded. A token GitHub rejected (401)
// pauses syncing until the token changes.

import { getItem, setItem } from './storage.js';
import { parseGithubUrl, listDataFolder, fetchOne, cleanToken } from './github.js';
import { validateHeaders } from './importer.js';
import { parseMappings } from './mappings.js';
import { getOutbox, replayOutbox, outboxMonths, recomputeLocalCategories } from './outbox.js';

export const SYNC_INTERVAL_MS = 60_000;
const SEEN_KEY = 'sync_seen'; // { url, files: { 'payments.csv': sha, … } }
const TYPES = { 'income.csv': 'income', 'categories.csv': 'categories', 'payments.csv': 'payments' };

const stripBom = t => String(t ?? '').replace(/^﻿/, '');

function loadSeen(url) {
  try {
    const s = JSON.parse(getItem(SEEN_KEY) || 'null');
    return s && s.url === url ? s.files || {} : {};
  } catch { return {}; }
}
function saveSeen(url, files) {
  try { setItem(SEEN_KEY, JSON.stringify({ url, files })); } catch { /* storage full/blocked */ }
}

// One sync pass. Returns { changed: ['payments', …], skipped?: reason }. Throws on
// network/GitHub errors (the caller decides how loudly to report them).
export async function syncOnce() {
  const url = getItem('github_url');
  if (!url) return { changed: [], skipped: 'no GitHub folder configured' };
  const pat = getItem('github_pat') || '';
  const loc = parseGithubUrl(url);
  const remote = await listDataFolder(loc, pat);
  const seen = loadSeen(url);
  const changed = [];
  // Unpushed local changes (outbox) are re-applied on top of whatever is pulled, so a
  // pull never loses them.
  const ops = getOutbox();
  for (const [file, sha] of Object.entries(remote)) {
    if (seen[file] === sha) continue;
    const text = await fetchOne(loc, file, pat);
    const type = TYPES[file];
    if (file === 'mappings.csv') {
      // Rules for auto-categorising imports — stored, nothing to re-render.
      if (stripBom(text) !== stripBom(getItem(file))) { parseMappings(text); setItem(file, text); }
      seen[file] = sha;
      continue;
    }
    const local = file === 'payments.csv' && ops.length ? replayOutbox(text, ops).text : text;
    if (stripBom(local) !== stripBom(getItem(file))) {
      const v = validateHeaders(text, type);
      if (!v.ok) throw Object.assign(new Error(`${file} on GitHub doesn't match the expected columns (missing: ${v.missing.join(', ')}) — not applied.`), { kind: 'invalid' });
      setItem(file, local);
      changed.push(type);
    }
    seen[file] = sha;
  }
  saveSeen(url, seen);
  // categories.csv must reflect the unpushed payments too.
  if (ops.length && (changed.includes('payments') || changed.includes('categories'))) {
    recomputeLocalCategories(getItem('payments.csv'), outboxMonths(ops));
    if (!changed.includes('categories')) changed.push('categories');
  }
  return { changed };
}

// Start the background loop. Calls onChange(types) after new data was applied and
// onError(err) for failures (at most once per distinct message until a success).
// onOk() after every successful check.
export function startAutoSync({ onChange = () => {}, onError = () => {}, onOk = () => {}, intervalMs = SYNC_INTERVAL_MS } = {}) {
  let running = false;
  let lastRun = 0;
  let lastError = '';
  let pausedToken = null; // token that got 401 — don't retry it every minute

  async function tick(force = false) {
    if (running || document.hidden) return;
    if (!force && Date.now() - lastRun < intervalMs - 1000) return;
    const pat = cleanToken(getItem('github_pat'));
    if (pausedToken !== null && pat === pausedToken) return;
    pausedToken = null;
    running = true;
    lastRun = Date.now();
    try {
      const { changed } = await syncOnce();
      lastError = '';
      onOk();
      if (changed.length) onChange(changed);
    } catch (e) {
      if (e.kind === 'auth' || e.status === 401) pausedToken = pat;
      if (e.message !== lastError) { lastError = e.message; onError(e); }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => tick(), intervalMs);
  setTimeout(() => tick(), 2000); // first check soon after start
  // Catch up straight away when the tab comes back to the foreground.
  const onVisible = () => { if (!document.hidden) tick(); };
  document.addEventListener('visibilitychange', onVisible);
  // Re-check immediately when the GitHub settings change (e.g. a new token).
  const onStorage = e => { if (e.key && e.key.startsWith('/fintool/github_')) { pausedToken = null; tick(true); } };
  window.addEventListener('storage', onStorage);
  return {
    checkNow: () => tick(true),
    stop() { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('storage', onStorage); },
  };
}
