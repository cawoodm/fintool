// Screenshot importer: paste/pick banking-app screenshots, OCR them locally,
// review every transaction (optional category / subcategory, delete), then append them
// to payments.csv on GitHub and load the updated file straight into the app.
//
// Only the approved CSV rows are sent to GitHub — never the image or OCR text.
// Untrusted text is rendered via textContent / input values only.

import { getItem, setItem } from './storage.js';
import { parseScreenshot, isoDate } from './ccparser.js';
import {
  parsePayments, indexPayments, findDuplicates, validateRow, toPaymentRecord, toMinor,
} from './paymentrows.js';
import { parseGithubUrl, checkWritableRepo, getRepoFile, appendPayments, paymentsPath } from './github.js';

const BILLED_CURRENCY = 'CHF';

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v; // `list` is a read-only property; needs the attribute
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
};

const svg = (paths) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '16');
  s.setAttribute('height', '16');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
};
const TRASH = ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'];

const today = () => isoDate(new Date());
const thisMonth = () => today().slice(0, 7);

const state = {
  images: [],       // { blob, url, captureDate, done }
  rows: [],         // { date, text, amount, category, subcategory, notes, warnings, pending }
  existing: [],     // payments.csv rows (for duplicates + category lists)
  existingIndex: new Map(),
  reviewedCount: null, // number of payments rows when duplicates were computed (GitHub only)
  categories: new Map(), // category → Set(subcategories)
  worker: null,
  busy: false,
  run: 0,
};

let modal;
let $;

function ghLoc() {
  const url = getItem('github_url');
  if (!url) return null;
  try { return parseGithubUrl(url); } catch { return null; }
}

function setStatus(msg, kind = '') {
  $.status.className = `cc-status ${kind}`;
  $.status.textContent = msg;
}

// --- existing payments (duplicates + category suggestions) ---------------

function useExisting(rows, reviewedCount) {
  state.existing = rows;
  state.existingIndex = indexPayments(rows);
  state.reviewedCount = reviewedCount;
  const cats = new Map();
  for (const p of rows) {
    const c = (p.Category || '').trim();
    if (!c) continue;
    if (!cats.has(c)) cats.set(c, new Set());
    const s = (p.SubCategory || '').trim();
    if (s) cats.get(c).add(s);
  }
  state.categories = cats;
  const sources = new Set(rows.map(p => (p.Source || '').trim()).filter(Boolean));
  sources.add('CC');
  $.sourceList.replaceChildren(...[...sources].sort().map(s => el('option', { value: s })));
}

function loadLocalExisting() {
  const text = getItem('payments.csv');
  if (!text) return useExisting([], null);
  try { useExisting(parsePayments(text), null); } catch { useExisting([], null); }
}

// Fresh copy from GitHub so duplicate checks match what we will append to.
async function loadGithubExisting() {
  const loc = ghLoc();
  if (!loc) return;
  try {
    await checkWritableRepo(loc, getItem('github_pat'));
    const f = await getRepoFile(loc, paymentsPath(loc), getItem('github_pat'));
    if (!f) throw new Error(`${paymentsPath(loc)} not found`);
    const rows = parsePayments(f.text);
    useExisting(rows, rows.length);
    $.warn.hidden = true;
  } catch (e) {
    $.warn.textContent = `⚠ Couldn't read payments.csv from GitHub: ${e.message} — duplicates and categories use the locally loaded data instead.`;
    $.warn.hidden = false;
  }
}

// --- images ----------------------------------------------------------------

function addImages(files) {
  const imgs = [...files].filter(f => /^image\/(png|jpe?g|webp)$/i.test(f.type));
  for (const blob of imgs) {
    state.images.push({ blob, url: URL.createObjectURL(blob), captureDate: today(), done: false });
  }
  if (imgs.length) renderImages();
}

function renderImages() {
  $.images.replaceChildren(...state.images.map((im, i) => el('div', { class: 'cc-image' },
    el('img', { src: im.url, alt: `Screenshot ${i + 1}` }),
    el('label', { class: 'cc-field' }, 'Taken on',
      el('input', { type: 'date', value: im.captureDate, disabled: im.done,
        oninput: e => { im.captureDate = e.target.value; } })),
    el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: 'Remove',
      onclick: () => { URL.revokeObjectURL(im.url); state.images.splice(i, 1); renderImages(); } }),
  )));
  $.run.disabled = state.busy || !state.images.some(im => !im.done);
}

