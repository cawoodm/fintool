import { loadIncome, loadCategories, loadPayments, formatChf, filterByDateString, filterByMonthIso, NoDataError } from './parsers.js';
import { renderTable } from './tables.js';
import { lineBankBalance, barIncomeVsExpenses, pieExpensesByCategory, stackedBarCategoriesByMonth, lineIncomeExpensesBalance, PALETTE, setChartColors } from './charts.js';
import { initChat, noteContextChange, recomputeCostPreview } from './chat.js';
import { initImporter, loadDemoData, importFromGithub, DEMO_URL } from './importer.js';
import { initScreenshotImporter, openRecategorize } from './screenshot.js';
import { startAutoSync } from './sync.js';
import { pendingCount, pushOutbox, OUTBOX_EVENT } from './outbox.js';
import { openPaymentEditor } from './paymentedit.js';
import { openIncomeDialog, deleteIncomeMonth } from './income.js';
import { setReason, savingsRate } from './categories.js';
import { openBackupDialog } from './backup.js';
import { getItem, setItem, removeItem } from './storage.js';
import { collectConfig, buildShareUrl, decodeConfig, diffConfig, maskValue, shareLinkId, seenShareLink, rememberShareLink, shareLinkOutdated, clearShareHash } from './share.js';
import { isRejectedToken, tokenFingerprint, parseGithubUrl, checkWritableRepo, updateRepoCsv } from './github.js';

// fromMonth/toMonth are YYYY-MM strings, either may be '' / null (open-ended).
// '-31' is a deliberate lexical upper bound: string-compares against any real
// DD/day-of-month string sort before it, so it behaves as "end of month".
function computeDateRange(fromMonth, toMonth) {
  if (!fromMonth && !toMonth) return { preset: 'all', from: '', to: '', start: '0000-01-01', end: '9999-12-31' };
  return {
    preset: 'custom',
    from: fromMonth || '',
    to: toMonth || '',
    start: fromMonth ? `${fromMonth}-01` : '0000-01-01',
    end: toMonth ? `${toMonth}-31` : '9999-12-31',
  };
}

// Current month, or `n` months before it, as a YYYY-MM string.
function monthAgo(n = 0) {
  const d = new Date();
  d.setDate(1); // avoid day-of-month overflow when the target month is shorter
  d.setMonth(d.getMonth() - n);
  return d.toISOString().slice(0, 7);
}

// Default range: the last 12 months up to and including the current month.
function defaultMonthRange() {
  return { from: monthAgo(11), to: monthAgo(0) };
}

const defaultRange = defaultMonthRange();

const state = {
  income: [], categories: [], payments: [],
  rendered: {}, tables: {},
  dateRange: computeDateRange(defaultRange.from, defaultRange.to),
  // Global Category / SubCategory filters (header multi-selects). Like dateRange,
  // these are the single source of truth and apply across every tab + the chat
  // datasets. Each is an array of selected values; empty array means "All".
  filters: { categories: [], subCategories: [] },
  chatDatasets: { payments: true, categories: false, income: false },
};

// The on-screen status caption was removed; keep this as a safe console log so the
// load/error messages still surface somewhere without throwing on a missing element.
function setStatus(text) {
  const el = document.getElementById('loadStatus');
  if (el) el.textContent = text;
  else console.log(`[status] ${text}`);
}

function activateTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === `tab-${name}`));
  if (!state.rendered[name]) {
    renderTabContent(name);
    state.rendered[name] = true;
  }
}

function renderOverview() {
  const dr = state.dateRange;
  const incomeFiltered = filterByMonthIso(state.income, dr);
  lineBankBalance(incomeFiltered);
  barIncomeVsExpenses(incomeFiltered);
  const monthly = incomeFiltered.filter(r => r.bankBalance !== null).sort((a, b) => a.month.localeCompare(b.month));
  const last = monthly[monthly.length - 1];
  document.getElementById('kpi-balance').textContent = last ? formatChf(last.bankBalance, { decimals: 0 }) : '—';
  const monthsForAvg = [...incomeFiltered].sort((a, b) => a.month.localeCompare(b.month));
  const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const netVals = monthsForAvg.map(r => r.netIncome).filter(v => v !== null);
  const expVals = monthsForAvg.map(r => r.expenses).filter(v => v !== null);
  const avgNet = avg(netVals);
  const avgExp = avg(expVals);
  document.getElementById('kpi-income').textContent = formatChf(avgNet, { decimals: 0 });
  document.getElementById('kpi-expenses').textContent = formatChf(avgExp, { decimals: 0 });
  // Pension etc. is saving, not spending (SAVING_CATEGORIES in categories.js).
  const rate = savingsRate(incomeFiltered, state.categories);
  document.getElementById('kpi-savings').textContent = `${rate.toFixed(1)}%`;
}

function renderIncomeTab() {
  const columns = [
    { key: 'month', label: 'Month', type: 'string', filterSelect: true },
    { key: 'pensum', label: 'Pensum', type: 'string' },
    { key: 'wage', label: 'Wage', type: 'number', decimals: 2 },
    { key: 'netIncome', label: 'Net Income', type: 'number', decimals: 2 },
    { key: 'bankBalance', label: 'Bank Balance', type: 'number', decimals: 2 },
    { key: 'expenses', label: 'Expenses', type: 'number', decimals: 2 },
    { key: 'profitLoss', label: 'P/L', type: 'number', decimals: 0, colorPositive: true },
  ];
  const filtered = filterByMonthIso(state.income, state.dateRange);
  lineIncomeExpensesBalance(filtered);
  const badge = document.getElementById('badge-income');
  state.tables.income = renderTable(document.getElementById('table-income'), filtered, columns, {
    persistKey: 'income',
    rowActions: [
      { label: 'Edit income', icon: PENCIL, className: 'row-edit',
        onClick: r => (r.month ? openIncomeDialog({ income: state.income, categories: state.categories, edit: r }) : alert('This row has no month and can only be changed in income.csv itself.')) },
      { label: 'Delete income', icon: TRASH, className: 'row-delete', onClick: r => deleteIncome(r) },
    ],
    sortKey: 'month', // newest month first unless the user picked another sort
    sortDir: 'desc',
    onUpdate: visible => { badge.textContent = `${visible.length} / ${state.income.length} rows`; },
  });
  applySavedSearch('income');
}

