// Screenshot transactions → payments.csv rows. Pure: no DOM, no network.
//
// payments.csv (the file the app visualises) has the fixed header
//   Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual
// with Date as DD.MM.YYYY. New rows are APPENDED to the raw file text so every
// existing byte (BOM, CRLF line endings, quoting) is preserved.

export const PAYMENT_COLUMNS = ['Source', 'Date', 'Text', 'Amount', 'Category',
  'SubCategory', 'Notes', 'Balance', 'Actual'];

const AMOUNT_RE = /^-?\d+(\.\d{1,2})?$/;

// "16.9" → 1690, "-5" → -500; NaN when not a plain decimal.
export function toMinor(amount) {
  const s = String(amount ?? '').trim();
  if (!AMOUNT_RE.test(s)) return NaN;
  const neg = s.startsWith('-');
  const [i, f = ''] = s.replace('-', '').split('.');
  const v = Number(i) * 100 + Number((f + '00').slice(0, 2));
  return neg ? -v : v;
}

// Lenient amount from an existing payments.csv cell ("1'234.50", "CHF 12", "23.1").
function existingMinor(cell) {
  const s = String(cell ?? '').replace(/CHF|['’,\s]/g, '');
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

// ISO YYYY-MM-DD ⇄ DD.MM.YYYY
export const isoToEu = iso => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; };
export function euToIso(eu) {
  const m = String(eu ?? '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

export function validIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

// Row in the review UI: { date (ISO), text, amount, actual, category, subcategory, notes }.
// Amount may be empty when Actual is filled (Salary, Transfer… — moved money that isn't
// spending); at least one of the two is required.
export function validateRow(r, { period } = {}) {
  const e = [];
  if (!validIsoDate(r.date)) e.push('invalid date');
  else if (period && !r.date.startsWith(period)) e.push(`date outside ${period}`);
  if (!String(r.text || '').trim()) e.push('text required');
  const amt = String(r.amount ?? '').trim();
  const act = String(r.actual ?? '').trim();
  if (!amt && !act) e.push('amount or actual required');
  if (amt && Number.isNaN(toMinor(amt))) e.push('amount must be like 12.50');
  if (act && Number.isNaN(toMinor(act))) e.push('actual must be like 12.50');
  return e;
}

// --- CSV ---------------------------------------------------------------------

function csvField(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// "16.90" → "16.9", "5.00" → "5" — matches the existing file's style.
const plainAmount = a => (String(a ?? '').trim() === '' ? '' : String(Number(a)));

export function toPaymentRecord(r, source) {
  return {
    Source: source.trim(),
    Date: isoToEu(r.date),
    Text: r.text.trim().replace(/\s+/g, ' '),
    Amount: plainAmount(r.amount),
    Category: (r.category || '').trim(),
    SubCategory: (r.subcategory || '').trim(),
    Notes: (r.notes || '').trim().replace(/[\r\n]+/g, ' '),
    Balance: '',
    Actual: plainAmount(r.actual),
  };
}

export function serializeRecord(rec) {
  return PAYMENT_COLUMNS.map(c => csvField(rec[c])).join(',');
}

// RFC 4180 parser (quoted fields, embedded quotes/newlines, BOM, CRLF).
export function parseCsvText(text) {
  const src = text.replace(/^﻿/, '');
  const out = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); out.push(row); row = []; field = '';
    } else field += c;
  }
  if (q) throw new Error('CSV has an unterminated quoted field');
  if (field !== '' || row.length) { row.push(field); out.push(row); }
  return out.filter(r => !(r.length === 1 && r[0] === ''));
}

// Parse payments.csv into objects. Rejects a header that differs from the
// fixed column order, because we append rows positionally.
export function parsePayments(text) {
  const rows = parseCsvText(text);
  if (!rows.length) throw new Error('payments.csv is empty (expected a header row)');
  const header = rows[0].map(h => h.trim());
  if (header.join(',') !== PAYMENT_COLUMNS.join(',')) {
    throw new Error(`payments.csv has an unexpected header — refusing to append.\nExpected: ${PAYMENT_COLUMNS.join(',')}\nFound:    ${header.join(',')}`);
  }
  return rows.slice(1).map(r => Object.fromEntries(PAYMENT_COLUMNS.map((c, j) => [c, r[j] ?? ''])));
}

// Append records to raw CSV text, keeping its line-ending style and BOM.
export function appendToCsvText(text, records) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const base = text === '' || /\r?\n$/.test(text) ? text : text + eol;
  const block = records.map(serializeRecord).join(eol) + eol;
  return { text: base + block, block };
}

// --- duplicates (date + amount) -------------------------------------------

export function dupKeyIsoMinor(isoDate, minor) {
  return `${isoDate}|${Math.abs(minor)}`;
}

// Index existing payments rows by date+amount. Amount sign is ignored because
// the existing file stores direction via category, not sign.
export function indexPayments(payments) {
  const idx = new Map();
  for (const p of payments) {
    const iso = euToIso(p.Date);
    const m = existingMinor(p.Amount);
    if (!iso || Number.isNaN(m)) continue;
    const k = dupKeyIsoMinor(iso, m);
    if (!idx.has(k)) idx.set(k, []);
    idx.get(k).push(p);
  }
  return idx;
}

// ISO date shifted by `days` (local calendar, no TZ drift).
function shiftIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

// For each UI row: { existing: [payments rows], batch: [indices of earlier rows] }.
// Existing rows match on the same amount within ±`days` days (exact-date matches first) —
// a screenshot and a statement often date the same purchase a day apart. Matches within
// the batch itself stay exact-date only (a statement can contain identical charges).
export function findDuplicates(rows, existingIndex, { days = 2 } = {}) {
  const seen = new Map();
  return rows.map((r, i) => {
    const m = toMinor(r.amount);
    if (!validIsoDate(r.date) || Number.isNaN(m)) return { existing: [], batch: [] };
    const k = dupKeyIsoMinor(r.date, m);
    const existing = [...(existingIndex.get(k) || [])];
    for (let d = 1; d <= days; d++) {
      for (const s of [-d, d]) existing.push(...(existingIndex.get(dupKeyIsoMinor(shiftIso(r.date, s), m)) || []));
    }
    const res = { existing, batch: [...(seen.get(k) || [])] };
    if (!seen.has(k)) seen.set(k, []);
    seen.get(k).push(i);
    return res;
  });
}

// --- UTF-8 Base64 (never btoa() a Unicode string directly) -----------------

export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes); // keep the BOM byte-for-byte
}