// --- OCR -------------------------------------------------------------------

function ocrIdle() {
  state.worker = null;
  state.busy = false;
  $.cancel.hidden = true;
  $.progress.hidden = true;
  renderImages();
  updateSummary();
}

async function cancelOcr() {
  const w = state.worker;
  state.run++;
  ocrIdle();
  setStatus('OCR cancelled.', 'err');
  try { await w?.terminate(); } catch { /* ignore */ }
}

async function runOcr() {
  const period = $.period.value;
  if (!/^\d{4}-\d{2}$/.test(period)) { setStatus('Choose a period (month).', 'err'); return; }
  if (state.images.some(im => !im.done && !/^\d{4}-\d{2}-\d{2}$/.test(im.captureDate))) {
    setStatus('Set the "Taken on" date for every screenshot.', 'err');
    return;
  }
  state.busy = true;
  $.run.disabled = true;
  $.save.disabled = true;
  $.cancel.hidden = false;
  $.progress.hidden = false;
  const myRun = ++state.run;
  const found = [];
  let outside = 0;
  try {
    setStatus('Loading OCR engine (first run downloads ~10 MB language data)…');
    const [{ createOcrWorker, recognize }] = await Promise.all([import('./ocr.js'), loadGithubExisting()]);
    const worker = await createOcrWorker(m => {
      if (m.status === 'recognizing text') $.progress.value = m.progress;
    });
    if (myRun !== state.run) { worker.terminate(); return; }
    state.worker = worker;
    const todo = state.images.filter(im => !im.done);
    for (const [n, im] of todo.entries()) {
      if (myRun !== state.run) return;
      setStatus(`Reading screenshot ${n + 1} of ${todo.length}…`);
      $.progress.value = 0;
      const opts = { captureDate: im.captureDate, currency: BILLED_CURRENCY };
      let ocr = await recognize(worker, im.blob);
      let { transactions } = parseScreenshot(ocr, opts);
      if (!transactions.length) {
        setStatus(`Retrying screenshot ${n + 1} with alternate preprocessing…`);
        const alt = await recognize(worker, im.blob, { variant: 1 });
        const altTx = parseScreenshot(alt, opts).transactions;
        if (altTx.length) { ocr = alt; transactions = altTx; }
      }
      $.raw.append(el('details', {},
        el('summary', { textContent: `Raw OCR text — screenshot ${state.images.indexOf(im) + 1}` }),
        el('pre', { textContent: ocr.text })));
      for (const t of transactions) {
        if (!t.date.startsWith(period)) { outside++; continue; }
        found.push(fromParsed(t));
      }
      im.done = true;
    }
  } catch (e) {
    if (myRun === state.run) setStatus(`OCR failed: ${e.message}`, 'err');
    found.length = 0;
  } finally {
    if (myRun === state.run) {
      try { await state.worker?.terminate(); } catch { /* already gone */ }
      ocrIdle();
    }
  }
  if (myRun !== state.run || $.status.classList.contains('err') && !found.length) { renderRows(); return; }
  state.rows.push(...found);
  const skipped = outside ? ` ${outside} outside ${period} skipped.` : '';
  setStatus(found.length
    ? `Found ${found.length} transaction${found.length === 1 ? '' : 's'}.${skipped} Set categories, delete what you don't want, then save.`
    : `No transactions in ${period} recognised.${skipped} Add rows manually or try a clearer screenshot.`,
  found.length ? '' : 'err');
  renderRows();
}

// Parsed screenshot transaction → review row.
function fromParsed(t) {
  const notes = [];
  if (t.details && !/^online transaction$/i.test(t.details)) notes.push(t.details);
  if (t.original_amount) notes.push(`${t.original_currency} ${t.original_amount}`);
  return {
    date: t.date,
    text: t.merchant,
    amount: t.amount,
    category: '',
    subcategory: '',
    notes: notes.join(' · '),
    pending: t.status === 'pending',
    warnings: t.warnings || [],
  };
}

// --- review ------------------------------------------------------------------