// Delete one month from income.csv (GitHub, or this browser without a folder).
async function deleteIncome(r) {
  if (!r.month) { alert('This row has no month and can only be changed in income.csv itself.'); return; }
  const money = v => (typeof v === 'number' ? formatChf(v, { decimals: 2 }) : '—');
  if (!confirm(`Delete income for ${r.month}?\n\nNet income ${money(r.netIncome)} · Bank balance ${money(r.bankBalance)}\n\nThe next month's Balance Diff is recalculated.`)) return;
  try {
    const toGithub = await deleteIncomeMonth(r.month);
    await refreshFromStorage();
    toast(`✓ Income ${r.month} deleted${toGithub ? ' on GitHub' : ' in this browser'}`);
  } catch (e) {
    alert(`Couldn't delete: ${e.message}`);
  }
}

// Edit the Diff/Reason note of a category in a month (reasons.csv: GitHub, or this
// browser without a folder).
function editReason(r) {
  document.getElementById('reason-modal')?.remove();
  const m = document.createElement('div');
  m.id = 'reason-modal';
  m.className = 'import-modal';
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.innerHTML = `
    <div class="import-backdrop"></div>
    <div class="import-dialog pe-dialog">
      <div class="import-header"><h2></h2><button type="button" class="import-close" aria-label="Close">✕</button></div>
      <p class="import-hint"></p>
      <label class="cc-field">Diff/Reason <input type="text" autocomplete="off" placeholder="e.g. Holiday month, annual fee …" /></label>
      <div class="cc-status" role="status" aria-live="polite"></div>
      <div class="pe-actions"><button type="button" class="btn-ghost">Cancel</button><button type="button" class="btn-primary">Save</button></div>
    </div>`;
  m.querySelector('h2').textContent = `${r.category} · ${r.month}`;
  m.querySelector('.import-hint').textContent = `Expenses ${formatChf(r.expenses, { decimals: 2 })} — calculated from the payments. Add a note why this month is different.`;
  const input = m.querySelector('input');
  input.value = r.reason || '';
  const status = m.querySelector('.cc-status');
  const close = () => m.remove();
  m.querySelector('.import-backdrop').addEventListener('click', close);
  m.querySelector('.import-close').addEventListener('click', close);
  m.querySelector('.btn-ghost').addEventListener('click', close);
  m.addEventListener('keydown', e => { if (e.key === 'Escape') close(); if (e.key === 'Enter') save(); });
  const saveBtn = m.querySelector('.btn-primary');
  async function save() {
    saveBtn.disabled = true;
    status.className = 'cc-status';
    status.textContent = getItem('github_url') ? 'Saving to GitHub…' : '';
    try {
      const where = await saveReason(r.month, r.category, input.value);
      close();
      await refreshFromStorage();
      toast(`✓ Diff/Reason saved${where}`);
    } catch (e) {
      status.className = 'cc-status err';
      status.textContent = e.message;
      saveBtn.disabled = false;
    }
  }
  saveBtn.addEventListener('click', save);
  document.body.append(m);
  input.focus();
}

async function saveReason(month, category, reason) {
  const url = getItem('github_url');
  if (!url) {
    setItem('reasons.csv', setReason(getItem('reasons.csv') || '', month, category, reason));
    return ' in this browser';
  }
  const loc = parseGithubUrl(url);
  const pat = getItem('github_pat');
  await checkWritableRepo(loc, pat);
  const res = await updateRepoCsv(loc, pat, 'reasons.csv', t => setReason(t, month, category, reason),
    { message: `Reason for ${category} ${month}`, createIfMissing: true });
  setItem('reasons.csv', res.text);
  return ' on GitHub';
}

function buildSubCategoryRows(payments) {
  const map = new Map();
  for (const p of payments) {
    if (!p.subCategory || typeof p.amount !== 'number') continue; // Actual-only rows aren't spending
    const month = (p.date || '').slice(0, 7);
    if (!month) continue;
    const key = `${month}|${p.category}|${p.subCategory}`;
    const entry = map.get(key) || {
      month, category: p.category, subCategory: p.subCategory,
      expenses: 0, pct: null, reason: '', derived: true, // subcategory rows, from payments.csv
    };
    entry.expenses += (p.amount || 0);
    map.set(key, entry);
  }
  return [...map.values()].map(r => ({ ...r, expenses: Math.abs(r.expenses) }));
}

