// Keep categories.csv in step with payments.csv: recompute whole months from the
// payments of that month. Pure — no DOM, no network.
//
// categories.csv (one block per month):
//   Month,Category,Expenses,%,Income,Diff/Reason
//   2026-10,Total,10377.42,1,6630.5,-3746.92        ← sum · 1 · Net Income · Net Income − sum
//   2026-10,Flat,1780.32,0.171557092,<kept>,<note>  ← sum of that category's payments · share
//
// Rules (reverse-engineered from the existing file):
//   - Expenses = sum of payments.csv Amount for the month and category (rows without an
//     Amount, e.g. salary lines that only fill "Actual", are ignored).
//   - Categories that are not one of the file's categories (Insurance, empty, …) are
//     summed into "Unclassified".
//   - Total.Income = that month's Net Income from income.csv; Total.Diff = Income − Total.
//   - Per-category Income (a ratio whose formula isn't defined yet) and Diff/Reason notes
//     are left untouched on existing rows and empty on new rows.
// Lines of other months are kept byte-for-byte.

export const CATEGORY_COLUMNS = ['Month', 'Category', 'Expenses', '%', 'Income', 'Diff/Reason'];
// Split-out deviation from the 3-month average (formerly stored in "Income" on category rows):
//   Vs 3M Avg = 1 − Expenses ÷ (average Expenses of the category over the previous 3 months)
// Positive = spent less than the average, negative = more; "-" when that average is 0.
export const VS3M = 'Vs 3M Avg';
export const CATEGORY_COLUMNS_V2 = [...CATEGORY_COLUMNS, VS3M];

// Parse one CSV line (RFC 4180 quoting; no embedded newlines in categories.csv).
export function splitCsvLine(line) {
  const out = [];
  let f = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(f); f = ''; } else f += c;
  }
  out.push(f);
  return out;
}
const field = v => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const joinCsv = fields => fields.map(field).join(',');