function flagsFor() {
  const period = $.period.value;
  const dups = findDuplicates(state.rows, state.existingIndex);
  return state.rows.map((r, i) => {
    const f = [];
    const errs = validateRow(r, { period });
    if (errs.length) f.push({ kind: 'err', text: errs.join(' · ') });
    for (const p of dups[i].existing.slice(0, 2)) {
      f.push({ kind: 'dup', text: `Duplicate? ${p.Source} ${p.Date} ${p.Text}`.slice(0, 80) });
    }
    if (dups[i].existing.length > 2) f.push({ kind: 'dup', text: `+${dups[i].existing.length - 2} more` });
    if (dups[i].batch.length) f.push({ kind: 'dup', text: `Same date & amount as #${dups[i].batch[0] + 1}` });
    if (r.pending) f.push({ kind: 'warn', text: 'Pending' });
    for (const w of r.warnings) f.push({ kind: 'warn', text: w });
    return f;
  });
}

// Sorted categories from payments.csv (plus `extra` if it isn't one of them).
function categoryNames(extra) {
  const cats = [...state.categories.keys()].sort((a, b) => a.localeCompare(b));
  if (extra && !state.categories.has(extra)) cats.unshift(extra);
  return cats;
}

// Subcategories already used with `category` in payments.csv (plus `extra`).
function subcategoryNames(category, extra) {
  const subs = [...(state.categories.get(category) || [])].sort((a, b) => a.localeCompare(b));
  if (extra && !subs.includes(extra)) subs.unshift(extra);
  return subs;
}

function fillOptions(select, names, selected) {
  select.replaceChildren(
    el('option', { value: '', textContent: '— none —', selected: !selected }),
    ...names.map(n => el('option', { value: n, textContent: n, selected: n === selected })));
}

// Set every transaction's category; keep a subcategory only if it belongs to it.
function setAllCategories(category) {
  for (const r of state.rows) {
    r.category = category;
    if (!subcategoryNames(category).includes(r.subcategory)) r.subcategory = '';
  }
  renderRows();
}

function renderFlags(container, f) {
  container.replaceChildren(...f.map(x => el('span', { class: `cc-flag ${x.kind}`, textContent: x.text, title: x.text })));
}

function renderRows() {
  const flags = flagsFor();
  const flagEls = [];
  $.rows.replaceChildren(...state.rows.map((r, idx) => {
    const flagBox = el('span', { class: 'cc-flags' });
    renderFlags(flagBox, flags[idx]);
    flagEls.push(flagBox);
    const refreshFlags = () => {
      const all = flagsFor();
      flagEls.forEach((b, i) => renderFlags(b, all[i]));
      updateSummary();
    };
    const input = (k, label, props = {}) => el('label', { class: `cc-field cc-${k}` }, label,
      el('input', { value: r[k] ?? '', autocomplete: 'off', ...props,
        oninput: e => { r[k] = e.target.value; refreshFlags(); } }));
    // Category and SubCategory are optional and picked from what payments.csv already uses;
    // the SubCategory list follows the chosen Category.
    const subSel = el('select', { disabled: !r.category, onchange: e => { r.subcategory = e.target.value; refreshFlags(); } });
    fillOptions(subSel, subcategoryNames(r.category, r.subcategory), r.subcategory);
    const sub = el('label', { class: 'cc-field cc-subcategory' }, 'SubCategory', subSel);
    const catSel = el('select', {
      onchange: e => {
        r.category = e.target.value;
        if (!subcategoryNames(r.category).includes(r.subcategory)) r.subcategory = '';
        fillOptions(subSel, subcategoryNames(r.category, r.subcategory), r.subcategory);
        subSel.disabled = !r.category;
        refreshFlags();
      },
    });
    fillOptions(catSel, categoryNames(r.category), r.category);
    const cat = el('label', { class: 'cc-field cc-category' }, 'Category', catSel);
    return el('div', { class: 'cc-row' },
      el('div', { class: 'cc-row-head' },
        el('span', { class: 'cc-num', textContent: `#${idx + 1}` }),
        flagBox,
        el('button', { type: 'button', class: 'cc-del', title: 'Delete transaction', 'aria-label': `Delete transaction ${idx + 1}`,
          onclick: () => { state.rows.splice(idx, 1); renderRows(); } }, svg(TRASH))),
      el('div', { class: 'cc-grid' },
        input('date', 'Date', { type: 'date' }),
        input('text', 'Text'),
        input('amount', 'Amount', { inputMode: 'decimal' }),
        cat,
        sub,
        input('notes', 'Notes', { placeholder: 'optional' })),
    );
  }));
  const keep = $.setAllSelect.value;
  fillOptions($.setAllSelect, categoryNames(), keep);
  $.review.hidden = !state.rows.length;
  updateSummary();
}

