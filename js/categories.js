// Categories are calculated, not stored: per month and category the sum of payments.csv,
// its share of the month, how it compares with the previous three months, and a Total row
// with that month's Net Income from income.csv. The only thing a user writes is the
// Diff/Reason note, kept in reasons.csv (Month,Category,Reason). Pure — no DOM, no storage.

import { parseCsvText } from './paymentrows.js';

export const REASON_COLUMNS = ['Month', 'Category', 'Reason'];

const round2 = n => Math.round(n * 100) / 100;

// Previous calendar months of YYYY-MM (n of them, nearest first).
function prevMonths(month, n) {
  let [y, m] = month.split('-').map(Number);
  const out = [];
  for (let i = 0; i < n; i++) {
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
    out.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return out;
}

// 1 − this month ÷ average of the previous three months (positive = below average).
// null when there is no three-month history yet or the average is 0.
export function vs3m(cur, prev3, hasHistory) {
  if (!hasHistory) return null;
  const avg = prev3.reduce((a, b) => a + b, 0) / 3;
  if (!avg) return null;
  return 1 - cur / avg;
}

// payments: rows of parsers.loadPayments ({ date: ISO, amount, category ('Unclassified'
// when empty) }); income: rows of loadIncome ({ month, netIncome }); reasons: Map from
// parseReasons. Returns rows in the shape loadCategories always had:
// { month, category, expenses, pct, vs3m, reason } — plus `income` on Total rows.
export function computeCategories(payments, income = [], reasons = new Map()) {
  const sums = new Map(); // month → Map(category → sum)
  for (const p of payments) {
    if (typeof p.amount !== 'number' || !p.date) continue;
    const month = p.date.slice(0, 7);
    const cat = p.category || 'Unclassified';
    if (!sums.has(month)) sums.set(month, new Map());
    const m = sums.get(month);
    m.set(cat, (m.get(cat) || 0) + p.amount);
  }
  const months = [...sums.keys()].sort();
  const first = months[0];
  const net = new Map(income.filter(r => r.month).map(r => [r.month, r.netIncome]));
  const sumOf = (month, cat) => sums.get(month)?.get(cat) || 0;
  const rows = [];
  for (const month of months) {
    const cats = sums.get(month);
    const total = round2([...cats.values()].reduce((a, b) => a + b, 0));
    const prev = prevMonths(month, 3);
    const hasHistory = prev[2] >= first; // three earlier months inside the data
    const inc = net.get(month);
    rows.push({
      month, category: 'Total', expenses: total, pct: 1, vs3m: null,
      income: typeof inc === 'number' ? inc : null,
      reason: typeof inc === 'number' ? String(round2(inc - total)) : '',
    });
    for (const [cat, sum] of [...cats.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const expenses = round2(sum);
      rows.push({
        month, category: cat, expenses,
        pct: total ? expenses / total : null,
        vs3m: vs3m(expenses, prev.map(m => sumOf(m, cat)), hasHistory),
        reason: reasons.get(`${month}|${cat}`) || '',
      });
    }
  }
  return rows;
}

// --- reasons.csv ---------------------------------------------------------------------

// reasons.csv text → Map('YYYY-MM|Category' → reason). Tolerates a missing/empty file.
export function parseReasons(text) {
  const map = new Map();
  if (!text) return map;
  const rows = parseCsvText(String(text).replace(/^﻿/, ''));
  const head = (rows[0] || []).map(h => h.trim().toLowerCase());
  const [mi, ci, ri] = ['month', 'category', 'reason'].map(k => head.indexOf(k));
  if (mi < 0 || ci < 0 || ri < 0) return map;
  for (const r of rows.slice(1)) {
    const m = (r[mi] || '').trim();
    const c = (r[ci] || '').trim();
    const reason = (r[ri] || '').trim();
    if (m && c && reason) map.set(`${m}|${c}`, reason);
  }
  return map;
}

const csvField = v => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// Set (or, with an empty reason, remove) the reason of month + category. Keeps BOM, line
// endings and all other lines; creates the file (with header) when empty. Lines stay
// sorted by month, then category.
export function setReason(text, month, category, reason) {
  text = String(text ?? '');
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/).filter(l => l.trim() !== '');
  const header = lines.length ? lines[0] : REASON_COLUMNS.join(',');
  const key = l => { const f = parseCsvText(l)[0] || []; return `${(f[0] || '').trim()}|${(f[1] || '').trim()}`; };
  const rest = lines.slice(1).filter(l => key(l) !== `${month}|${category}`);
  const r = String(reason ?? '').trim().replace(/[\r\n]+/g, ' ');
  if (r) rest.push([month, category, r].map(csvField).join(','));
  rest.sort((a, b) => key(a).localeCompare(key(b)));
  return bom + [header, ...rest].join(eol) + eol;
}

// Migration: the Diff/Reason notes of category rows in an old categories.csv → reasons.csv.
export function reasonsFromCategoriesCsv(catText) {
  const rows = parseCsvText(String(catText ?? '').replace(/^﻿/, ''));
  const head = (rows[0] || []).map(h => h.trim());
  const [mi, ci, ri] = ['Month', 'Category', 'Diff/Reason'].map(k => head.indexOf(k));
  let out = '';
  for (const r of rows.slice(1)) {
    const cat = (r[ci] || '').trim();
    if (!cat || cat === 'Total' || !(r[ri] || '').trim()) continue;
    out = setReason(out, (r[mi] || '').trim(), cat, r[ri]);
  }
  return out || REASON_COLUMNS.join(',') + '\n';
}

// Categories that are saving, not spending: their payments count towards the savings rate.
export const SAVING_CATEGORIES = ['Pension'];

// Savings rate in % over the given income.csv months: (avg Net Income − avg Expenses) ÷ avg
// Net Income, where each month's Expenses exclude what went into SAVING_CATEGORIES (from the
// calculated category rows). 0 without positive income.
export function savingsRate(income, categoryRows, saving = SAVING_CATEGORIES) {
  const keys = new Set(saving.map(c => c.toLowerCase()));
  const saved = new Map();
  for (const r of categoryRows) {
    if (r.category !== 'Total' && keys.has(String(r.category).toLowerCase()) && typeof r.expenses === 'number')
      saved.set(r.month, (saved.get(r.month) || 0) + r.expenses);
  }
  const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const net = avg(income.map(r => r.netIncome).filter(v => v !== null && v !== undefined));
  const spent = avg(income.filter(r => r.expenses !== null && r.expenses !== undefined).map(r => r.expenses - (saved.get(r.month) || 0)));
  return net > 0 ? ((net - spent) / net) * 100 : 0;
}
