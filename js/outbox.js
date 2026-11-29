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

import { getItem, setItem, removeItem, isDemoMode } from './storage.js';
import { appendToCsvText, parsePayments } from './paymentrows.js';
import { applyRecategorization, applyPaymentEdits } from './recategorize.js';
import { recomputeCategories, netIncomeByMonth } from './categorysync.js';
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

// Recompute categories.csv for `months` from a payments text (best effort, local).
export function recomputeLocalCategories(paymentsText, months) {
  const cat = getItem('categories.csv');
  if (!cat || !months.length) return;
  try {
    setItem('categories.csv', recomputeCategories(cat, parsePayments(paymentsText), months, netIncomeByMonth(getItem('income.csv'))).text);
  } catch { /* unsupported categories.csv — leave it */ }
}

// Push the outbox: replay it on GitHub's latest payments.csv (one commit), recompute
// categories.csv for the affected months, store both locally, clear the outbox.
// Returns { pushed, missing, catNote }.
export async function pushOutbox() {
  const ops = getOutbox();
  if (!ops.length) return { pushed: 0, missing: [], catNote: '' };
  const url = getItem('github_url');
  if (!url) throw new Error('No GitHub folder configured (Import → GitHub).');
  if (isDemoMode()) throw new Error('Demo data is shown — go back to your data first.');
  const loc = parseGithubUrl(url);
  const pat = getItem('github_pat');
  await checkWritableRepo(loc, pat);
  const count = pendingCount(ops);
  let missing = [];
  const res = await updateRepoCsv(loc, pat, 'payments.csv', t => { const r = replayOutbox(t, ops); missing = r.missing; return r.text; },
    { message: `${ops.map(o => o.label).filter(Boolean).join('; ') || `Push ${count} payment change${count === 1 ? '' : 's'}`}` });
  setItem('payments.csv', res.text);
  clearOutbox();
  const months = outboxMonths(ops);
  let catNote = '';
  if (months.length) {
    try {
      const all = parsePayments(res.text);
      const cat = await updateRepoCsv(loc, pat, 'categories.csv',
        t => recomputeCategories(t, all, months, netIncomeByMonth(getItem('income.csv'))).text,
        { message: `Recompute categories for ${months.join(', ')} from payments.csv` });
      setItem('categories.csv', cat.text);
    } catch (e) {
      catNote = `categories.csv was not updated: ${String(e.message).split('\n')[0]}`;
    }
  }
  return { pushed: count, missing, catNote };
}