function addManualRow() {
  const period = $.period.value || thisMonth();
  const date = today().startsWith(period) ? today() : `${period}-01`;
  state.rows.push({ date, text: '', amount: '', category: '', subcategory: '', notes: '', pending: false, warnings: [] });
  renderRows();
  $.rows.lastElementChild?.querySelector('.cc-text input')?.focus();
}

function updateSummary() {
  const total = state.rows.reduce((s, r) => s + (Number.isNaN(toMinor(r.amount)) ? 0 : toMinor(r.amount)), 0);
  const invalid = state.rows.filter(r => validateRow(r, { period: $.period.value }).length).length;
  const loc = ghLoc();
  const target = loc ? ` → ${loc.owner}/${loc.repo}/${paymentsPath(loc)}` : ' (no GitHub folder configured — set one in Import)';
  $.summary.textContent = `${state.rows.length} transaction${state.rows.length === 1 ? '' : 's'} · ${BILLED_CURRENCY} ${(total / 100).toFixed(2)}`
    + (invalid ? ` · ${invalid} need${invalid === 1 ? 's' : ''} fixing` : '') + target;
  $.save.disabled = state.busy || !state.rows.length || !!invalid || !loc || !$.source.value.trim();
}

async function save() {
  const loc = ghLoc();
  const pat = getItem('github_pat');
  const source = $.source.value.trim();
  const period = $.period.value;
  if (!loc) { setStatus('Configure a GitHub folder in Import first.', 'err'); return; }
  if (!source) { setStatus('Source is required.', 'err'); return; }
  const bad = state.rows.findIndex(r => validateRow(r, { period }).length);
  if (bad >= 0) { setStatus(`Transaction #${bad + 1} needs fixing before saving.`, 'err'); return; }
  const dupCount = findDuplicates(state.rows, state.existingIndex).filter(d => d.existing.length || d.batch.length).length;
  const msg = `Append ${state.rows.length} transaction${state.rows.length === 1 ? '' : 's'} (source ${source}) to ${loc.owner}/${loc.repo}/${paymentsPath(loc)} on ${loc.branch}?`
    + (dupCount ? `\n\n${dupCount} flagged as possible duplicate${dupCount === 1 ? '' : 's'} will be saved too.` : '');
  if (!confirm(msg)) return;

  state.busy = true;
  updateSummary();
  setStatus('Saving to GitHub…');
  try {
    await checkWritableRepo(loc, pat);
    const records = state.rows.map(r => toPaymentRecord(r, source));
    const res = await appendPayments(loc, pat, records, {
      rows: state.rows,
      reviewedCount: state.reviewedCount,
      message: `Import ${records.length} ${source} transaction${records.length === 1 ? '' : 's'} for ${period}`,
    });
    // Load the new file straight into the app (same slot Import → GitHub fills).
    setItem('payments.csv', res.text);
    setItem('screenshot_source', source);
    state.rows = [];
    $.status.className = 'cc-status ok';
    $.status.replaceChildren(...[`✓ Added ${res.added} transaction${res.added === 1 ? '' : 's'} to payments.csv. `,
      res.commitUrl ? el('a', { href: res.commitUrl, target: '_blank', rel: 'noopener', textContent: 'View commit' }) : null,
      res.size > 800_000 ? ' ⚠ payments.csv is approaching the 1 MB Contents API limit.' : null,
      ' Reloading…'].filter(Boolean));
    setTimeout(() => location.reload(), 1200);
  } catch (e) {
    setStatus(`${e.message} Your transactions are kept — fix and retry.`, 'err');
    if (e.kind === 'review') { await loadGithubExisting(); renderRows(); }
  } finally {
    state.busy = false;
    updateSummary();
  }
}

// --- modal -------------------------------------------------------------------