function renderCategoriesTab() {
  const months = [...new Set(state.categories.map(r => r.month))].sort();
  const from = document.getElementById('cat-from');
  const to = document.getElementById('cat-to');
  from.innerHTML = '';
  to.innerHTML = '';
  months.forEach(m => {
    from.appendChild(new Option(m, m));
    to.appendChild(new Option(m, m));
  });
  // Defaults: drive from the global Date Range so the categories tab respects it on first open.
  const dr = state.dateRange;
  const startM = dr.start.slice(0, 7);
  const endM = dr.end.slice(0, 7);
  const defaultFrom = months.find(m => m >= startM) || months[0];
  const defaultTo = [...months].reverse().find(m => m <= endM) || months[months.length - 1];
  from.value = defaultFrom;
  to.value = defaultTo;
  restoreControl(from);
  restoreControl(to);

  const dimSel = document.getElementById('cat-dimension');
  restoreControl(dimSel);

  const filteredCategories = filterByMonthIso(state.categories, state.dateRange);
  const filteredPayments = filterByDateString(state.payments, state.dateRange);
  const subRows = buildSubCategoryRows(filteredPayments);
  const combinedRows = [
    ...filteredCategories.map(r => ({ ...r, subCategory: '' })),
    ...subRows,
  ].sort((a, b) =>
    (a.category || '').localeCompare(b.category || '') ||
    (a.subCategory || '').localeCompare(b.subCategory || '')
  );

  const columns = [
    { key: 'month', label: 'Month', type: 'string', filterSelect: true },
    { key: 'category', label: 'Category', type: 'string', filterSelect: true },
    { key: 'subCategory', label: 'SubCategory', type: 'string' },
    { key: 'expenses', label: 'Expenses', type: 'number', decimals: 0 },
    { key: 'pct', label: '%', type: 'number', decimals: 0, format: v => v === null ? '' : `${Math.round(v * 100)}%` },
    // "vs 3M avg": 1 − this month ÷ avg(previous 3) (js/categories.js). Shown as how much
    // the month is above (+) or below (−) its 3-month average.
    { key: 'vs3m', label: 'vs 3M avg', type: 'number', colorPositive: true, format: v => v === null || v === undefined ? '' : `${v > 0 ? '−' : v < 0 ? '+' : '±'}${Math.abs(Math.round(v * 100))}%` },
    { key: 'reason', label: 'Diff/Reason', type: 'string' },
  ];
  const badge = document.getElementById('badge-categories');

  // Charts mirror the table's visible rows so they respond to EVERY filter
  // (dropdowns, per-column filters, search). The table's combinedRows mix two
  // granularities, so chart only the matching one to avoid double-counting:
  // Category mode → category-level rows (no subCategory); Subcategory mode → the
  // payment-derived rows (subCategory set).
  const drawCharts = (visible) => {
    const dim = dimSel.value; // 'category' | 'subCategory'
    const rows = dim === 'subCategory'
      ? visible.filter(r => r.subCategory)
      : visible.filter(r => !r.subCategory);
    pieExpensesByCategory(rows, dim);
    stackedBarCategoriesByMonth(rows, dim);
    const noun = dim === 'subCategory' ? 'subcategory' : 'category';
    document.getElementById('chart-pie-title').textContent = `Expenses by ${noun}`;
    document.getElementById('chart-stack-title').textContent =
      `${noun.charAt(0).toUpperCase() + noun.slice(1)} spend per month`;
  };

  // The local From/To plus the GLOBAL Category/SubCategory filters drive the table's
  // extra filter; the charts follow via onUpdate.
  const buildFilter = () => {
    const fromM = from.value;
    const toM = to.value;
    const cats = state.filters.categories;
    const subs = state.filters.subCategories;
    return r => {
      if (fromM && r.month < fromM) return false;
      if (toM && r.month > toM) return false;
      if (cats.length && !cats.includes(r.category)) return false;
      // SubCategory rows only exist in the payment-derived rows; a category-level
      // row (subCategory === '') is dropped when specific subcategories are chosen.
      if (subs.length && !subs.includes(r.subCategory)) return false;
      return true;
    };
  };

  state.tables.categories = renderTable(document.getElementById('table-categories'), combinedRows, columns, {
    persistKey: 'categories',
    // Only the Diff/Reason note of a category row can be edited — everything else is
    // calculated from payments.csv / income.csv (js/categories.js).
    rowActions: [{ label: 'Edit Diff/Reason', icon: PENCIL, className: 'row-edit', onClick: r => editReason(r) }],
    rowSelectable: r => !r.derived && r.category !== 'Total',
    rowClass: r => (r.derived ? 'row-sub' : ''),
    sortKey: 'month',
    sortDir: 'desc',
    extraFilter: buildFilter(),
    onUpdate: visible => {
      badge.textContent = `${visible.length} / ${combinedRows.length} rows`;
      drawCharts(visible);
    },
  });

  applySavedSearch('categories');
  const applyExtra = e => { rememberControl(e.target); state.tables.categories.setExtraFilter(buildFilter()); };
  // Use `onchange` (single-handler property) so re-renders replace, not stack.
  from.onchange = applyExtra;
  to.onchange = applyExtra;
  // Dimension only changes how the (unchanged) visible rows are grouped.
  dimSel.onchange = () => { rememberControl(dimSel); drawCharts(state.tables.categories.getVisible()); };
}

function renderPaymentsTab() {
  const columns = [
    { key: 'source', label: 'Source', type: 'string', filterSelect: true },
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'text', label: 'Text', type: 'string', cardTitle: true },
    { key: 'amount', label: 'Amount', type: 'number', decimals: 2, debit: true },
    { key: 'category', label: 'Category', type: 'string', filterSelect: true },
    { key: 'subCategory', label: 'SubCategory', type: 'string', filterSelect: true },
    { key: 'notes', label: 'Notes', type: 'string' },
    { key: 'balance', label: 'Balance', type: 'number', decimals: 2 },
    { key: 'actual', label: 'Actual', type: 'number', decimals: 2, debit: true },
  ];
  const filtered = filterByDateString(state.payments, state.dateRange);
  const badge = document.getElementById('badge-payments');
  const badgeSum = document.getElementById('badge-payments-sum');

  const srcSel = document.getElementById('pay-source');
  // Reset and repopulate (handles re-renders after Date Range changes)
  srcSel.innerHTML = '<option value="">(All)</option>';
  const sources = [...new Set(filtered.map(p => p.source).filter(Boolean))].sort();
  sources.forEach(s => srcSel.appendChild(new Option(s, s)));

  restoreControl(srcSel);

  // Local Source, plus the GLOBAL Category/SubCategory filters (the global Date Range
  // is applied above via filterByDateString).
  const buildFilter = () => {
    const src = srcSel.value;
    const cats = state.filters.categories;
    const subs = state.filters.subCategories;
    if (!src && !cats.length && !subs.length) return null;
    return r => {
      if (src && r.source !== src) return false;
      if (cats.length && !cats.includes(r.category)) return false;
      if (subs.length && !subs.includes(r.subCategory)) return false;
      return true;
    };
  };

  const editPayment = (payment, mode) => {
    const categories = new Map();
    for (const p of state.payments) {
      if (!p.category || p.category === 'Unclassified') continue;
      if (!categories.has(p.category)) categories.set(p.category, new Set());
      if (p.subCategory) categories.get(p.category).add(p.subCategory);
    }
    openPaymentEditor({ payment, mode, categories, sources: [...new Set(state.payments.map(p => p.source).filter(Boolean))],
      onSaved: (msg, { push } = {}) => { refreshFromStorage().then(() => { toast(`✓ ${msg}`); if (push) pushInBackground(); }); } });
  };
  state.tables.payments = renderTable(document.getElementById('table-payments'), filtered, columns, {
    persistKey: 'payments',
    rowActions: [
      { label: 'Edit payment', icon: PENCIL, className: 'row-edit', onClick: r => editPayment(r, 'edit') },
      { label: 'Delete payment', icon: TRASH, className: 'row-delete', onClick: r => editPayment(r, 'delete') },
    ],
    sortKey: 'date',
    sortDir: 'desc',
    extraFilter: buildFilter(),
    onUpdate: visible => {
      const sum = visible.reduce((acc, r) => acc + (r.amount || 0), 0);
      badge.textContent = `${visible.length} / ${filtered.length} rows (of ${state.payments.length} total)`;
      badgeSum.textContent = `Σ ${formatChf(sum, { decimals: 0 })}`;
    },
  });

  applySavedSearch('payments');
  const applyExtra = e => { rememberControl(e.target); state.tables.payments.setExtraFilter(buildFilter()); };
  srcSel.onchange = applyExtra;
}

