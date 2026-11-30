// Manual income entry: a small dialog on the Income tab that adds one month's row to
// income.csv — on GitHub when a data folder is configured (same safe append as the
// screenshot import), otherwise in this browser only.
//
// income.csv columns: Month,Pensum,Wage,Net Income,Bank Balance,Expenses,Profit/loss,Balance Diff
//   Month        01.MM.YYYY (one row per month)
//   Expenses     that month's "Total" in categories.csv (prefilled when available)
//   Profit/loss  Net Income − Expenses
//   Balance Diff Bank Balance − previous month's Bank Balance

import { getItem, setItem } from './storage.js';
import { parseGithubUrl, checkWritableRepo, appendCsvLine, updateRepoCsv } from './github.js';

const NUM_RE = /^-?\d+(\.\d+)?$/;

// "1'234.50" / "1,234.5" / " 12 " → number, '' → null, otherwise NaN.
export function parseNum(s) {
  const t = String(s ?? '').replace(/['’\s]/g, '').replace(/,(?=\d{3}\b)/g, '');
  if (!t) return null;
  return NUM_RE.test(t) ? Number(t) : NaN;
}

const round2 = n => Math.round(n * 100) / 100;
const fmt = n => (n === null || n === undefined || Number.isNaN(n) ? '' : String(round2(n)));

// Derived columns. Returns '' for a value that can't be computed yet.
export function computeDerived({ netIncome, expenses, bankBalance, prevBalance }) {
  const n = parseNum(netIncome);
  const e = parseNum(expenses);
  const b = parseNum(bankBalance);
  return {
    profitLoss: n !== null && e !== null && !Number.isNaN(n) && !Number.isNaN(e) ? fmt(n - e) : '',
    balanceDiff: b !== null && !Number.isNaN(b) && typeof prevBalance === 'number' ? fmt(b - prevBalance) : '',
  };
}

// Prefill for a month from what's loaded: Pensum/Wage from the latest earlier row,
// Expenses from categories.csv's Total, previous Bank Balance for Balance Diff.
export function suggestIncome(month, incomeRows, categoryRows) {
  const earlier = incomeRows.filter(r => r.month && r.month < month).sort((a, b) => a.month.localeCompare(b.month));
  const last = earlier.at(-1);
  const total = categoryRows.find(r => r.month === month && r.category === 'Total');
  return {
    pensum: last?.pensum ?? '',
    wage: last?.wage ?? '',
    expenses: total?.expenses ?? '',
    prevBalance: typeof last?.bankBalance === 'number' ? last.bankBalance : null,
  };
}

// Next month without a row (after the latest one), or the current month.
export function nextIncomeMonth(incomeRows, today = new Date()) {
  const latest = incomeRows.map(r => r.month).filter(Boolean).sort().at(-1);
  if (!latest) return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const [y, m] = latest.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

// Does income.csv text already have a row for YYYY-MM?
export function hasIncomeMonth(text, month) {
  const [y, m] = month.split('-');
  return String(text).split(/\r?\n/).slice(1).some(l => {
    const d = l.split(',')[0].trim().match(/^\d{1,2}\.(\d{1,2})\.(\d{4})$/);
    return d && d[2] === y && d[1].padStart(2, '0') === m;
  });
}

export function validateIncome(v) {
  const errs = [];
  if (!/^\d{4}-\d{2}$/.test(v.month || '')) errs.push('Month is required');
  for (const [k, label] of [['pensum', 'Pensum'], ['wage', 'Wage'], ['netIncome', 'Net Income'], ['bankBalance', 'Bank Balance'],
    ['expenses', 'Expenses'], ['profitLoss', 'Profit/loss'], ['balanceDiff', 'Balance Diff']]) {
    if (Number.isNaN(parseNum(v[k]))) errs.push(`${label} must be a number`);
  }
  if (parseNum(v.netIncome) === null) errs.push('Net Income is required');
  if (parseNum(v.bankBalance) === null) errs.push('Bank Balance is required');
  return errs;
}

// One income.csv line (numbers written plain, like the existing rows).
export function toIncomeLine(v) {
  const [y, m] = v.month.split('-');
  return [`01.${m}.${y}`, v.pensum, v.wage, v.netIncome, v.bankBalance, v.expenses, v.profitLoss, v.balanceDiff]
    .map((x, i) => (i === 0 ? x : fmt(parseNum(x)))).join(',');
}

// --- dialog ------------------------------------------------------------------

const FIELDS = [
  ['pensum', 'Pensum', 'e.g. 0.8'],
  ['wage', 'Wage', ''],
  ['netIncome', 'Net Income', 'required'],
  ['bankBalance', 'Bank Balance', 'required'],
  ['expenses', 'Expenses', 'from categories.csv'],
  ['profitLoss', 'Profit/loss', 'auto'],
  ['balanceDiff', 'Balance Diff', 'auto'],
];

let modal;

// edit: an income row (from the table) to change instead of adding a new month.
export function openIncomeDialog({ income, categories, edit = null }) {
  modal?.remove();
  const month = edit ? edit.month : nextIncomeMonth(income);
  const inputs = {};
  const edited = new Set(); // derived fields the user typed into themselves
  let prevBalance = null;

  modal = document.createElement('div');
  modal.className = 'import-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'inc-title');
  modal.innerHTML = `
    <div class="import-backdrop"></div>
    <div class="import-dialog inc-dialog">
      <div class="import-header">
        <h2 id="inc-title">${edit ? `Edit income ${edit.month}` : 'Add income'}</h2>
        <button class="import-close" title="Close" aria-label="Close">✕</button>
      </div>
      <p class="import-hint">${edit ? 'Changes this month in income.csv. Profit/loss and Balance Diff follow your changes; the next month\'s Balance Diff is updated too.' : 'Adds one month to income.csv. Profit/loss and Balance Diff are calculated for you.'}</p>
      <div class="inc-grid">
        <label class="cc-field">Month <input type="month" name="month" required /></label>
      </div>
      <div class="cc-status inc-status" role="status" aria-live="polite"></div>
      <div class="inc-actions">
        <button type="button" class="btn-ghost inc-cancel">Cancel</button>
        <button type="button" class="btn-primary inc-save">Save</button>
      </div>
    </div>`;
  const grid = modal.querySelector('.inc-grid');
  for (const [key, label, ph] of FIELDS) {
    const lab = document.createElement('label');
    lab.className = 'cc-field';
    lab.append(label);
    const inp = document.createElement('input');
    inp.name = key;
    inp.inputMode = 'decimal';
    inp.autocomplete = 'off';
    inp.placeholder = ph;
    lab.append(inp);
    grid.append(lab);
    inputs[key] = inp;
  }
  inputs.month = modal.querySelector('input[name=month]');
  const status = modal.querySelector('.inc-status');
  const saveBtn = modal.querySelector('.inc-save');
  const setStatus = (msg, kind = '') => { status.className = `cc-status inc-status ${kind}`; status.textContent = msg; };
  const values = () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));

  const recompute = () => {
    const d = computeDerived({ ...values(), prevBalance });
    if (!edited.has('profitLoss')) inputs.profitLoss.value = d.profitLoss;
    if (!edited.has('balanceDiff')) inputs.balanceDiff.value = d.balanceDiff;
  };
  const applyMonth = () => {
    const s = suggestIncome(inputs.month.value, income, categories);
    prevBalance = s.prevBalance;
    for (const k of ['pensum', 'wage', 'expenses']) inputs[k].value = s[k] === '' ? '' : String(s[k]);
    edited.clear();
    recompute();
    const exists = income.some(r => r.month === inputs.month.value);
    setStatus(exists ? `${inputs.month.value} already has a row in income.csv.` : '', exists ? 'err' : '');
  };
  inputs.month.value = month;
  if (edit) inputs.month.disabled = true; // the month identifies the row
  else inputs.month.addEventListener('change', applyMonth);
  for (const k of ['netIncome', 'bankBalance', 'expenses']) inputs[k].addEventListener('input', recompute);
  for (const k of ['profitLoss', 'balanceDiff']) inputs[k].addEventListener('input', () => edited.add(k));

  const close = () => modal.remove();
  modal.querySelector('.import-backdrop').addEventListener('click', close);
  modal.querySelector('.import-close').addEventListener('click', close);
  modal.querySelector('.inc-cancel').addEventListener('click', close);
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  saveBtn.addEventListener('click', async () => {
    const v = values();
    const errs = validateIncome(v);
    if (errs.length) { setStatus(errs.join(' · '), 'err'); return; }
    const line = toIncomeLine(v);
    const url = getItem('github_url');
    saveBtn.disabled = true;
    if (edit) {
      try {
        if (url) setStatus('Saving to GitHub…');
        const toGithub = await saveIncome(t => replaceIncomeRow(t, edit.month, line), `Edit income for ${edit.month}`);
        setStatus(toGithub ? '✓ Saved to GitHub — reloading…' : '✓ Saved in this browser (no GitHub folder configured) — reloading…', 'ok');
        setTimeout(() => location.reload(), 900);
      } catch (e) {
        setStatus(e.message, 'err');
        saveBtn.disabled = false;
      }
      return;
    }
    try {
      let text;
      if (url) {
        setStatus('Saving to GitHub…');
        const loc = parseGithubUrl(url);
        await checkWritableRepo(loc, getItem('github_pat'));
        const res = await appendCsvLine(loc, getItem('github_pat'), 'income.csv', line, {
          message: `Add income for ${v.month}`,
          check: t => { if (hasIncomeMonth(t, v.month)) throw new Error(`income.csv on GitHub already has a row for ${v.month}.`); },
        });
        text = res.text;
      } else {
        const cur = getItem('income.csv') || '';
        if (hasIncomeMonth(cur, v.month)) throw new Error(`income.csv already has a row for ${v.month}.`);
        const eol = /\r\n/.test(cur) ? '\r\n' : '\n';
        text = (cur === '' || /\r?\n$/.test(cur) ? cur : cur + eol) + line + eol;
      }
      setItem('income.csv', text);
      setStatus(url ? '✓ Saved to GitHub — reloading…' : '✓ Saved in this browser (no GitHub folder configured) — reloading…', 'ok');
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      setStatus(e.message, 'err');
      saveBtn.disabled = false;
    }
  });

  document.body.append(modal);
  if (edit) {
    // Show the row as it is; derived fields only change when their inputs change.
    prevBalance = suggestIncome(edit.month, income, categories).prevBalance;
    for (const k of ['pensum', 'wage', 'netIncome', 'bankBalance', 'expenses', 'profitLoss', 'balanceDiff']) {
      inputs[k].value = edit[k] === null || edit[k] === undefined ? '' : String(edit[k]);
    }
  } else applyMonth();
  inputs.netIncome.focus();
}

// --- edit / delete a month -----------------------------------------------------------------

const lineMonth = l => {
  const d = String(l).split(',')[0].trim().match(/^\d{1,2}\.(\d{1,2})\.(\d{4})$/);
  return d ? `${d[2]}-${d[1].padStart(2, '0')}` : null;
};

// Replace (newLine) or remove (newLine = null) the row of `month` (YYYY-MM) in income.csv
// text. Keeps BOM, line endings and every other row byte-for-byte — except the following
// month's Balance Diff, which depends on this month's Bank Balance and is recalculated.
// Returns { text, found }.
export function replaceIncomeRow(text, month, newLine) {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  const i = lines.findIndex((l, k) => k > 0 && lineMonth(l) === month);
  if (i < 0) return { text, found: false };
  if (newLine == null) lines.splice(i, 1); else lines[i] = newLine;
  // Next month's Balance Diff = its Bank Balance − the latest earlier month's Bank Balance.
  const dated = lines.map((l, k) => ({ k, m: k > 0 ? lineMonth(l) : null })).filter(x => x.m).sort((a, b) => a.m.localeCompare(b.m));
  const next = dated.find(x => x.m > month);
  if (next) {
    const prev = dated.filter(x => x.m < next.m).at(-1);
    const f = lines[next.k].split(',');
    const bal = parseNum(f[4]);
    const prevBal = prev ? parseNum(lines[prev.k].split(',')[4]) : null;
    while (f.length < 8) f.push('');
    f[7] = typeof bal === 'number' && typeof prevBal === 'number' && !Number.isNaN(bal) && !Number.isNaN(prevBal) ? fmt(bal - prevBal) : f[7];
    lines[next.k] = f.join(',');
  }
  return { text: bom + lines.join(eol), found: true };
}

// Save a changed income.csv: on GitHub (fresh read, SHA-guarded) when a folder is set,
// otherwise in this browser. transform(text) → { text, found }.
async function saveIncome(transform, message) {
  const url = getItem('github_url');
  let text;
  if (url) {
    const loc = parseGithubUrl(url);
    await checkWritableRepo(loc, getItem('github_pat'));
    const res = await updateRepoCsv(loc, getItem('github_pat'), 'income.csv', t => {
      const r = transform(t);
      if (!r.found) throw new Error('That month is no longer in income.csv on GitHub (changed elsewhere?) — reload and try again.');
      return r.text;
    }, { message });
    text = res.text;
  } else {
    const r = transform(getItem('income.csv') || '');
    if (!r.found) throw new Error('That month is not in income.csv.');
    text = r.text;
  }
  setItem('income.csv', text);
  return !!url;
}

// Delete the row of `month` (after the caller confirmed). Returns true when saved to GitHub.
export function deleteIncomeMonth(month) {
  return saveIncome(t => replaceIncomeRow(t, month, null), `Delete income for ${month}`);
}
