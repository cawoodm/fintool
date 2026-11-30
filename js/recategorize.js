// Recategorize existing payments: rewrite Category/SubCategory of specific rows in the
// raw payments.csv text. Pure — no DOM.
//
// Rows are identified by their content (Source, Date, Text, Amount, Category, SubCategory),
// matched against the latest file: identical rows are consumed one by one, so two equal
// lines can be changed independently. Only the two category fields of a matched line are
// rewritten; every other byte of the file (BOM, CRLF, quoting, other rows) is kept.

const PAY_COLS = 9; // Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual

// Split one CSV line into raw field strings (quotes kept), so untouched fields can be
// written back exactly as they were.
export function splitRawFields(line) {
  const out = [];
  let start = 0;
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') i++; else q = false; }
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(line.slice(start, i)); start = i + 1; }
  }
  out.push(line.slice(start));
  return out;
}

const unquote = raw => (/^".*"$/s.test(raw) ? raw.slice(1, -1).replace(/""/g, '"') : raw);
const quote = v => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function amountMinor(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = String(v ?? '').replace(/CHF|['’,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function euToIso(s) {
  const m = String(s ?? '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
}

const normText = s => String(s ?? '').trim().replace(/\s+/g, ' ');
// The app shows an empty category as "Unclassified" — treat both the same.
const normCat = s => { const t = String(s ?? '').trim(); return t === 'Unclassified' ? '' : t; };

// Identity of a payment as loaded by parsers.loadPayments ({ source, date: ISO, text,
// amount: number, category, subCategory }).
export function paymentKey(p) {
  return [String(p.source ?? '').trim(), p.date, normText(p.text), amountMinor(p.amount), normCat(p.category), String(p.subCategory ?? '').trim()].join('\u0001');
}

function lineKey(f) {
  return [unquote(f[0]).trim(), euToIso(unquote(f[1])), normText(unquote(f[2])), amountMinor(unquote(f[3])), normCat(unquote(f[4])), unquote(f[5]).trim()].join('\u0001');
}

// changes: [{ payment, category, subcategory }]. Returns { text, applied, missing: [payments],
// months: ['YYYY-MM', …] } — months of the changed rows (for categories.csv).
export function applyRecategorization(text, changes) {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  const header = splitRawFields(lines[0] || '').map(h => unquote(h).trim());
  if (header.slice(0, 6).join(',') !== 'Source,Date,Text,Amount,Category,SubCategory') {
    throw new Error('payments.csv has an unexpected header — not changed.');
  }
  // key → queue of line indices
  const index = new Map();
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = splitRawFields(lines[i]);
    if (f.length < 6) continue;
    const k = lineKey(f);
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(i);
  }
  let applied = 0;
  const missing = [];
  const months = new Set();
  for (const c of changes) {
    const queue = index.get(paymentKey(c.payment));
    if (!queue || !queue.length) { missing.push(c.payment); continue; }
    const i = queue.shift();
    const f = splitRawFields(lines[i]);
    while (f.length < PAY_COLS) f.push('');
    f[4] = quote(String(c.category ?? '').trim());
    f[5] = quote(String(c.subcategory ?? '').trim());
    lines[i] = f.join(',');
    applied++;
    if (c.payment.date) months.add(c.payment.date.slice(0, 7));
  }
  return { text: bom + lines.join(eol), applied, missing, months: [...months].sort() };
}

const plainAmount = a => (String(a ?? '').trim() === '' ? '' : String(Number(a)));
const isoToEu = iso => { const [y, m, d] = String(iso).split('-'); return `${d}.${m}.${y}`; };

// Edit or delete whole payments. changes: [{ payment, values }] where values is
// { source, date: ISO, text, amount, category, subcategory, notes } (edit) or null (delete).
// Fields 1–7 (and Actual when given) of the matched line are rewritten (Balance kept); a deleted
// line is removed. Returns { text, applied, missing, months } (old and new months).
export function applyPaymentEdits(text, changes) {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  const header = splitRawFields(lines[0] || '').map(h => unquote(h).trim());
  if (header.slice(0, 6).join(',') !== 'Source,Date,Text,Amount,Category,SubCategory') {
    throw new Error('payments.csv has an unexpected header — not changed.');
  }
  const index = new Map();
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = splitRawFields(lines[i]);
    if (f.length < 6) continue;
    const k = lineKey(f);
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(i);
  }
  let applied = 0;
  const missing = [];
  const months = new Set();
  const removed = new Set();
  for (const c of changes) {
    const queue = index.get(paymentKey(c.payment));
    if (!queue || !queue.length) { missing.push(c.payment); continue; }
    const i = queue.shift();
    if (c.payment.date) months.add(c.payment.date.slice(0, 7));
    applied++;
    if (!c.values) { removed.add(i); continue; }
    const v = c.values;
    const f = splitRawFields(lines[i]);
    while (f.length < PAY_COLS) f.push('');
    const vals = [v.source, isoToEu(v.date), String(v.text ?? '').trim().replace(/\s+/g, ' '), plainAmount(v.amount),
      v.category, v.subcategory, String(v.notes ?? '').replace(/[\r\n]+/g, ' ')];
    vals.forEach((x, j) => { f[j] = quote(String(x ?? '').trim()); });
    if ('actual' in v) f[8] = quote(plainAmount(v.actual)); // Actual (column 9); Balance (8) kept
    lines[i] = f.join(',');
    if (v.date) months.add(v.date.slice(0, 7));
  }
  const out = lines.filter((_, i) => !removed.has(i));
  return { text: bom + out.join(eol), applied, missing, months: [...months].sort() };
}