// ---- chart colors (Settings tab) -----------------------------------------
const CATEGORY_COLORS_KEY = 'category_colors';
const SUBCATEGORY_COLORS_KEY = 'subcategory_colors';

function allCategoryNames() {
  return [...new Set([
    ...state.categories.map(r => r.category),
    ...state.payments.map(p => p.category),
  ].filter(c => c && c !== 'Total'))].sort();
}
function allSubcategoryNames() {
  return [...new Set(state.payments.map(p => p.subCategory).filter(Boolean))].sort();
}

function loadColorOverrides(key) {
  try { return JSON.parse(getItem(key) || '{}'); }
  catch { return {}; }
}
function saveColorOverrides(key, map) { setItem(key, JSON.stringify(map)); }

// Resolve a set of names to colors: a user override if set, else a stable palette
// color by position in the sorted list.
function resolveColors(names, overrides) {
  const map = {};
  names.forEach((name, i) => { map[name] = overrides[name] || PALETTE[i % PALETTE.length]; });
  return map;
}

// Push the merged category + subcategory color map into charts.js so charts always
// paint each label the same way (category mode uses category names, subcategory mode
// uses subcategory names — a single by-name map serves both; category wins any clash).
function applyChartColors() {
  const cat = resolveColors(allCategoryNames(), loadColorOverrides(CATEGORY_COLORS_KEY));
  const sub = resolveColors(allSubcategoryNames(), loadColorOverrides(SUBCATEGORY_COLORS_KEY));
  setChartColors({ ...sub, ...cat });
}

// Chart colors are consumed by the Categories-tab charts; force a redraw next visit.
function invalidateChartTabs() {
  delete state.rendered.categories;
  delete state.rendered.overview;
}

// Render one color-picker list (category or subcategory) into a container.
function renderColorRows(container, names, storageKey) {
  if (!container) return;
  container.innerHTML = '';
  if (!names.length) {
    container.innerHTML = '<p class="muted small">None in the loaded data.</p>';
    return;
  }
  const overrides = loadColorOverrides(storageKey);
  names.forEach((name, i) => {
    const def = PALETTE[i % PALETTE.length];
    const row = document.createElement('div');
    row.className = 'setting-row';

    const input = document.createElement('input');
    input.type = 'color';
    input.value = overrides[name] || def;
    input.setAttribute('aria-label', `Color for ${name}`);
    input.addEventListener('input', () => {
      const o = loadColorOverrides(storageKey);
      o[name] = input.value;
      saveColorOverrides(storageKey, o);
      applyChartColors();
      invalidateChartTabs();
    });

    const nameSpan = document.createElement('span');
    nameSpan.className = 'setting-name';
    nameSpan.textContent = name;

    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'btn-ghost-small';
    reset.textContent = 'Reset';
    reset.addEventListener('click', () => {
      const o = loadColorOverrides(storageKey);
      delete o[name];
      saveColorOverrides(storageKey, o);
      input.value = def;
      applyChartColors();
      invalidateChartTabs();
    });

    row.append(input, nameSpan, reset);
    container.appendChild(row);
  });
}

function renderSettingsTab() {
  renderColorRows(document.getElementById('settings-categories'), allCategoryNames(), CATEGORY_COLORS_KEY);
  renderColorRows(document.getElementById('settings-subcategories'), allSubcategoryNames(), SUBCATEGORY_COLORS_KEY);
}

function renderTabContent(name) {
  switch (name) {
    case 'overview': renderOverview(); break;
    case 'income': renderIncomeTab(); break;
    case 'categories': renderCategoriesTab(); break;
    case 'payments': renderPaymentsTab(); break;
    case 'chat': initChat(state); break;
    case 'settings': renderSettingsTab(); break;
  }
}

function getActiveTabName() {
  const t = document.querySelector('.tab.active');
  return t ? t.dataset.tab : 'overview';
}

// Shared by every global control (Date Range, Category, SubCategory): invalidate all
// tabs that depend on the changed state, drop a notice in chat, and re-render the
// active tab. Keep `chat` rendered so we don't re-bind chat handlers (chat reads
// state.dateRange / state.filters live on send).
function invalidateAndRerender(notice) {
  const chatWasRendered = state.rendered.chat;
  state.rendered = {};
  if (chatWasRendered) state.rendered.chat = true;
  noteContextChange(notice);
  recomputeCostPreview();
  const active = getActiveTabName();
  if (active !== 'chat') {
    renderTabContent(active);
    state.rendered[active] = true;
  }
}

function onDateRangeChange() {
  const from = document.getElementById('date-from').value;
  const to = document.getElementById('date-to').value;
  state.dateRange = computeDateRange(from, to);
  savePersistedFilters();
  invalidateAndRerender(`Date Range changed to ${from || 'beginning'} → ${to || 'now'} — subsequent answers reflect the new range.`);
}

