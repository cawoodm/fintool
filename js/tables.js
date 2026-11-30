import { formatChf } from './parsers.js';
import { getItem, setItem } from './storage.js';

function compare(a, b, type) {
  const av = a, bv = b;
  if (av === null || av === undefined || av === '') return 1;
  if (bv === null || bv === undefined || bv === '') return -1;
  if (type === 'number') return av - bv;
  if (type === 'date') return String(av).localeCompare(String(bv));
  return String(av).localeCompare(String(bv), undefined, { numeric: true });
}

function rowMatchesGlobal(row, columns, q) {
  if (!q) return true;
  const lower = q.toLowerCase();
  return columns.some(c => {
    const v = row[c.key];
    if (v === null || v === undefined) return false;
    return String(v).toLowerCase().includes(lower);
  });
}

// Column filter values starting with EXACT come from a drop-down (exact match);
// anything else is typed text (case-insensitive "contains").
const EXACT = '\u0001';
const OTHER = '\u0002other';

// Date column filter: ">2026-11-08", ">=2026-11", "<2026", "=2026-11-08",
// "2026-11-08 - 2026-11-12" (also "..", "–", "to"; inclusive). A date may be YYYY, YYYY-MM,
// YYYY-MM-DD or DD.MM.YYYY; a month/year covers all of it ("<=2026-11" includes Nov 30).
// Returns a predicate for ISO date strings, or null when f isn't a date expression
// (then the filter is plain "contains" text).
const DATE_PART = String.raw`(\d{4}(?:-\d{1,2}(?:-\d{1,2})?)?|\d{1,2}\.\d{1,2}\.\d{4})`;
const DATE_RANGE = new RegExp(`^\\s*${DATE_PART}\\s*(?:-|–|—|\\.\\.|to|bis)\\s*${DATE_PART}\\s*$`, 'i');
const DATE_CMP = new RegExp(`^\\s*(>=|<=|>|<|=)\\s*${DATE_PART}\\s*$`);
function isoPrefix(d) {
  const eu = d.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (eu) return `${eu[3]}-${eu[2].padStart(2, '0')}-${eu[1].padStart(2, '0')}`;
  return d.split('-').map((x, i) => (i ? x.padStart(2, '0') : x)).join('-');
}
const END = '\uffff'; // "2026-11" + END sorts after every day of November
export function dateFilter(f) {
  let m = String(f).match(DATE_RANGE);
  if (m) {
    let [a, b] = [isoPrefix(m[1]), isoPrefix(m[2])];
    if (a > b) [a, b] = [b, a];
    return v => v >= a && v <= b + END;
  }
  m = String(f).match(DATE_CMP);
  if (!m) return null;
  const d = isoPrefix(m[2]);
  switch (m[1]) {
    case '>': return v => v > d + END;
    case '>=': return v => v >= d;
    case '<': return v => v < d;
    case '<=': return v => v <= d + END;
    default: return v => v.startsWith(d);
  }
}

function rowMatchesColFilters(row, columns, filters) {
  for (const c of columns) {
    const f = filters[c.key];
    if (!f) continue;
    const v = row[c.key];
    if (c.type === 'number') {
      const m = f.match(/^\s*([<>]=?)?\s*(-?\d+\.?\d*)\s*$/);
      if (!m) continue;
      const op = m[1] || '=';
      const target = Number(m[2]);
      const nv = Number(v);
      if (!Number.isFinite(nv)) return false;
      if (op === '=' && nv !== target) return false;
      if (op === '>' && !(nv > target)) return false;
      if (op === '<' && !(nv < target)) return false;
      if (op === '>=' && !(nv >= target)) return false;
      if (op === '<=' && !(nv <= target)) return false;
    } else if (c.type === 'date' && !f.startsWith(EXACT) && dateFilter(f)) {
      if (v === null || v === undefined || v === '' || !dateFilter(f)(String(v))) return false;
    } else if (f.startsWith(EXACT)) {
      // Picked from a drop-down: exact match ("" = rows where the field is empty).
      if (String(v ?? '') !== f.slice(EXACT.length)) return false;
    } else {
      if (v === null || v === undefined) return false;
      if (!String(v).toLowerCase().includes(f.toLowerCase())) return false;
    }
  }
  return true;
}

function iconSvg(paths) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const d of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}