function build() {
  modal = el('div', { id: 'cc-modal', class: 'import-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cc-title' });
  const fileInput = el('input', { type: 'file', accept: 'image/png,image/jpeg', multiple: true, class: 'cc-file',
    onchange: e => { addImages(e.target.files); e.target.value = ''; } });
  $ = {
    source: el('input', { type: 'text', value: getItem('screenshot_source') || 'CC', list: 'cc-sources', autocomplete: 'off', required: true, oninput: () => updateSummary() }),
    period: el('input', { type: 'month', value: thisMonth(), required: true, oninput: () => renderRows() }),
    sourceList: el('datalist', { id: 'cc-sources' }),
    images: el('div', { class: 'cc-images' }),
    run: el('button', { type: 'button', class: 'btn-primary', textContent: 'Read screenshots', disabled: true, onclick: runOcr }),
    cancel: el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancel', hidden: true, onclick: cancelOcr }),
    progress: el('progress', { max: 1, value: 0, hidden: true, class: 'cc-progress' }),
    status: el('div', { class: 'cc-status', role: 'status', 'aria-live': 'polite' }),
    warn: el('div', { class: 'cc-status err', role: 'alert', hidden: true }),
    raw: el('div', { class: 'cc-raw' }),
    rows: el('div', { class: 'cc-rows' }),
    review: el('section', { class: 'cc-review', hidden: true }),
    summary: el('div', { class: 'cc-summary' }),
    save: el('button', { type: 'button', class: 'btn-primary', textContent: 'Save to GitHub', disabled: true, onclick: save }),
    setAllSelect: el('select', { 'aria-label': 'Set category for all transactions' }),
  };
  $.setAll = el('div', { class: 'cc-setall' },
    el('label', { class: 'cc-field' }, 'Set all categories to', $.setAllSelect),
    el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: 'Apply',
      onclick: () => {
        const v = $.setAllSelect.value;
        const label = v || '— none —';
        if (state.rows.length && confirm(`Set the category of all ${state.rows.length} transactions to "${label}"?`)) setAllCategories(v);
      } }));
  const drop = el('div', { class: 'cc-drop', tabIndex: 0, role: 'button',
    'aria-label': 'Paste or choose screenshots',
    onclick: () => fileInput.click(),
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    ondragover: e => { e.preventDefault(); e.stopPropagation(); },
    ondrop: e => { e.preventDefault(); e.stopPropagation(); addImages(e.dataTransfer.files); } },
  el('div', { class: 'zone-title', textContent: 'Paste a screenshot (Ctrl/⌘+V)' }),
  el('div', { class: 'zone-hint', textContent: 'or tap to choose / drop PNG or JPEG images' }),
  fileInput);

  $.review.append(
    el('div', { class: 'cc-review-head' },
      el('h3', { textContent: 'Transactions' }),
      $.setAll),
    $.rows,
    el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: '+ Add transaction', onclick: addManualRow }),
    el('div', { class: 'cc-savebar' }, $.summary, $.save),
  );

  const close = () => modal.setAttribute('hidden', '');
  modal.append(
    $.sourceList,
    el('div', { class: 'import-backdrop', onclick: close }),
    el('div', { class: 'import-dialog cc-dialog' },
      el('div', { class: 'import-header' },
        el('h2', { id: 'cc-title', textContent: 'Import transactions from screenshots' }),
        el('button', { class: 'import-close', title: 'Close', 'aria-label': 'Close', textContent: '✕', onclick: close })),
      el('p', { class: 'import-hint', textContent: 'OCR runs in your browser. Only the transactions you save are sent to GitHub (appended to payments.csv) — never the image.' }),
      el('div', { class: 'cc-controls' },
        el('label', { class: 'cc-field' }, 'Source', $.source),
        el('label', { class: 'cc-field' }, 'Period', $.period)),
      drop,
      $.images,
      el('div', { class: 'cc-controls' }, $.run, $.cancel, $.progress),
      $.status,
      $.warn,
      $.raw,
      $.review,
    ),
  );
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  document.body.append(modal);
  loadLocalExisting();
}

function open() {
  if (!modal) build();
  modal.removeAttribute('hidden');
  if (!ghLoc()) setStatus('No GitHub folder configured (Import → GitHub) — needed to save.', 'err');
  updateSummary();
  modal.querySelector('.cc-drop').focus();
}

export function initScreenshotImporter() {
  document.getElementById('btn-screenshot')?.addEventListener('click', open);
  // Paste an image anywhere (outside text inputs) to open the importer with it.
  window.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (!files.length) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName)) && !modal?.contains(t)) return;
    e.preventDefault();
    open();
    addImages(files);
  });
}