// Compact multi-select: a button that opens a popover of checkboxes. Keeps its own
// selection Set; calls onChange([...selected]) on every toggle. setOptions() drops
// any previously-selected value that no longer exists (used for the subcat cascade).
function createMultiSelect(rootId, { allLabel, onChange }) {
  const root = document.getElementById(rootId);
  const toggle = root.querySelector('.ms-toggle');
  const summary = root.querySelector('.ms-summary');
  const panel = root.querySelector('.ms-panel');
  let options = [];
  let selected = new Set();

  const renderSummary = () => {
    summary.textContent = selected.size === 0 ? allLabel
      : selected.size === 1 ? [...selected][0]
      : `${selected.size} selected`;
  };
  const renderPanel = () => {
    panel.innerHTML = '';
    if (!options.length) {
      const e = document.createElement('div');
      e.className = 'ms-empty'; e.textContent = '(none)';
      panel.appendChild(e);
      return;
    }
    const controls = document.createElement('div');
    controls.className = 'ms-controls';
    const mkLink = (text, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ms-link'; b.textContent = text;
      b.addEventListener('click', () => { fn(); renderSummary(); renderPanel(); onChange([...selected]); });
      return b;
    };
    controls.append(
      mkLink('Select all', () => { selected = new Set(options); }),
      mkLink('Select none', () => { selected = new Set(); }),
    );
    panel.appendChild(controls);
    options.forEach(opt => {
      const label = document.createElement('label');
      label.className = 'ms-option';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = selected.has(opt);
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(opt); else selected.delete(opt);
        renderSummary();
        onChange([...selected]);
      });
      label.append(cb, document.createTextNode(' ' + opt));
      panel.appendChild(label);
    });
  };

  toggle.addEventListener('click', () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!root.contains(e.target)) { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); }
  });

  renderSummary();
  return {
    setOptions(values) {
      options = values;
      selected = new Set([...selected].filter(s => values.includes(s)));
      renderSummary();
      renderPanel();
    },
    setSelected(values) {
      selected = new Set((values || []).filter(v => options.includes(v)));
      renderSummary();
      renderPanel();
    },
    getSelected() { return [...selected]; },
  };
}

let msCategory = null;
let msSubcategory = null;

function ensureMultiSelects() {
  if (msCategory) return;
  msCategory = createMultiSelect('ms-category', { allLabel: 'All', onChange: onGlobalCategoryChange });
  msSubcategory = createMultiSelect('ms-subcategory', { allLabel: 'All', onChange: onGlobalSubcategoryChange });
}

// Global header filters (Date Range + Category/SubCategory selections) persist across
// browser refreshes via this localStorage slot.
const FILTERS_STORAGE = 'global_filters';
function loadPersistedFilters() {
  try { return JSON.parse(getItem(FILTERS_STORAGE) || '{}'); }
  catch { return {}; }
}
function savePersistedFilters() {
  setItem(FILTERS_STORAGE, JSON.stringify({
    rangeFrom: state.dateRange.from,
    rangeTo: state.dateRange.to,
    categories: state.filters.categories,
    subCategories: state.filters.subCategories,
  }));
}

// Tab-local filter controls (search boxes, Categories chart selectors, Payments
// Source/From/To) persist across sessions in one slot keyed by element id.
const TAB_FILTERS_STORAGE = 'tab_filters';
const REMOVED_TAB_FILTERS = ['pay-category', 'pay-subcategory', 'pay-from', 'pay-to'];
function loadTabFilters() {
  let all;
  try { all = JSON.parse(getItem(TAB_FILTERS_STORAGE) || '{}'); } catch { return {}; }
  if (REMOVED_TAB_FILTERS.some(k => k in all)) {
    for (const k of REMOVED_TAB_FILTERS) delete all[k];
    setItem(TAB_FILTERS_STORAGE, JSON.stringify(all));
  }
  return all;
}
function saveTabFilter(id, value) {
  const all = loadTabFilters();
  if (value === '' || value == null) delete all[id]; else all[id] = value;
  setItem(TAB_FILTERS_STORAGE, JSON.stringify(all));
}
// Restore a control's saved value (selects only if the option still exists).
function restoreControl(el) {
  const v = loadTabFilters()[el.id || el.name];
  if (v == null) return;
  if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === v)) return;
  el.value = v;
}
const rememberControl = el => saveTabFilter(el.id || el.name, el.value);

// Re-apply a tab's saved search text to its freshly rendered table.
function applySavedSearch(target) {
  const s = document.querySelector(`.global-search[data-target="${target}"]`);
  if (!s) return;
  restoreControl(s);
  if (s.value && state.tables[target]) state.tables[target].setGlobal(s.value);
}

// Category options come from the calculated categories + payments (minus the 'Total' summary
// row). Subcategories live only on payments and cascade from the chosen categories.
// Selections are restored from the persisted filters on first populate.
function populateGlobalFilters() {
  ensureMultiSelects();
  const persisted = loadPersistedFilters();
  msCategory.setOptions(allCategoryNames());
  msCategory.setSelected(persisted.categories || []);
  state.filters.categories = msCategory.getSelected();
  populateGlobalSubcategories(persisted.subCategories || []);
}

// `seed` (optional) restores a persisted subcategory selection on first load. On a
// category change it's omitted, so the current selection is just pruned to what's valid.
function populateGlobalSubcategories(seed) {
  const cats = state.filters.categories;
  const pool = cats.length ? state.payments.filter(p => cats.includes(p.category)) : state.payments;
  const subs = [...new Set(pool.map(p => p.subCategory).filter(Boolean))].sort();
  msSubcategory.setOptions(subs);
  if (seed) msSubcategory.setSelected(seed);
  state.filters.subCategories = msSubcategory.getSelected();
}

function filterNotice() {
  const c = state.filters.categories;
  const s = state.filters.subCategories;
  const cLabel = c.length ? c.join(', ') : 'All categories';
  const sLabel = s.length ? s.join(', ') : 'all subcategories';
  return `Filter changed to ${cLabel} / ${sLabel} — subsequent answers reflect it.`;
}