const amountOf = a => {
  const s = String(a ?? '').replace(/CHF|['’,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
// 2 decimals for money, 9 for shares — like the existing file; no trailing zeros.
const money = n => String(Math.round(n * 100) / 100);
const share = n => (n === 0 ? '0' : n === 1 ? '1' : String(Number(n.toFixed(9))));

// payments: parsed payments.csv rows ({ Date: 'DD.MM.YYYY', Amount, Category }).
// Returns Map(category → sum) for YYYY-MM, with unknown categories folded into Unclassified.
export function sumPaymentsByCategory(payments, month, knownCategories) {
  const [y, m] = month.split('-');
  const sums = new Map();
  for (const p of payments) {
    const d = String(p.Date || '').trim().match(/^\d{1,2}\.(\d{1,2})\.(\d{4})$/);
    if (!d || d[2] !== y || d[1].padStart(2, '0') !== m) continue;
    const a = amountOf(p.Amount);
    if (a === null) continue;
    let cat = String(p.Category || '').trim();
    if (!knownCategories.has(cat)) cat = 'Unclassified';
    sums.set(cat, (sums.get(cat) || 0) + a);
  }
  return sums;
}

// Recompute the given months in categories.csv text. netIncome: Map(YYYY-MM → number).
// Returns { text, changed: [months whose lines changed] }.
export function recomputeCategories(catText, payments, months, netIncome = new Map()) {
  const bom = catText.startsWith('﻿') ? '﻿' : '';
  const body = catText.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const trailing = /\r?\n$/.test(body);
  const lines = body.replace(/\r?\n$/, '').split(/\r?\n/);
  const header = splitCsvLine(lines[0]).map(h => h.trim());
  const hasVs3m = header.join(',') === CATEGORY_COLUMNS_V2.join(',');
  if (!hasVs3m && header.join(',') !== CATEGORY_COLUMNS.join(',')) {
    throw new Error(`categories.csv has an unexpected header — not updated.\nExpected: ${CATEGORY_COLUMNS_V2.join(',')}\nFound:    ${header.join(',')}`);
  }
  const width = hasVs3m ? 7 : 6;
  // The file's own categories, in the order they first appear; "Unclassified" is always
  // available as the bucket for categories the file doesn't have.
  const known = new Set(lines.slice(1).map(l => splitCsvLine(l)[1]?.trim()).filter(c => c && c !== 'Total'));
  known.add('Unclassified');
  const order = [...known];
  const changed = [];

  for (const month of [...new Set(months)].sort()) {
    const sums = sumPaymentsByCategory(payments, month, known);
    const total = [...sums.values()].reduce((a, b) => a + b, 0);
    const inc = netIncome.get(month);
    const idx = lines.map((l, i) => [l, i]).filter(([l]) => l.startsWith(`${month},`)).map(([, i]) => i);
    const before = idx.map(i => lines[i]).join('\n');
    const present = new Set();
    const totalFields = [month, 'Total', money(total), '1', inc ?? '', inc === undefined ? '' : money(inc - total)];
    if (hasVs3m) totalFields.push('');

    for (const i of idx) {
      const f = splitCsvLine(lines[i]);
      while (f.length < width) f.push('');
      const cat = f[1].trim();
      present.add(cat);
      if (cat === 'Total') {
        f[2] = totalFields[2]; f[3] = '1';
        if (inc !== undefined) { f[4] = String(inc); f[5] = totalFields[5]; }
      } else {
        const v = sums.get(cat) || 0;
        f[2] = money(v);
        f[3] = total ? share(v / total) : '0';
        // f[4] (per-category Income) and f[5] (Diff/Reason note) are kept as they are.
      }
      lines[i] = joinCsv(f);
    }

    // Rows for categories this month doesn't have yet (Total first for a new month).
    const add = [];
    if (!present.has('Total')) add.push(joinCsv(totalFields));
    const missing = idx.length ? [...sums.keys()].filter(c => !present.has(c)) : order;
    for (const cat of order.filter(c => missing.includes(c) && !present.has(c))) {
      const v = sums.get(cat) || 0;
      add.push(joinCsv([month, cat, money(v), total ? share(v / total) : '0', '', '', ...(hasVs3m ? [''] : [])]));
    }
    if (add.length) {
      let at;
      if (idx.length) at = idx.at(-1) + 1;
      else {
        at = lines.findIndex((l, i) => i > 0 && l.slice(0, 7) > month);
        if (at < 0) at = lines.length;
      }
      lines.splice(at, 0, ...add);
    }

    const after = lines.filter(l => l.startsWith(`${month},`)).join('\n');
    if (after !== before) changed.push(month);
  }
  // The 3-month comparison of a recomputed month — and of the 3 months after it, whose
  // averages include it — is refreshed too.
  if (hasVs3m && months.length) {
    const all = [...new Set(lines.slice(1).map(l => l.slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)))].sort();
    const affected = new Set();
    for (const m of months) {
      const i = all.indexOf(m);
      if (i >= 0) all.slice(i, i + 4).forEach(x => affected.add(x));
    }
    const before = lines.join('\n');
    fillVs3m(lines, affected);
    if (lines.join('\n') !== before) {
      for (const m of affected) if (!changed.includes(m)) changed.push(m);
      changed.sort();
    }
  }
  return { text: bom + lines.join(eol) + (trailing ? eol : ''), changed };
}

// Expenses per "month|category" from data lines.
function expensesIndex(lines) {
  const idx = new Map();
  for (const l of lines.slice(1)) {
    const f = splitCsvLine(l);
    const v = Number(f[2]);
    if (f[0] && f[1] && Number.isFinite(v)) idx.set(`${f[0]}|${f[1].trim()}`, v);
  }
  return idx;
}

export function vs3mValue(cur, prev3) {
  if (prev3.length < 3) return '';
  const avg = prev3.reduce((a, b) => a + b, 0) / 3;
  if (!avg) return '-';
  return String(Number((1 - cur / avg).toFixed(9)));
}

// Fill column 7 (Vs 3M Avg) on category rows of the given months, in place.
function fillVs3m(lines, months) {
  const ex = expensesIndex(lines);
  const all = [...new Set(lines.slice(1).map(l => l.slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)))].sort();
  for (let i = 1; i < lines.length; i++) {
    const f = splitCsvLine(lines[i]);
    if (!months.has(f[0]) || !f[1] || f[1].trim() === 'Total') continue;
    while (f.length < 7) f.push('');
    const mi = all.indexOf(f[0]);
    const prev = all.slice(Math.max(0, mi - 3), mi).map(m => ex.get(`${m}|${f[1].trim()}`) || 0);
    f[6] = vs3mValue(Number(f[2]) || 0, prev);
    lines[i] = joinCsv(f);
  }
}

// One-off migration: add the "Vs 3M Avg" column and move the per-category ratio out of
// "Income" into it. Numbers and "-" are moved; text that ended up in Income (old notes)
// stays where it is. Total rows keep Income (= Net Income). Returns { text, moved }.
export function splitVs3mColumn(catText) {
  const bom = catText.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = catText.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const trailing = /\r?\n$/.test(body);
  const lines = body.replace(/\r?\n$/, '').split(/\r?\n/);
  const header = splitCsvLine(lines[0]).map(h => h.trim());
  if (header.join(',') === CATEGORY_COLUMNS_V2.join(',')) return { text: catText, moved: 0 };
  if (header.join(',') !== CATEGORY_COLUMNS.join(',')) throw new Error(`categories.csv has an unexpected header: ${header.join(',')}`);
  lines[0] = `${lines[0]},${VS3M}`;
  let moved = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = splitCsvLine(lines[i]);
    while (f.length < 6) f.push('');
    let v = '';
    const inc = f[4].trim();
    if (f[1].trim() !== 'Total' && (inc === '-' || (inc !== '' && Number.isFinite(Number(inc))))) {
      v = f[4];
      f[4] = '';
      moved++;
    }
    lines[i] = joinCsv([...f.slice(0, 6), v]);
  }
  return { text: bom + lines.join(eol) + (trailing ? eol : ''), moved };
}

// income.csv text → Map(YYYY-MM → Net Income).
export function netIncomeByMonth(incomeText) {
  const map = new Map();
  const lines = String(incomeText || '').replace(/^﻿/, '').split(/\r?\n/);
  const head = splitCsvLine(lines[0] || '').map(h => h.trim());
  const mi = head.indexOf('Month');
  const ni = head.indexOf('Net Income');
  if (mi < 0 || ni < 0) return map;
  for (const l of lines.slice(1)) {
    const f = splitCsvLine(l);
    const d = (f[mi] || '').trim().match(/^\d{1,2}\.(\d{1,2})\.(\d{4})$/);
    const n = amountOf(f[ni]);
    if (d && n !== null) map.set(`${d[2]}-${d[1].padStart(2, '0')}`, n);
  }
  return map;
}
