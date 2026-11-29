import { formatChf } from './parsers.js';

export const PALETTE = [
  '#2563eb', '#16a34a', '#dc2626', '#f59e0b', '#7c3aed',
  '#0891b2', '#db2777', '#65a30d', '#9333ea', '#ea580c',
  '#0ea5e9', '#84cc16',
];

// Colors keyed by chart label (category OR subcategory name), set from Settings via
// setChartColors. keyColor() prefers an explicit color for the label, else the palette.
let keyColors = {};
export function setChartColors(map) { keyColors = map || {}; }
function keyColor(key, i) { return keyColors[key] || PALETTE[i % PALETTE.length]; }

Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';
Chart.defaults.font.size = 11;
Chart.defaults.plugins.legend.labels.boxWidth = 12;

const currencyTick = v => formatChf(v, { decimals: 0 });

const charts = {};
// Every chart fills a fixed-height box (.chart-box, sized in CSS per screen width)
// instead of keeping a 2:1 aspect ratio — on tablets the ratio left legends and axis
// labels squeezing the plot into a thin strip.
function mount(id, config) {
  if (charts[id]) charts[id].destroy();
  const canvas = document.getElementById(id);
  if (!canvas) return null;
  if (!canvas.parentElement.classList.contains('chart-box')) {
    const box = document.createElement('div');
    box.className = 'chart-box';
    canvas.replaceWith(box);
    box.append(canvas);
  }
  config.options = { ...(config.options || {}), maintainAspectRatio: false };
  charts[id] = new Chart(canvas, config);
  return charts[id];
}

export function lineBankBalance(income) {
  const rows = income.filter(r => r.bankBalance !== null).sort((a, b) => a.month.localeCompare(b.month));
  mount('chart-balance', {
    type: 'line',
    data: {
      labels: rows.map(r => r.month),
      datasets: [{
        label: 'Bank balance',
        data: rows.map(r => r.bankBalance),
        borderColor: PALETTE[0],
        backgroundColor: PALETTE[0] + '22',
        fill: true,
        tension: 0.25,
        pointRadius: 2,
      }],
    },
    options: {
      responsive: true,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => formatChf(c.parsed.y, { decimals: 2 }) } } },
      scales: { y: { ticks: { callback: currencyTick } } },
    },
  });
}

export function lineIncomeExpensesBalance(income) {
  const rows = income
    .filter(r => r.netIncome !== null || r.expenses !== null || r.bankBalance !== null)
    .sort((a, b) => a.month.localeCompare(b.month));
  mount('chart-income-trend', {
    type: 'line',
    data: {
      labels: rows.map(r => r.month),
      datasets: [
        { label: 'Net income',   data: rows.map(r => r.netIncome),   borderColor: '#16a34a', backgroundColor: '#16a34a22', tension: 0.25, pointRadius: 2, spanGaps: true },
        { label: 'Expenses',     data: rows.map(r => r.expenses),    borderColor: '#f59e0b', backgroundColor: '#f59e0b22', tension: 0.25, pointRadius: 2, spanGaps: true },
        { label: 'Bank balance', data: rows.map(r => r.bankBalance), borderColor: '#2563eb', backgroundColor: '#2563eb22', tension: 0.25, pointRadius: 2, spanGaps: true },
      ],
    },
    options: {
      responsive: true,
      plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${formatChf(c.parsed.y, { decimals: 2 })}` } } },
      scales: { y: { ticks: { callback: currencyTick } } },
    },
  });
}

export function barIncomeVsExpenses(income) {
  const rows = income.filter(r => r.netIncome !== null || r.expenses !== null).sort((a, b) => a.month.localeCompare(b.month));
  mount('chart-incexp', {
    type: 'bar',
    data: {
      labels: rows.map(r => r.month),
      datasets: [
        { label: 'Net income', data: rows.map(r => r.netIncome), backgroundColor: PALETTE[1] },
        { label: 'Expenses', data: rows.map(r => r.expenses), backgroundColor: PALETTE[2] },
      ],
    },
    options: {
      responsive: true,
      plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${formatChf(c.parsed.y, { decimals: 2 })}` } } },
      scales: { y: { ticks: { callback: currencyTick } } },
    },
  });
}

// `keyField` selects the grouping dimension: 'category' or 'subCategory'. Rows are
// expected to be already filtered (the Categories tab feeds the table's visible rows),
// so this only groups + sums; each row needs { [keyField], expenses }.
export function pieExpensesByCategory(rows, keyField = 'category') {
  const valid = rows.filter(r => r[keyField] && r[keyField] !== 'Total' && r.expenses);
  const totals = new Map();
  for (const r of valid) totals.set(r[keyField], (totals.get(r[keyField]) || 0) + r.expenses);
  const entries = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  mount('chart-pie', {
    type: 'doughnut',
    data: {
      labels: entries.map(e => e[0]),
      datasets: [{ data: entries.map(e => e[1]), backgroundColor: entries.map((e, i) => keyColor(e[0], i)) }],
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'right' },
        tooltip: { callbacks: { label: c => `${c.label}: ${formatChf(c.parsed, { decimals: 0 })}` } },
      },
    },
  });
}

export function stackedBarCategoriesByMonth(rows, keyField = 'category') {
  const valid = rows.filter(r => r[keyField] && r[keyField] !== 'Total' && r.expenses);
  const months = [...new Set(valid.map(r => r.month))].sort();
  const cats = [...new Set(valid.map(r => r[keyField]))];
  // Sum, not assign: two categories can share a subcategory label in the same month.
  const byKey = new Map();
  for (const r of valid) {
    const k = `${r.month}|${r[keyField]}`;
    byKey.set(k, (byKey.get(k) || 0) + r.expenses);
  }
  // A few small negatives (refunds) would otherwise push the axis a whole "nice" step
  // below zero (e.g. -5'000 for -13.86). Start at 0 unless negatives are material.
  let neg = 0;
  let pos = 0;
  for (const m of months) {
    let n = 0;
    let p = 0;
    for (const cat of cats) { const v = byKey.get(`${m}|${cat}`) || 0; if (v < 0) n += v; else p += v; }
    neg = Math.min(neg, n);
    pos = Math.max(pos, p);
  }
  const yMin = neg < 0 && -neg > 0.02 * pos ? undefined : 0;
  mount('chart-stack', {
    type: 'bar',
    data: {
      labels: months,
      datasets: cats.map((cat, i) => ({
        label: cat,
        data: months.map(m => byKey.get(`${m}|${cat}`) || 0),
        backgroundColor: keyColor(cat, i),
      })),
    },
    options: {
      responsive: true,
      plugins: {
        // Compact legend so many categories don't eat the plot area.
        legend: { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, padding: 8, font: { size: 11 } } },
        tooltip: { callbacks: { label: c => `${c.dataset.label}: ${formatChf(c.parsed.y, { decimals: 0 })}` } },
      },
      scales: {
        // Horizontal month labels, thinned out automatically instead of rotated.
        x: { stacked: true, ticks: { maxRotation: 0, autoSkip: true, autoSkipPadding: 8 } },
        y: { stacked: true, beginAtZero: true, min: yMin, ticks: { callback: currencyTick, maxTicksLimit: 6 } },
      },
    },
  });
}