function onGlobalCategoryChange(selected) {
  state.filters.categories = selected;
  populateGlobalSubcategories(); // re-cascade; drops sub selections no longer available
  savePersistedFilters();
  invalidateAndRerender(filterNotice());
}

function onGlobalSubcategoryChange(selected) {
  state.filters.subCategories = selected;
  savePersistedFilters();
  invalidateAndRerender(filterNotice());
}

function wireTabs() {
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
    setItem('active_tab', t.dataset.tab);
    activateTab(t.dataset.tab);
  }));
  document.querySelectorAll('.global-search').forEach(s => {
    s.addEventListener('input', () => {
      rememberControl(s);
      const t = state.tables[s.dataset.target];
      if (t) t.setGlobal(s.value);
    });
  });
  const fromInput = document.getElementById('date-from');
  const toInput = document.getElementById('date-to');
  if (fromInput && toInput) {
    fromInput.value = state.dateRange.from;
    toInput.value = state.dateRange.to;
    fromInput.addEventListener('change', onDateRangeChange);
    toInput.addEventListener('change', onDateRangeChange);
  }
  // The global Category / SubCategory multi-selects wire their own change handlers
  // (createMultiSelect → onChange), set up in populateGlobalFilters/ensureMultiSelects.
}

// Small transient notice in the corner (auto-sync results).
function toast(message, kind = '') {
  let box = document.getElementById('toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toast';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.append(box);
  }
  box.className = `toast show ${kind}`;
  box.textContent = message;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.classList.remove('show'), kind === 'err' ? 8000 : 4000);
}

const PENCIL = ['M21.17 6.81a2.83 2.83 0 0 0-4-4L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z', 'm15 5 4 4'];
const TRASH = ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'];

// Local data changed (edit/delete of a payment): reload state from storage and redraw,
// keeping filters and scroll position.
async function refreshFromStorage() {
  const y = window.scrollY;
  const [income, categories, payments] = await Promise.all([loadIncome(), loadCategories(), loadPayments()]);
  state.income = income;
  state.categories = categories;
  state.payments = payments.sort((a, b) => a.date.localeCompare(b.date));
  populateGlobalFilters();
  invalidateAndRerender('Payments changed — subsequent answers use the new data.');
  requestAnimationFrame(() => window.scrollTo(0, y));
}

// Auto-sync pulled new CSVs into storage: reload them into state and redraw,
// keeping every filter (they live in storage / state, not in the rendered DOM).
async function reloadData(types) {
  if (!state.payments.length && !state.income.length) { location.reload(); return; }
  const [income, categories, payments] = await Promise.all([loadIncome(), loadCategories(), loadPayments()]);
  state.income = income;
  state.categories = categories;
  state.payments = payments.sort((a, b) => a.date.localeCompare(b.date));
  populateGlobalFilters();
  invalidateAndRerender(`New ${types.join(', ')} data pulled from GitHub — subsequent answers use it.`);
  toast(`↻ New ${types.map(t => `${t}.csv`).join(', ')} pulled from GitHub`);
}

// First start (no data yet): choose between importing your own data and the demo.
function showWelcome(openImport) {
  document.getElementById('welcome-modal')?.remove();
  const m = document.createElement('div');
  m.id = 'welcome-modal';
  m.className = 'import-modal';
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.setAttribute('aria-labelledby', 'welcome-title');
  m.innerHTML = `
    <div class="import-backdrop"></div>
    <div class="import-dialog welcome-dialog">
      <h2 id="welcome-title">Welcome to FinTool</h2>
      <p class="import-hint">See where your money goes — income, spending by category and every payment, from CSV files you keep in your own GitHub repository.</p>
      <div class="welcome-options">
        <button type="button" class="welcome-option" data-choice="mine">
          <strong>Import my data</strong>
          <span>Connect your GitHub data folder or drop your CSV files.</span>
        </button>
        <button type="button" class="welcome-option" data-choice="demo">
          <strong>Import demo data</strong>
          <span>Explore FinTool with anonymized example data (Jan 2025 – Nov 2026). Read-only.</span>
        </button>
      </div>
      <div class="cc-status welcome-status" role="status" aria-live="polite"></div>
    </div>`;
  const status = m.querySelector('.welcome-status');
  m.querySelector('[data-choice=mine]').addEventListener('click', () => { m.remove(); openImport?.(); });
  m.querySelector('[data-choice=demo]').addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    status.className = 'cc-status welcome-status';
    status.textContent = 'Loading the demo data…';
    try {
      await loadDemoData();
      location.reload();
    } catch (err) {
      status.className = 'cc-status welcome-status err';
      status.textContent = `Couldn't load the demo data: ${err.message}`;
      e.currentTarget.disabled = false;
    }
  });
  document.body.append(m);
  m.querySelector('[data-choice=mine]').focus();
}

async function main(openImport) {
  setStatus('Loading CSVs…');
  try {
    const [income, categories, payments] = await Promise.all([loadIncome(), loadCategories(), loadPayments()]);
    state.income = income;
    state.categories = categories;
    state.payments = payments.sort((a, b) => a.date.localeCompare(b.date));
    window.__data = state;
    setStatus(`Loaded ${income.length} income, ${categories.length} categories, ${payments.length} payments`);
    const persisted = loadPersistedFilters();
    if ('rangeFrom' in persisted || 'rangeTo' in persisted) {
      state.dateRange = computeDateRange(persisted.rangeFrom || '', persisted.rangeTo || '');
    } else if (persisted.range) {
      // Legacy preset (pre-date-picker): map to an equivalent from/to.
      const legacyMonthsAgo = { last6mo: 5, last12mo: 11, last24mo: 23 };
      state.dateRange = persisted.range === 'all'
        ? computeDateRange('', '')
        : computeDateRange(monthAgo(legacyMonthsAgo[persisted.range] ?? 11), monthAgo(0));
    }
    applyChartColors();
    populateGlobalFilters();
    wireTabs();
    activateTab(getItem('active_tab') || 'overview');
    console.assert(income.length >= 6, 'income rows look low');
    console.assert(categories.length >= 25, 'categories rows look low');
    console.assert(payments.length >= 100, 'payments rows look low');
  } catch (e) {
    if (e instanceof NoDataError) {
      setStatus('No data yet — import your own data or try the demo.');
      showWelcome(openImport);
      return;
    }
    setStatus(`Failed to load data: ${e.message}`);
    console.error(e);
    if (openImport) openImport();
  }
}