export function renderTable(container, rows, columns, opts = {}) {
  // With opts.persistKey, column filters and sort survive reloads (localStorage).
  const storeKey = opts.persistKey ? `table_state_${opts.persistKey}` : null;
  let saved = {};
  if (storeKey) { try { saved = JSON.parse(getItem(storeKey) || '{}'); } catch { saved = {}; } }
  const knownKeys = new Set(columns.map(c => c.key));
  let sortKey = (saved.sortKey && knownKeys.has(saved.sortKey)) ? saved.sortKey : (opts.sortKey || null);
  let sortDir = saved.sortKey && knownKeys.has(saved.sortKey) ? (saved.sortDir === 'desc' ? 'desc' : 'asc') : (opts.sortDir || 'asc');
  let globalQ = '';
  let extraFilter = opts.extraFilter || null;
  const colFilters = {};
  for (const [k, v] of Object.entries(saved.colFilters || {})) if (knownKeys.has(k) && v) colFilters[k] = v;
  const persist = () => {
    if (!storeKey) return;
    const cf = Object.fromEntries(Object.entries(colFilters).filter(([, v]) => v));
    try { setItem(storeKey, JSON.stringify({ sortKey, sortDir, colFilters: cf })); } catch { /* storage full/blocked */ }
  };
  // On narrow screens rows render as cards (see styles.css); this column is the card's heading.
  const titleKey = (columns.find(c => c.cardTitle) || columns[0]).key;
  // opts.rowActions: [{ label, icon (SVG path list), className, onClick(row) }] — shown on
  // the selected row (click a row to select it, again to unselect). opts.rowSelectable(row)
  // can limit which rows get them.
  const actions = opts.rowActions || null;
  let selected = null;

  const table = document.createElement('table');
  table.className = 'data';
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  const filterRow = document.createElement('tr');
  filterRow.className = 'filterrow';

  columns.forEach(c => {
    const th = document.createElement('th');
    th.textContent = c.label;
    th.classList.add(`col-${c.key}`);
    if (c.type === 'number') th.classList.add('num');
    th.addEventListener('click', () => {
      if (sortKey === c.key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
      else { sortKey = c.key; sortDir = 'desc'; } // first click on a column: descending
      persist();
      refresh();
    });
    headerRow.appendChild(th);

    const fth = document.createElement('th');
    fth.classList.add(`col-${c.key}`);
    if (c.type === 'number') fth.classList.add('num');
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.name = `filter-${c.key}`;
    inp.setAttribute('aria-label', `Filter ${c.label}`);
    inp.placeholder = c.type === 'number' ? '>100, <50, =0' : c.type === 'date' ? '>2026-11-08, 2026-11-01 - 2026-11-15' : 'filter…';
    inp.addEventListener('input', () => {
      colFilters[c.key] = inp.value;
      persist();
      refresh();
    });
    if (!c.filterSelect) {
      inp.value = colFilters[c.key] || '';
      fth.appendChild(inp);
    } else {
      // Drop-down: "(All)", "(Blanks)", the column's values, "Other…" (switches to the text box).
      const sel = document.createElement('select');
      sel.name = `filter-${c.key}`;
      sel.setAttribute('aria-label', `Filter ${c.label}`);
      const vals = [...new Set(rows.map(r => r[c.key]).filter(v => v !== null && v !== undefined && v !== ''))]
        .map(String).sort((a, b) => a.localeCompare(b));
      sel.append(new Option('(All)', ''));
      sel.append(new Option('(Blanks)', EXACT));
      vals.forEach(v => sel.append(new Option(v, EXACT + v)));
      sel.append(new Option('Other…', OTHER));
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'filter-back';
      back.textContent = '▾';
      back.title = 'Back to the list';
      back.setAttribute('aria-label', `${c.label} filter: back to the list`);
      const wrap = document.createElement('span');
      wrap.className = 'filter-combo';
      wrap.append(sel, inp, back);
      const showText = text => { sel.hidden = true; inp.hidden = false; back.hidden = false; inp.value = text; };
      const showList = value => { sel.hidden = false; inp.hidden = true; back.hidden = true; sel.value = value; };
      const saved = colFilters[c.key] || '';
      if (!saved) showList('');
      else if (saved.startsWith(EXACT) && [...sel.options].some(o => o.value === saved)) showList(saved);
      else if (saved.startsWith(EXACT)) { delete colFilters[c.key]; showList(''); } // value no longer present
      else showText(saved);
      sel.addEventListener('change', () => {
        if (sel.value === OTHER) { showText(''); colFilters[c.key] = ''; inp.focus(); }
        else colFilters[c.key] = sel.value;
        persist();
        refresh();
      });
      back.addEventListener('click', () => { showList(''); colFilters[c.key] = ''; persist(); refresh(); sel.focus(); });
      fth.appendChild(wrap);
    }
    filterRow.appendChild(fth);
  });

  if (actions) {
    for (const row of [headerRow, filterRow]) {
      const th = document.createElement('th');
      th.className = 'col-actions';
      th.setAttribute('aria-label', 'Actions');
      row.appendChild(th);
    }
  }

  thead.appendChild(headerRow);
  thead.appendChild(filterRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  container.innerHTML = '';
  container.appendChild(table);

  function visibleRows() {
    let out = rows.filter(r => rowMatchesGlobal(r, columns, globalQ) && rowMatchesColFilters(r, columns, colFilters));
    if (extraFilter) out = out.filter(extraFilter);
    if (sortKey) {
      const col = columns.find(c => c.key === sortKey);
      const type = col ? col.type : 'string';
      out = out.slice().sort((a, b) => {
        // Empty cells stay at the bottom in both directions.
        const ae = a[sortKey] === null || a[sortKey] === undefined || a[sortKey] === '';
        const be = b[sortKey] === null || b[sortKey] === undefined || b[sortKey] === '';
        if (ae || be) return ae === be ? 0 : ae ? 1 : -1;
        const cmp = compare(a[sortKey], b[sortKey], type);
        return sortDir === 'asc' ? cmp : -cmp;
      });
    }
    return out;
  }

  function renderHead() {
    headerRow.childNodes.forEach((th, i) => {
      const col = columns[i];
      if (!col) return; // actions column
      const baseLabel = col.label;
      const arrow = sortKey === col.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      th.innerHTML = baseLabel + (arrow ? `<span class="sort">${arrow}</span>` : '');
    });
  }

  function renderBody() {
    const out = visibleRows();
    const frag = document.createDocumentFragment();
    const CAP = 2000;
    const display = out.slice(0, CAP);
    for (const r of display) {
      const tr = document.createElement('tr');
      if (opts.rowClass) { const cls = opts.rowClass(r); if (cls) tr.className = cls; }
      if (actions && (!opts.rowSelectable || opts.rowSelectable(r))) {
        if (r === selected) tr.classList.add('selected');
        tr.addEventListener('click', e => {
          if (e.target.closest('button, a, input, select')) return;
          selected = selected === r ? null : r;
          renderBody();
        });
      }
      for (const c of columns) {
        const td = document.createElement('td');
        td.classList.add(`col-${c.key}`);
        td.dataset.label = c.label; // shown as the field label in card layout
        if (c.key === titleKey) td.classList.add('card-title');
        const raw = r[c.key];
        let txt = '';
        if (c.format) txt = c.format(raw, r);
        else if (c.type === 'number') txt = raw === null || raw === undefined ? '' : formatChf(raw, { decimals: c.decimals ?? 2 });
        else txt = raw === null || raw === undefined ? '' : String(raw);
        td.textContent = txt;
        if (c.type === 'number') {
          td.classList.add('num');
          // debit: the column holds money going out (positive) → red; '-' = money in → green.
          if (c.debit) {
            if (typeof raw === 'number' && raw > 0) td.classList.add('neg');
            if (typeof raw === 'number' && raw < 0) td.classList.add('pos');
          } else {
            if (typeof raw === 'number' && raw < 0) td.classList.add('neg');
            if (typeof raw === 'number' && raw > 0 && c.colorPositive) td.classList.add('pos');
          }
        }
        tr.appendChild(td);
      }
      if (actions) {
        const td = document.createElement('td');
        td.className = 'col-actions';
        if (r === selected) {
          for (const a of actions) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `row-action ${a.className || ''}`;
            b.title = a.label;
            b.setAttribute('aria-label', a.label);
            b.append(iconSvg(a.icon));
            b.addEventListener('click', () => a.onClick(r));
            td.append(b);
          }
        }
        tr.appendChild(td);
      }
      frag.appendChild(tr);
    }
    tbody.innerHTML = '';
    tbody.appendChild(frag);
    if (out.length > CAP) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = columns.length + (actions ? 1 : 0);
      td.className = 'more-rows';
      td.textContent = `… ${out.length - CAP} more rows hidden (refine filters to see them)`;
      td.style.textAlign = 'center';
      td.style.color = 'var(--muted)';
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    return out;
  }

  function refresh() {
    renderHead();
    const visible = renderBody();
    if (opts.onUpdate) opts.onUpdate(visible);
  }

  refresh();

  return {
    refresh,
    setGlobal(q) { globalQ = q; refresh(); },
    setExtraFilter(fn) { extraFilter = fn; refresh(); },
    getVisible: visibleRows,
    clearSelection() { selected = null; renderBody(); },
  };
}
