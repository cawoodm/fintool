// Outbox: payment changes saved in this browser only ("Push to GitHub" unchecked), waiting
// to be pushed with the header's sync button.
//
// Changes are kept as operations, not as a whole file, so pushing replays them on top of
// whatever is on GitHub by then (other devices may have added rows meanwhile):
//   { kind: 'append', records: [payments.csv objects], months: ['YYYY-MM'], label }
//   { kind: 'recat', changes: [{ payment, category, subcategory }], months, label }
//   { kind: 'edit', changes: [{ payment, values | null (= delete) }], months, label }
// The local payments.csv is always "GitHub's latest + the outbox replayed" — auto-sync
// re-applies the outbox when it pulls a newer payments.csv (see sync.js).

import { getItem, setItem, removeItem } from './storage.js';
import { appendToCsvText } from './paymentrows.js';
import { applyRecategorization, applyPaymentEdits } from './recategorize.js';
import { parseGithubUrl, updateRepoCsv, checkWritableRepo } from './github.js';

const KEY = 'outbox';
export const OUTBOX_EVENT = 'fintool:outbox';

export function getOutbox() {
  try {
    const ops = JSON.parse(getItem(KEY) || '[]');
    return Array.isArray(ops) ? ops : [];
  } catch { return []; }
}

function saveOutbox(ops) {
  if (ops.length) setItem(KEY, JSON.stringify(ops));
  else removeItem(KEY);
  try { window.dispatchEvent(new CustomEvent(OUTBOX_EVENT, { detail: { count: pendingCount(ops) } })); } catch { /* not in a browser */ }
}

export function addToOutbox(op) { saveOutbox([...getOutbox(), op]); }
export function clearOutbox() { saveOutbox([]); }

// Number of payments with unpushed changes.
export function pendingCount(ops = getOutbox()) {
  return ops.reduce((n, op) => n + (op.kind === 'append' ? op.records.length : op.changes.length), 0);
}

export function outboxMonths(ops = getOutbox()) {
  return [...new Set(ops.flatMap(op => op.months || []))].sort();
}

// Replay operations on a payments.csv text. Pure. Returns { text, missing } — missing are
// recategorizations whose payment wasn't found (changed or removed elsewhere).
export function replayOutbox(text, ops) {
  const missing = [];
  for (const op of ops) {
    if (op.kind === 'append') text = appendToCsvText(text, op.records).text;
    else if (op.kind === 'recat') {
      const r = applyRecategorization(text, op.changes);
      text = r.text;
      missing.push(...r.missing);
    } else if (op.kind === 'edit') {
      const r = applyPaymentEdits(text, op.changes);
      text = r.text;
      missing.push(...r.missing);
    }
  }
  return { text, missing };
}

// Push the outbox: replay it on GitHub's latest payments.csv (one commit), store it
// locally, clear the outbox. (Categories are calculated from payments.csv — nothing else
// to update.) Returns { pushed, missing, catNote } (catNote kept for callers; always '').
export async function pushOutbox() {
  const ops = getOutbox();
  if (!ops.length) return { pushed: 0, missing: [], catNote: '' };
  const url = getItem('github_url');
  if (!url) throw new Error('No GitHub folder configured (Import → GitHub).');
  const loc = parseGithubUrl(url);
  const pat = getItem('github_pat');
  await checkWritableRepo(loc, pat);
  const count = pendingCount(ops);
  let missing = [];
  const res = await updateRepoCsv(loc, pat, 'payments.csv', t => { const r = replayOutbox(t, ops); missing = r.missing; return r.text; },
    { message: `${ops.map(o => o.label).filter(Boolean).join('; ') || `Push ${count} payment change${count === 1 ? '' : 's'}`}` });
  setItem('payments.csv', res.text);
  clearOutbox();
  const catNote = '';
  return { pushed: count, missing, catNote };
}