function wireDemoButton() {
  const btn = document.getElementById('btn-demo');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const lines = ['Switch to the demo data?', ''];
    if (getItem('github_url') && getItem('github_url') !== DEMO_URL) {
      lines.push('This disconnects your GitHub data folder and removes your token from this browser — your data on GitHub stays untouched.',
        'To get back, enter your folder URL and token in Import → GitHub (or open your share link).');
    } else if (!getItem('github_url')) {
      lines.push('The data in this browser is replaced by the demo.');
    }
    const n = pendingCount();
    if (n) lines.push('', `⚠ ${n} change${n === 1 ? '' : 's'} not pushed to GitHub yet will be discarded.`);
    if (!confirm(lines.join('\n'))) return;
    try {
      await loadDemoData();
    } catch (err) {
      alert(`Couldn't load demo data: ${err.message}`);
      return;
    }
    location.reload();
  });
}

// Sync button (shown once a GitHub source is saved). Shows the sync state:
//   ↑n  — n payment changes saved in this browser only (outbox), not pushed yet
//   ↓   — new data on GitHub that could not be pulled automatically (see its tooltip)
// Click: push the outbox (if any), then re-pull the latest CSVs and reload.
let syncState = { incoming: '' };
function renderSyncButton() {
  const btn = document.getElementById('btn-refresh');
  if (!btn || btn.hidden) return;
  let badge = btn.querySelector('.sync-badge');
  if (!badge) { badge = document.createElement('span'); badge.className = 'sync-badge'; btn.append(badge); }
  const n = pendingCount();
  const parts = [n ? `↑${n}` : '', syncState.incoming ? '↓' : ''].filter(Boolean);
  badge.textContent = parts.join(' ');
  badge.hidden = !parts.length;
  btn.classList.toggle('dirty', !!parts.length);
  btn.title = [
    n ? `${n} payment change${n === 1 ? '' : 's'} saved in this browser only — click to push to GitHub` : '',
    syncState.incoming ? `GitHub has changes that weren't pulled: ${syncState.incoming} — click to pull` : '',
    !parts.length ? 'In sync with GitHub (checked every minute) — click to re-pull the latest CSVs' : '',
  ].filter(Boolean).join('\n');
  btn.setAttribute('aria-label', parts.length ? `Sync with GitHub (${parts.join(' ')})` : 'Sync with GitHub');
}

// Push the outbox without blocking the UI (after an edit was saved locally): the sync icon
// spins, the result is a toast. One push at a time; changes queued meanwhile go in a
// follow-up push. A failed push leaves everything queued (↑n) for the sync button.
let bgPushing = false;
let bgPushAgain = false;
async function pushInBackground() {
  if (bgPushing) { bgPushAgain = true; return; }
  if (!pendingCount()) return;
  bgPushing = true;
  const btn = document.getElementById('btn-refresh');
  btn?.classList.add('refreshing');
  try {
    let pushed = 0;
    const missing = [];
    do {
      bgPushAgain = false;
      const res = await pushOutbox();
      pushed += res.pushed;
      missing.push(...res.missing);
    } while (bgPushAgain && pendingCount());
    await refreshFromStorage();
    toast(missing.length
      ? `⚠ Pushed to GitHub, but ${missing.length} change${missing.length === 1 ? '' : 's'} didn't match GitHub's payments.csv (changed elsewhere) and ${missing.length === 1 ? 'was' : 'were'} skipped`
      : `✓ ${pushed} change${pushed === 1 ? '' : 's'} pushed to GitHub`, missing.length ? 'err' : '');
  } catch (e) {
    toast(`⚠ Push to GitHub failed (${String(e.message).split('\n')[0]}) — changes are saved here and queued; push with the sync button`, 'err');
  } finally {
    bgPushing = false;
    btn?.classList.remove('refreshing');
    renderSyncButton();
  }
}

function wireRefreshButton() {
  const btn = document.getElementById('btn-refresh');
  if (!btn) return;
  if (!getItem('github_url')) return;
  btn.removeAttribute('hidden');
  renderSyncButton();
  window.addEventListener(OUTBOX_EVENT, renderSyncButton);
  window.addEventListener('storage', e => { if (e.key === '/fintool/outbox') renderSyncButton(); });
  btn.addEventListener('click', async () => {
    if (bgPushing) { toast('A push to GitHub is already running…'); return; }
    btn.disabled = true;
    btn.classList.add('refreshing'); // spins the icon (see styles.css)
    try {
      if (pendingCount()) {
        const res = await pushOutbox();
        const warn = [res.missing.length ? `${res.missing.length} recategorized payment${res.missing.length === 1 ? ' was' : 's were'} not found on GitHub (changed elsewhere) and left as is.` : '', res.catNote].filter(Boolean);
        if (warn.length) alert(`Pushed ${res.pushed} payment change${res.pushed === 1 ? '' : 's'} to GitHub.\n\n${warn.join('\n')}`);
      }
      await importFromGithub({ url: getItem('github_url'), pat: getItem('github_pat') });
    } catch (err) {
      alert(`Couldn't sync with GitHub: ${err.message}`);
      btn.disabled = false;
      btn.classList.remove('refreshing');
      renderSyncButton();
      return;
    }
    location.reload();
  });
}

// If the page was opened with a #cfg= share link, decode it and offer to save the values.
// The hash is consumed: it is removed from the URL once handled (accepted, declined or
// already in sync). Leaving it there made every later reload (Import, Refresh, screenshot
// save) re-offer the OLD values and could silently restore a stale token, which the next
// share link would then carry.
function importSharedConfig() {
  const incoming = decodeConfig(location.hash);
  if (!incoming) return;
  // The link stays in the address bar while it matches the saved settings (so "Add to Home
  // Screen" keeps it) and is dropped once it doesn't (see share.js).
  const id = shareLinkId(location.hash);
  if (seenShareLink(id)) {
    // Handled before (e.g. a home-screen icon that always opens this link): never ask
    // again; if the settings were changed since, the link is outdated — drop it.
    if (shareLinkOutdated(incoming)) clearShareHash();
    return;
  }
  rememberShareLink(id);
  // A token GitHub has already rejected (401) in this browser is never re-imported —
  // old links/bookmarks kept putting a dead token back.
  if (incoming.github_pat && isRejectedToken(incoming.github_pat)) {
    alert(`This link contains a GitHub token that GitHub has already rejected (${tokenFingerprint(incoming.github_pat)}). It was not imported; your saved token is unchanged.`);
    delete incoming.github_pat;
  }
  const d = diffConfig(incoming);
  // Replacing an existing token gets its own, explicit question showing both tokens.
  if (d.overwrite.includes('github_pat')) {
    const keep = !confirm(`Replace your saved GitHub token?\n\nSaved:     ${tokenFingerprint(getItem('github_pat'))}\nFrom link: ${tokenFingerprint(incoming.github_pat)}\n\nCancel keeps the saved token.`);
    if (keep) { delete incoming.github_pat; d.overwrite = d.overwrite.filter(k => k !== 'github_pat'); }
  }
  if (d.new.length || d.overwrite.length) {
    const lines = ['Import shared configuration?', ''];
    if (d.new.length) {
      lines.push('New:');
      for (const k of d.new) lines.push(`  ${k}: ${maskValue(k, incoming[k])}`);
    }
    if (d.overwrite.length) {
      lines.push('Overwrite existing:');
      for (const k of d.overwrite) lines.push(`  ${k}: ${maskValue(k, incoming[k])}`);
    }
    // Never write an empty value into storage (incoming is already filtered by decodeConfig;
    // this guard makes the invariant explicit so a blank can never overwrite a real value).
    if (confirm(lines.join('\n'))) for (const k of [...d.new, ...d.overwrite]) if (incoming[k]) setItem(k, incoming[k]);
  }
  // Declined (or a rejected token left out): the link doesn't match what's saved — drop it.
  if (shareLinkOutdated(decodeConfig(location.hash))) clearShareHash();
}

// Copy a share link (config + keys) to the clipboard. The link carries secrets in its hash.
function wireShareButton() {
  const btn = document.getElementById('btn-share');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const cfg = collectConfig();
    if (!Object.keys(cfg).length) {
      alert('Nothing to share — no GitHub URL or API keys saved yet.');
      return;
    }
    const url = buildShareUrl(cfg);
    try {
      await navigator.clipboard.writeText(url);
      alert('Share link copied to clipboard.\n\nIt contains your keys in the link — share it privately.');
    } catch {
      prompt('Copy this link (contains your keys — share privately):', url);
    }
  });
}

// Semver from package.json, injected at build time by vite.config.js `define`.
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

document.addEventListener('DOMContentLoaded', async () => {
  // Ask the browser not to evict our storage (Safari may otherwise clear it under ITP/storage pressure).
  try { navigator.storage?.persist?.(); } catch { /* unsupported */ }
  const ver = document.getElementById('app-version');
  if (ver && APP_VERSION) {
    ver.textContent = `v${APP_VERSION}`;
    // Links to the changelog on GitHub (new tab) — see index.html.
    ver.title = `FinTool ${APP_VERSION} — open the changelog on GitHub`;
  }
  importSharedConfig();
  // Editing the address bar to add/replace only the #cfg= fragment is a same-document
  // navigation: it fires hashchange but NOT DOMContentLoaded, so re-check on hashchange
  // too. Otherwise pasting a share link into an already-open tab silently does nothing.
  window.addEventListener('hashchange', importSharedConfig);
  const { open } = initImporter(() => location.reload());
  wireDemoButton();
  wireShareButton();
  document.getElementById('btn-backup')?.addEventListener('click', () => openBackupDialog());
  wireRefreshButton();
  if (getItem('push_after_reload')) { removeItem('push_after_reload'); pushInBackground(); }
  // Table headers stick below the sticky topbar: keep its height in a CSS variable.
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    const setTopbarH = () => document.documentElement.style.setProperty('--topbar-h', `${topbar.offsetHeight}px`);
    setTopbarH();
    if ('ResizeObserver' in window) new ResizeObserver(setTopbarH).observe(topbar);
    else window.addEventListener('resize', setTopbarH);
  }
  initScreenshotImporter();
  // Recategorize exactly what the Payments table currently shows (all filters applied).
  document.getElementById('btn-recategorize')?.addEventListener('click', () => {
    const visible = state.tables.payments?.getVisible() || [];
    if (!visible.length) { alert('No payments shown — adjust the filters first.'); return; }
    openRecategorize(visible);
  });
  document.getElementById('btn-add-income')?.addEventListener('click', () =>
    openIncomeDialog({ income: state.income, categories: state.categories }));
  await main(open);
  // Background job: check GitHub for new data every minute while the app is open.
  startAutoSync({
    onChange: types => { syncState.incoming = ''; renderSyncButton(); reloadData(types).catch(e => console.error('auto-sync reload failed', e)); },
    onOk: () => { if (syncState.incoming) { syncState.incoming = ''; renderSyncButton(); } },
    onError: e => {
      // Only a file that is on GitHub but couldn't be applied counts as "to pull".
      if (e.kind === 'invalid') { syncState.incoming = String(e.message).split('\n')[0]; renderSyncButton(); }
      toast(`Auto-sync ${e.kind === 'auth' || e.status === 401 ? 'paused (token rejected — update it in Import)' : 'failed'}: ${String(e.message).split('\n')[0]}`, 'err');
    },
  });
});
