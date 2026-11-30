// Screenshot importer: paste/pick banking-app screenshots, OCR them locally,
// review every transaction (optional category / subcategory, delete), then append them
// to payments.csv on GitHub and load the updated file straight into the app.
//
// Only the approved CSV rows are sent to GitHub — never the image or OCR text.
// Untrusted text is rendered via textContent / input values only.

import { getItem, setItem } from './storage.js';
import { parseScreenshot, isoDate, transactionText, amountRegions, sparkAmountWords } from './ccparser.js';
import {
  parsePayments, indexPayments, findDuplicates, validateRow, toPaymentRecord, toMinor, isoToEu, euToIso, validIsoDate,
} from './paymentrows.js';
import { parseGithubUrl, checkWritableRepo, getRepoFile, appendPayments, paymentsPath, updateRepoCsv, fetchMappings } from './github.js';
import { recomputeCategories, netIncomeByMonth } from './categorysync.js';
import { isCembraCsv, parseCembraCsv } from './cembracsv.js';
import { parseMappings, matchCategory, addMappingRule, wildcardToRegExp } from './mappings.js';
import { addToOutbox, replayOutbox, recomputeLocalCategories, pushOutbox, pendingCount } from './outbox.js';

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
const WAND = ['m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72', 'm14 7 3 3', 'M5 6v4', 'M19 14v4', 'M10 2v2', 'M7 8H3', 'M21 16h-4', 'M11 3H9'];
const SEARCH = ['M21 21l-4.34-4.34', 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z'];
const UNDO = ['M3 7v6h6', 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13'];
const TRASH = ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'];

const today = () => isoDate(new Date());
const thisMonth = () => today().slice(0, 7);

const state = {
  images: [],       // { blob, url, captureDate, done, failed, ocr, outside }
  rows: [],         // { date, text, amount, category, subcategory, notes, warnings, pending, img }
  existing: [],     // payments.csv rows (for duplicates + category lists)
  existingIndex: new Map(),
  reviewedCount: null, // number of payments rows when duplicates were computed (GitHub only)
  categories: new Map(), // canonical category → Set(subcategories)
  canonical: new Map(),  // categoryKey → canonical spelling (Extras → Extra)
  subCanonical: new Map(), // category → Map(categoryKey(sub) → spelling) (Gift → Gifts)
  worker: null,
  busy: false,
  run: 0,
  period: null, // last applied Period (to revert a cancelled change)
  setAllValue: '', // value being applied by "Set all empty categories to"
  showSetup: false, // setup section reopened while screenshots exist
  mode: 'import',   // 'import' (screenshots/statements) | 'recat' (recategorize existing payments)
  dupOnly: false,   // "Duplicates only" pill: show just rows flagged as possible duplicates
  search: '',       // search box above the list: rows containing it in any field
  setVisibleValue: '', // value being applied by "Set all shown categories to"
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
  // Category names that differ only in case / a plural "s" (Extra vs Extras) are one
  // category: the variant used most often is the canonical name, the others map to it.
  const counts = new Map();
  for (const p of rows) {
    const c = (p.Category || '').trim();
    if (c) counts.set(c, (counts.get(c) || 0) + 1);
  }
  const canonical = new Map();
  for (const [c, n] of counts) {
    const k = categoryKey(c);
    const cur = canonical.get(k);
    if (!cur || n > counts.get(cur)) canonical.set(k, c);
  }
  state.canonical = canonical;
  // Same for subcategories, per category: Gift / Gifts under Extra → the spelling used most.
  const subCounts = new Map(); // category → Map(spelling → count)
  for (const p of rows) {
    const c = (p.Category || '').trim();
    if (!c) continue;
    const name = canonical.get(categoryKey(c));
    if (!subCounts.has(name)) subCounts.set(name, new Map());
    const sub = (p.SubCategory || '').trim();
    if (sub) subCounts.get(name).set(sub, (subCounts.get(name).get(sub) || 0) + 1);
  }
  const cats = new Map();
  const subCanonical = new Map(); // category → Map(categoryKey(sub) → spelling)
  for (const [name, counts] of subCounts) {
    const best = new Map();
    for (const [sub, n] of counts) {
      const k = categoryKey(sub);
      const cur = best.get(k);
      if (!cur || n > counts.get(cur)) best.set(k, sub);
    }
    subCanonical.set(name, best);
    cats.set(name, new Set(best.values()));
  }
  state.categories = cats;
  state.subCanonical = subCanonical;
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
    // Fresh auto-categorisation rules (optional file).
    try { const m = await fetchMappings(loc, getItem('github_pat')); if (m != null) setItem('mappings.csv', m); } catch { /* keep the stored ones */ }
    $.warn.hidden = true;
  } catch (e) {
    $.warn.textContent = `⚠ Couldn't read payments.csv from GitHub: ${e.message} — duplicates and categories use the locally loaded data instead.`;
    $.warn.hidden = false;
  }
}

// --- images ----------------------------------------------------------------
//
// Screenshots are read as soon as they are added (no extra button). Each image keeps
// its OCR result, so changing its "Taken on" date or the Period just re-parses it.

const isCsvFile = f => /\.csv$/i.test(f.name || '') || /^(text\/csv|application\/vnd\.ms-excel)$/i.test(f.type);

// Screenshots (OCR'd in the background) and statement CSVs (parsed immediately).
async function addImages(files) {
  const list = [...files];
  const imgs = list.filter(f => /^image\/(png|jpe?g|webp)$/i.test(f.type));
  const csvs = list.filter(isCsvFile);
  for (const blob of imgs) {
    state.images.push({ blob, url: URL.createObjectURL(blob), captureDate: today(), done: false, ocr: null });
  }
  for (const file of csvs) {
    const text = await file.text();
    if (!isCembraCsv(text)) {
      setStatus(`${file.name}: not a recognised statement format (expected a Cembra/Certo! CSV with "Booking date", "Merchant", "Description", "Type", "Amount (CHF)").`, 'err');
      continue;
    }
    const im = { kind: 'csv', name: file.name, csv: text, done: true };
    state.images.push(im);
    await loadGithubExisting();
    state.rows.push(...parseImage(im));
  }
  if (!imgs.length && !state.images.some(im => im.kind === 'csv')) return;
  state.showSetup = false; // go straight to the transactions
  renderImages();
  if (csvs.length) { reportCounts(); renderRows(); }
  processQueue();
}

const imageRows = im => state.rows.filter(r => r.img === im);
const isEdited = r => r.category || r.subcategory;

function removeImage(im) {
  if (imageRows(im).some(isEdited) && !confirm('Remove this screenshot and its transactions (including the categories you set)?')) return;
  if (im.url) URL.revokeObjectURL(im.url);
  state.images.splice(state.images.indexOf(im), 1);
  state.rows = state.rows.filter(r => r.img !== im);
  renderImages();
  renderRows();
  if (state.busy && !im.done) setStatus('Screenshot removed.');
}

function changeCaptureDate(im, value) {
  im.captureDate = value;
  if (!im.done || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  replaceImageRows(im);
  renderRows();
}

// Show the full setup until screenshots are added; then only the compact bar
// (the setup can be reopened with "Screenshots & settings").
function renderLayout() {
  if (!$.setup) return;
  if (state.mode === 'recat') { $.setup.hidden = true; $.compact.hidden = true; return; }
  const n = state.images.length;
  const collapsed = n > 0 && !state.showSetup;
  $.setup.hidden = collapsed;
  $.compact.hidden = n === 0;
  const period = $.period.value ? new Date(`${$.period.value}-01T00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'no period';
  $.compactText.textContent = `${n} file${n === 1 ? '' : 's'} · ${period} · Source ${$.source.value.trim() || '—'}`;
  $.setupToggle.textContent = collapsed ? 'Files & settings ▾' : 'Hide ▴';
}

function imageLabel(im) {
  if (!im.done) return im.failed ? 'Not read' : 'Waiting…';
  const n = imageRows(im).length;
  const prefix = im.layout === 'sgkb' ? 'SGKB · ' : im.layout === 'spark' ? 'Sparkasse · ' : im.layout === 'cembra' ? 'CC statement · ' : '';
  const skipped = im.skipped?.repayments ? ` · ${im.skipped.repayments} card repayment${im.skipped.repayments === 1 ? '' : 's'} skipped` : '';
  return `${prefix}${n} transaction${n === 1 ? '' : 's'}${skipped}`;
}

function renderImages() {
  $.images.replaceChildren(...state.images.map((im, i) => el('div', { class: `cc-image${im.kind === 'csv' ? ' cc-csv' : ''}` },
    im.kind === 'csv'
      ? el('div', { class: 'cc-csv-card', title: im.name }, el('span', { class: 'cc-csv-icon', textContent: 'CSV' }), el('span', { class: 'cc-csv-name', textContent: im.name }))
      : el('img', { src: im.url, alt: `Screenshot ${i + 1}` }),
    im.kind === 'csv' ? null : el('label', { class: 'cc-field' }, 'Taken on',
      el('input', { type: 'date', value: im.captureDate,
        onchange: e => changeCaptureDate(im, e.target.value) })),
    el('div', { class: 'cc-image-state', textContent: imageLabel(im) }),
    el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: 'Remove', onclick: () => removeImage(im) }),
  )));
  renderLayout();
}

// Parse an image's stored OCR result into review rows for the current Period.
function parseImage(im) {
  const period = $.period.value;
  const opts = { captureDate: im.captureDate, currency: BILLED_CURRENCY };
  const { transactions, source, layout, skipped } = im.kind === 'csv' ? parseCembraCsv(im.csv) : parseScreenshot(im.ocr, opts);
  im.layout = layout;
  im.skipped = skipped;
  const inPeriod = transactions.filter(t => t.date.startsWith(period));
  im.outside = transactions.length - inPeriod.length;
  // A recognised bank layout fixes the Source (e.g. SGKB); otherwise the Source field applies.
  const mappings = loadMappings();
  return inPeriod.map(t => applyMapping({ ...fromParsed(t), img: im, source: source || '' }, mappings));
}

// Auto-categorisation rules from mappings.csv (stored by Import/Refresh/auto-sync and
// refreshed when an import starts). A broken file just means no auto-categories.
function loadMappings() {
  try { return parseMappings(getItem('mappings.csv') || ''); }
  catch (e) { setStatus(`mappings.csv ignored: ${e.message}`, 'err'); return []; }
}

// Fill Category/SubCategory from the first matching rule (only if not set yet).
function applyMapping(row, mappings) {
  if (row.category) return row;
  const m = matchCategory(row.text, mappings);
  if (!m) return row;
  return { ...row, category: canonicalCategory(m.category), subcategory: canonicalSub(m.category, m.subcategory), mapped: m.match };
}

// Replace an image's rows in place (keeps their position among the other rows).
function replaceImageRows(im) {
  const fresh = parseImage(im);
  const at = state.rows.findIndex(r => r.img === im);
  state.rows = state.rows.filter(r => r.img !== im);
  state.rows.splice(at < 0 ? state.rows.length : at, 0, ...fresh);
}

// Period changed: re-parse every screenshot (manually added rows are kept).
function changePeriod() {
  const read = state.images.filter(im => im.done);
  if (read.length) {
    if (state.rows.some(r => r.img && isEdited(r)) &&
        !confirm('Changing the period re-reads the screenshots and resets the categories you set on their transactions. Continue?')) {
      $.period.value = state.period;
      return;
    }
    for (const im of read) replaceImageRows(im);
    renderImages();
    reportCounts();
  }
  state.period = $.period.value;
  renderRows();
  renderLayout();
}

function reportCounts() {
  const n = state.rows.filter(r => r.img).length;
  const outside = state.images.reduce((s, im) => s + (im.done ? im.outside || 0 : 0), 0);
  const skipped = outside ? ` ${outside} outside ${$.period.value} skipped.` : '';
  setStatus(n
    ? `${n} transaction${n === 1 ? '' : 's'} from ${state.images.filter(im => im.done).length} file(s).${skipped} Set categories, delete what you don't want, then save.`
    : `No transactions in ${$.period.value} recognised.${skipped} Add rows manually or try a clearer screenshot / another file.`,
  n ? '' : 'err');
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
  for (const im of state.images) if (!im.done) im.failed = true;
  ocrIdle();
  setStatus('OCR cancelled. Add a screenshot again to retry.', 'err');
  try { await w?.terminate(); } catch { /* ignore */ }
}

// Read every screenshot that hasn't been read yet, one at a time, with one worker.
// Images added while this runs are picked up by the same loop.
async function processQueue() {
  if (state.busy) return;
  for (const im of state.images) im.failed = false;
  if (!state.images.some(im => !im.done)) return;
  if (!/^\d{4}-\d{2}$/.test($.period.value)) { setStatus('Choose a period (month) first.', 'err'); return; }
  state.busy = true;
  $.save.disabled = true;
  $.cancel.hidden = false;
  $.progress.hidden = false;
  const myRun = ++state.run;
  try {
    setStatus('Loading OCR engine (first run downloads ~10 MB language data)…');
    const [{ createOcrWorker, recognize, recognizeRegions }] = await Promise.all([import('./ocr.js'), loadGithubExisting()]);
    const worker = await createOcrWorker(m => {
      if (m.status === 'recognizing text') $.progress.value = m.progress;
    });
    if (myRun !== state.run) { worker.terminate(); return; }
    state.worker = worker;
    let im;
    while ((im = state.images.find(x => !x.done && !x.failed))) {
      const num = state.images.indexOf(im) + 1;
      setStatus(`Reading screenshot ${num} of ${state.images.length}…`);
      $.progress.value = 0;
      let ocr = await recognize(worker, im.blob);
      let variant = 0;
      if (myRun !== state.run) return;
      if (!parseScreenshot(ocr, { captureDate: im.captureDate, currency: BILLED_CURRENCY }).transactions.length) {
        setStatus(`Retrying screenshot ${num} with alternate preprocessing…`);
        const alt = await recognize(worker, im.blob, { variant: 1 });
        if (myRun !== state.run) return;
        if (parseScreenshot(alt, { captureDate: im.captureDate, currency: BILLED_CURRENCY }).transactions.length) { ocr = alt; variant = 1; }
      }
      // Amounts the full-page pass skipped (Sparkasse cards): re-read just those areas.
      const regions = amountRegions(parseScreenshot(ocr, { captureDate: im.captureDate, currency: BILLED_CURRENCY }));
      if (regions.length) {
        setStatus(`Re-reading ${regions.length} missing amount${regions.length === 1 ? '' : 's'} in screenshot ${num}…`);
        const extra = sparkAmountWords(await recognizeRegions(worker, im.blob, regions, { variant }));
        if (myRun !== state.run) return;
        if (extra.length) ocr = { ...ocr, words: [...ocr.words, ...extra] };
      }
      if (!state.images.includes(im)) continue; // removed while it was being read
      im.ocr = ocr;
      im.done = true;
      $.raw.append(el('details', {},
        el('summary', { textContent: `Raw OCR text — screenshot ${num}` }),
        el('pre', { textContent: ocr.text })));
      state.rows.push(...parseImage(im));
      renderImages();
      renderRows();
    }
    reportCounts();
  } catch (e) {
    if (myRun === state.run) {
      for (const im of state.images) if (!im.done) im.failed = true;
      setStatus(`OCR failed: ${e.message}`, 'err');
    }
  } finally {
    if (myRun === state.run) {
      try { await state.worker?.terminate(); } catch { /* already gone */ }
      ocrIdle();
      renderRows();
    }
  }
}

// Parsed screenshot transaction → review row. All recognised text (merchant, location /
// descriptor, foreign amount) goes into Text, joined with spaces like the bank's own
// export; Notes stays empty for the user.
function fromParsed(t) {
  return {
    date: t.date,
    text: transactionText(t),
    amount: t.amount,
    category: '',
    subcategory: '',
    notes: '',
    pending: t.status === 'pending',
    warnings: t.warnings || [],
  };
}

// --- review ------------------------------------------------------------------

// "8.9" / "1'234.5" / "CHF 12" → "CHF 8.90" (billed currency, 2 decimals).
function fmtAmount(a) {
  const n = Number(String(a ?? '').replace(/CHF|['’,\s]/g, ''));
  return Number.isFinite(n) ? `${BILLED_CURRENCY} ${n.toFixed(2)}` : String(a ?? '');
}

// Recategorize mode: has this row's category/subcategory been changed?
// Edit mode (existing payments): what differs from the payment as loaded.
const normT = s => String(s ?? '').trim().replace(/\s+/g, ' ');
function changedFields(r) {
  if (!r.payment) return [];
  const p = r.payment;
  const out = [];
  const src = String(r.source ?? '').trim();
  if (src && src !== String(p.source ?? '').trim()) out.push(['Source', p.source || '—', src]);
  if (r.date !== p.date) out.push(['Date', isoToEu(p.date), validIsoDate(r.date) ? isoToEu(r.date) : r.date]);
  if (normT(r.text) !== normT(p.text)) out.push(['Text', p.text, normT(r.text)]);
  if (toMinor(r.amount) !== Math.round(Number(p.amount) * 100)) out.push(['Amount', Number(p.amount).toFixed(2), r.amount]);
  if (canonicalCategory(r.category) !== r.origCategory || canonicalSub(r.category, r.subcategory) !== r.origSub) {
    out.push(['Category', [r.origCategory || '—', r.origSub].filter(Boolean).join(' / '), [canonicalCategory(r.category) || '—', r.subcategory].filter(Boolean).join(' / ')]);
  }
  if (normT(r.notes) !== normT(p.notes)) out.push(['Notes', p.notes || '—', normT(r.notes) || '—']);
  return out;
}
const isChanged = r => !!r.payment && (!!r.deleted || changedFields(r).length > 0);
// Only Category/SubCategory changed → rewrite just those two fields (minimal diff).
const isCategoryOnly = r => !r.deleted && changedFields(r).every(([k]) => k === 'Category');

// One "Possible duplicate" chip text for an existing payments.csv row.
const dupText = p => {
  const ctx = [p.Source, p.Text].filter(Boolean).join(' ');
  return `Possible duplicate: ${p.Date} · ${fmtAmount(p.Amount)}${ctx ? ` · ${ctx.length > 40 ? ctx.slice(0, 39) + '…' : ctx}` : ''}`;
};

function flagsFor() {
  if (state.mode === 'recat') {
    // Other payments in payments.csv with the same amount within ±2 days (the payment
    // itself is in the index too, so one exact match of itself is removed).
    const dups = findDuplicates(state.rows, state.existingIndex);
    return state.rows.map((r, i) => {
      const f = [];
      const others = [...dups[i].existing];
      const self = others.findIndex(p => euToIso(p.Date) === r.date && String(p.Text || '').trim().replace(/\s+/g, ' ') === String(r.text || '').trim().replace(/\s+/g, ' '));
      if (self >= 0) others.splice(self, 1);
      for (const p of others.slice(0, 2)) f.push({ kind: 'dup', text: dupText(p) });
      if (others.length > 2) f.push({ kind: 'dup', text: `+${others.length - 2} more` });
      if (r.deleted) f.unshift({ kind: 'err', text: 'Will be deleted' });
      else {
        const errs = validateRow(r);
        if (errs.length) f.unshift({ kind: 'err', text: errs.join(' · ') });
        for (const [k, from, to] of changedFields(r)) f.push({ kind: 'warn', text: `${k}: ${from} → ${to}` });
      }
      if (r.mapped && r.category) f.push({ kind: 'info', text: `Category from mapping "${r.mapped}"` });
      return f;
    });
  }
  const period = $.period.value;
  const dups = findDuplicates(state.rows, state.existingIndex);
  return state.rows.map((r, i) => {
    const f = [];
    const errs = validateRow(r, { period });
    if (errs.length) f.push({ kind: 'err', text: errs.join(' · ') });
    // Date and amount first so they are never cut off; the rest is context.
    for (const p of dups[i].existing.slice(0, 2)) f.push({ kind: 'dup', text: dupText(p) });
    if (dups[i].existing.length > 2) f.push({ kind: 'dup', text: `+${dups[i].existing.length - 2} more` });
    if (dups[i].batch.length) {
      const o = state.rows[dups[i].batch[0]];
      f.push({ kind: 'dup', text: `Possible duplicate of #${dups[i].batch[0] + 1}: ${isoToEu(o.date)} · ${fmtAmount(o.amount)}` });
    }
    if (r.mapped && r.category) f.push({ kind: 'info', text: `Category from mapping "${r.mapped}"` });
    if (toMinor(r.amount) < 0) f.push({ kind: 'info', text: 'Money in' });
    if (r.pending) f.push({ kind: 'warn', text: 'Pending' });
    for (const w of r.warnings) f.push({ kind: 'warn', text: w });
    return f;
  });
}

// Sorted categories from payments.csv (plus `extra` if it isn't one of them).
// "Extras" / "extra " / "EXTRA" → "extra" (case, spaces, one trailing plural s).
function categoryKey(name) {
  const k = String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return k.length > 3 ? k.replace(/s$/, '') : k;
}

// The existing spelling of a category (e.g. "Extras" → "Extra"), or the trimmed input
// when it's genuinely new.
function canonicalCategory(name) {
  const t = String(name ?? '').trim();
  if (!t) return '';
  return state.canonical?.get(categoryKey(t)) || t;
}

// The existing spelling of a subcategory within its category (e.g. Extra: "gift" → "Gifts").
function canonicalSub(category, name) {
  const t = String(name ?? '').trim();
  if (!t) return '';
  return state.subCanonical?.get(canonicalCategory(category))?.get(categoryKey(t)) || t;
}

// A category / subcategory typed via "Other…" becomes available in every drop-down at once.
// Returns true when something new was added (the caller then redraws the rows).
function registerValues(category, sub) {
  const c = canonicalCategory(category);
  if (!c) return false;
  let added = false;
  if (!state.categories.has(c)) {
    state.categories.set(c, new Set());
    state.canonical.set(categoryKey(c), c);
    state.subCanonical.set(c, new Map());
    added = true;
  }
  const s = canonicalSub(c, sub);
  if (s && !state.categories.get(c).has(s)) {
    state.categories.get(c).add(s);
    if (!state.subCanonical.has(c)) state.subCanonical.set(c, new Map());
    state.subCanonical.get(c).set(categoryKey(s), s);
    added = true;
  }
  return added;
}

function categoryNames(extra) {
  extra = canonicalCategory(extra);
  const cats = [...state.categories.keys()].sort((a, b) => a.localeCompare(b));
  if (extra && !state.categories.has(extra)) cats.unshift(extra);
  return cats;
}

// Subcategories already used with `category` in payments.csv (plus `extra`).
function subcategoryNames(category, extra) {
  category = canonicalCategory(category);
  extra = canonicalSub(category, extra);
  const subs = [...(state.categories.get(category) || [])].sort((a, b) => a.localeCompare(b));
  if (extra && !subs.includes(extra)) subs.unshift(extra);
  return subs;
}

const OTHER = '\u0000other';

// Drop-down of known values + "— none —" + "Other…". Choosing "Other…" swaps the
// drop-down for a text box (with a ▾ button to go back to the list).
//   onInput(value)  — every keystroke / selection (cheap updates)
//   onCommit(value) — selection made or text box committed (Enter / leaving the field)
function combo({ names, value = '', disabled = false, label, onInput = () => {}, onCommit = () => {} }) {
  const select = el('select', { 'aria-label': label, disabled });
  const input = el('input', { type: 'text', hidden: true, autocomplete: 'off', placeholder: 'Type a value', 'aria-label': `${label} (other)`,
    oninput: e => onInput(e.target.value),
    onchange: e => onCommit(e.target.value.trim()),
    onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } } });
  const back = el('button', { type: 'button', class: 'cc-combo-back', hidden: true, title: 'Back to the list', 'aria-label': `${label}: back to the list`, textContent: '▾',
    onclick: () => { showList(''); onInput(''); onCommit(''); select.focus(); } });
  function fill(list, selected) {
    select.replaceChildren(
      el('option', { value: '', textContent: '— none —', selected: !selected }),
      ...list.map(n => el('option', { value: n, textContent: n, selected: n === selected })),
      el('option', { value: OTHER, textContent: 'Other…' }));
  }
  function showList(selected, list = names) {
    names = list;
    fill(list, selected);
    select.hidden = false; input.hidden = true; back.hidden = true;
  }
  select.addEventListener('change', () => {
    if (select.value === OTHER) {
      select.hidden = true; input.hidden = false; back.hidden = false;
      input.value = '';
      input.focus();
      onInput('');
      return;
    }
    onInput(select.value);
    onCommit(select.value);
  });
  showList(value);
  return {
    root: el('span', { class: 'cc-combo' }, select, input, back),
    // Replace the known values; stays in text-box mode if the user is typing a custom value.
    set(list, selected) { if (input.hidden) showList(selected, list); else names = list; },
    setDisabled(d) { select.disabled = d; input.disabled = d; back.disabled = d; },
  };
}

// Set every transaction's category; keep a subcategory only if it belongs to it.
// "Set all empty categories to": fill only rows that have no category yet; rows with a
// category (chosen or from a mapping) are left as they are.
function setAllCategories(category) {
  category = canonicalCategory(category);
  if (!category) return;
  registerValues(category);
  let n = 0;
  for (const r of state.rows) {
    if (canonicalCategory(r.category)) continue;
    r.category = category;
    r.mapped = null; // chosen by the user now
    if (!subcategoryNames(category).includes(r.subcategory)) r.subcategory = '';
    n++;
  }
  state.setAllValue = ''; // it's an action, not a setting: back to "— none —"
  setStatus(n ? `Set "${category}" on ${n} transaction${n === 1 ? '' : 's'} without a category.` : 'No transactions without a category.');
  renderRows();
}

// The Source a row is saved with: its own (detected or chosen), else the dialog's Source field.
function rowSource(r) {
  return String(r.source ?? '').trim() || (state.mode === 'recat' ? '' : String($.source?.value ?? '').trim());
}

// Sources for the drop-downs: those used in payments.csv, in the list, the dialog's field.
function sourceNames(extra) {
  const set = new Set(state.existing.map(p => String(p.Source ?? '').trim()));
  for (const r of state.rows) set.add(String(r.source ?? '').trim());
  set.add(String($.source?.value ?? '').trim());
  if (extra) set.add(extra);
  set.delete('');
  return [...set].sort((a, b) => a.localeCompare(b));
}

function renderFlags(container, f) {
  container.replaceChildren(...f.map(x => el('span', { class: `cc-flag ${x.kind}`, textContent: x.text, title: x.text })));
}

function renderRows() {
  // Redrawing replaces the whole list, which would make the browser jump to the top of
  // the dialog (e.g. after deleting a row). Keep the scroll position.
  const scroller = modal?.querySelector('.cc-body');
  const scrollTop = scroller ? scroller.scrollTop : 0;
  if (scroller) scroller.style.minHeight = `${scroller.scrollHeight}px`; // no collapse while redrawing
  // Always in ascending date order (stable: equal dates keep their order).
  state.rows.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  try {
    renderRowsNow();
  } finally {
    if (scroller) {
      scroller.style.minHeight = '';
      scroller.scrollTop = Math.min(scrollTop, scroller.scrollHeight - scroller.clientHeight);
    }
  }
}

const isDup = f => f.some(x => x.kind === 'dup');

// Search box: case-insensitive "contains" over every field of a row (date also as
// DD.MM.YYYY, amount also without trailing zeros, empty category as "Unclassified").
function rowMatchesSearch(r, q) {
  if (!q) return true;
  const d = String(r.date ?? '');
  const eu = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '';
  const amt = String(r.amount ?? '');
  const n = Number(amt);
  const hay = [d, eu, r.text, amt, Number.isFinite(n) && amt !== '' ? String(n) : '', r.category || 'Unclassified', r.subcategory,
    r.notes, r.source, $.source?.value].map(v => String(v ?? '')).join('\u0001').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

// Rows currently shown (Duplicates only + search) as [row, index] pairs.
function visibleRows(flags = flagsFor()) {
  const q = state.search.trim();
  return state.rows.map((r, idx) => [r, idx])
    .filter(([r, idx]) => (!state.dupOnly || isDup(flags[idx])) && rowMatchesSearch(r, q));
}

// "Set all shown categories to": overwrite the category of every row the list shows
// (after Duplicates only + search); a subcategory is kept only if it belongs to it.
function setVisibleCategories(category) {
  category = canonicalCategory(category);
  if (!category) return;
  registerValues(category);
  const shown = visibleRows();
  for (const [r] of shown) {
    r.category = category;
    r.mapped = null;
    if (!subcategoryNames(category).includes(r.subcategory)) r.subcategory = '';
  }
  state.setVisibleValue = '';
  setStatus(shown.length ? `Set "${category}" on ${shown.length} shown transaction${shown.length === 1 ? '' : 's'}.` : 'No transactions shown.');
  renderRows();
}

function renderRowsNow() {
  const flags = flagsFor();
  const dupCount = flags.filter(isDup).length;
  if (state.dupOnly && !dupCount) state.dupOnly = false;
  $.dupPill.textContent = `Duplicates only (${dupCount})`;
  $.dupPill.setAttribute('aria-pressed', String(state.dupOnly));
  $.dupPill.classList.toggle('active', state.dupOnly);
  $.dupPill.disabled = !dupCount;
  const flagEls = new Map(); // row index → its flag box
  const shown = visibleRows(flags);
  $.rows.replaceChildren(...shown.map(([r, idx]) => {
    const flagBox = el('span', { class: 'cc-flags' });
    renderFlags(flagBox, flags[idx]);
    flagEls.set(idx, flagBox);
    const refreshFlags = () => {
      const all = flagsFor();
      for (const [i, b] of flagEls) renderFlags(b, all[i]);
      updateSummary();
    };
    const edit = state.mode === 'recat'; // editing existing payments
    const input = (k, label, props = {}) => {
      const field = el('input', { value: r[k] ?? '', autocomplete: 'off', disabled: !!r.deleted, ...props,
        oninput: e => { r[k] = e.target.value; refreshFlags(); },
        // A changed date moves the row to its place in the (ascending) order.
        onchange: k === 'date' ? () => renderRows() : null });
      // Text gets a magnifying glass: Google search for it in a new window.
      const body = k !== 'text' ? field : el('span', { class: 'cc-text-wrap' }, field,
        el('button', { type: 'button', class: 'cc-google', title: 'Search Google for this text (new window)', 'aria-label': `Google search for transaction ${idx + 1}`,
          onclick: e => { e.preventDefault(); googleSearch(r.text); } }, svg(SEARCH)));
      return el('label', { class: `cc-field cc-${k}` }, label, body);
    };
    // Category and SubCategory are optional: picked from what payments.csv already uses
    // (SubCategory list follows the Category), or typed via "Other…".
    const subCombo = combo({
      names: subcategoryNames(r.category, r.subcategory), value: canonicalSub(r.category, r.subcategory), disabled: !r.category, label: 'SubCategory',
      onInput: v => { r.subcategory = v; refreshFlags(); },
      onCommit: v => {
        r.subcategory = canonicalSub(r.category, v);
        if (registerValues(r.category, r.subcategory)) renderRows(); // new → offer it everywhere
      },
    });
    const sub = el('label', { class: 'cc-field cc-subcategory' }, 'SubCategory', subCombo.root);
    const catCombo = combo({
      names: categoryNames(r.category), value: r.category, label: 'Category',
      onInput: v => { r.category = v; r.mapped = null; refreshFlags(); },
      onCommit: v => {
        r.category = canonicalCategory(v);
        if (registerValues(r.category)) { r.subcategory = ''; renderRows(); return; } // new → offer it everywhere
        if (!subcategoryNames(v).includes(r.subcategory)) r.subcategory = '';
        subCombo.set(subcategoryNames(v, r.subcategory), r.subcategory);
        subCombo.setDisabled(!v);
        refreshFlags();
      },
    });
    const cat = el('label', { class: 'cc-field cc-category' }, 'Category', catCombo.root);
    // Source: detected by the importer (SGKB, SPARK, statement) or the dialog's Source
    // field — and always changeable per transaction.
    const srcCombo = combo({
      names: sourceNames(rowSource(r)), value: rowSource(r), disabled: !!r.deleted, label: 'Source',
      onInput: v => { r.source = v; refreshFlags(); },
      onCommit: v => { r.source = String(v ?? '').trim(); if (r.source && !sourceNames().includes(r.source)) renderRows(); else refreshFlags(); },
    });
    const src = el('label', { class: 'cc-field cc-source' }, 'Source', srcCombo.root);
    if (r.deleted) { catCombo.setDisabled(true); subCombo.setDisabled(true); }
    return el('div', { class: `cc-row${r.deleted ? ' cc-row-deleted' : ''}`, 'data-idx': String(idx) },
      el('div', { class: 'cc-row-head' },
        el('span', { class: 'cc-num', textContent: `#${idx + 1}` }),
        flagBox,
        el('button', { type: 'button', class: 'cc-del cc-wand', title: 'New mapping rule from this transaction', 'aria-label': `New mapping rule from transaction ${idx + 1}`,
          onclick: () => openRuleDialog(r) }, svg(WAND)),
        edit
          ? el('button', { type: 'button', class: `cc-del${r.deleted ? ' active' : ''}`, 'aria-pressed': String(!!r.deleted),
              title: r.deleted ? 'Keep this payment (undo delete)' : 'Delete this payment from payments.csv (on Save)', 'aria-label': r.deleted ? `Keep payment ${idx + 1}` : `Delete payment ${idx + 1}`,
              onclick: () => { r.deleted = !r.deleted; renderRows(); } }, svg(r.deleted ? UNDO : TRASH))
          : el('button', { type: 'button', class: 'cc-del', title: 'Delete transaction', 'aria-label': `Delete transaction ${idx + 1}`,
              onclick: () => { state.rows.splice(idx, 1); renderRows(); } }, svg(TRASH))),
      el('div', { class: 'cc-grid' },
        input('date', 'Date', { type: 'date' }),
        src,
        input('text', 'Text'),
        input('amount', 'Amount', { inputMode: 'decimal' }),
        cat,
        sub,
        input('notes', 'Notes', { placeholder: 'optional' })),
    );
  }));
  $.setAllCombo.set(categoryNames(state.setAllValue), state.setAllValue);
  $.review.hidden = !state.rows.length;
  const hidden = state.rows.length - shown.length;
  const by = [state.dupOnly && '"Duplicates only"', state.search.trim() && 'the search'].filter(Boolean).join(' and ');
  if (hidden && by) $.rows.append(el('div', { class: 'cc-hidden-note', textContent: `${hidden} other transaction${hidden === 1 ? ' is' : 's are'} hidden by ${by} — they are still ${state.mode === 'recat' ? 'part of this list' : 'imported'}.` }));
  $.setVisibleCombo.set(categoryNames(state.setVisibleValue), state.setVisibleValue);
  $.searchCount.textContent = state.search.trim() || state.dupOnly ? `${shown.length} of ${state.rows.length} shown` : '';
  updateSummary();
}

// --- "magic wand": new mapping rule from a transaction ----------------------

// Small dialog over the import dialog: Match (default: the row's Text), Category and
// SubCategory (default: the row's). Saving puts the rule first in mappings.csv on GitHub
// (or in this browser only without a GitHub folder) and applies it to this row and to
// every row of the list that has no category yet.
function openRuleDialog(row) {
  const rule = { match: String(row.text ?? '').trim(), category: canonicalCategory(row.category), subcategory: canonicalSub(row.category, row.subcategory) };
  const status = el('div', { class: 'cc-status', role: 'status', 'aria-live': 'polite' });
  const hint = el('div', { class: 'cc-rule-hint' });
  const countMatches = () => {
    let re;
    try { re = wildcardToRegExp(rule.match.trim()); } catch { return null; }
    return { self: re.test(String(row.text ?? '').trim()), n: state.rows.filter(r => re.test(String(r.text ?? '').trim())).length };
  };
  const refresh = () => {
    const m = rule.match.trim() ? countMatches() : null;
    hint.textContent = !m ? 'Use * for any text and ? for one character, e.g. ATLANDES*'
      : `${m.self ? 'Matches this transaction' : '⚠ Does not match this transaction'} · ${m.n} of ${state.rows.length} in this list match`;
    hint.classList.toggle('warn', !!m && !m.self);
    saveBtn.disabled = !rule.match.trim() || !canonicalCategory(rule.category);
  };
  const matchInput = el('input', { type: 'text', value: rule.match, autocomplete: 'off', spellcheck: false,
    oninput: e => { rule.match = e.target.value; refresh(); } });
  const subCombo = combo({ names: subcategoryNames(rule.category, rule.subcategory), value: rule.subcategory, disabled: !rule.category, label: 'Rule subcategory',
    onInput: v => { rule.subcategory = v; },
    onCommit: v => { rule.subcategory = canonicalSub(rule.category, v); } });
  const catCombo = combo({ names: categoryNames(rule.category), value: rule.category, label: 'Rule category',
    onInput: v => { rule.category = v; refresh(); },
    onCommit: v => {
      rule.category = canonicalCategory(v);
      if (!subcategoryNames(rule.category).includes(rule.subcategory)) rule.subcategory = '';
      subCombo.set(subcategoryNames(rule.category, rule.subcategory), rule.subcategory);
      subCombo.setDisabled(!rule.category);
      refresh();
    } });
  const loc = ghLoc();
  const closeRule = () => { overlay.remove(); };
  const saveBtn = el('button', { type: 'button', class: 'btn-primary', textContent: loc ? 'Save rule to GitHub' : 'Save rule (this browser only)',
    onclick: async () => {
      const r = { match: rule.match.trim(), category: canonicalCategory(rule.category), subcategory: canonicalSub(rule.category, rule.subcategory) };
      saveBtn.disabled = true;
      status.className = 'cc-status';
      status.textContent = loc ? 'Saving mappings.csv…' : '';
      try {
        let text, replaced;
        const transform = t => { const res = addMappingRule(t, r); replaced = res.replaced; return res.text; };
        if (loc) {
          const res = await updateRepoCsv(loc, getItem('github_pat'), 'mappings.csv', transform,
            { message: `Add mapping rule: ${r.match}`, createIfMissing: true });
          text = res.text;
        } else {
          text = transform(getItem('mappings.csv') || '');
        }
        setItem('mappings.csv', text);
        const n = applyRuleToRows(row, r);
        closeRule();
        setStatus(`Mapping rule "${r.match}" → ${r.category}${r.subcategory ? ` / ${r.subcategory}` : ''} ${replaced ? 'replaced the old rule' : 'added'}${loc ? ' and saved to GitHub' : ' (this browser only — no GitHub folder configured)'}`
          + `; applied to this transaction${n ? ` and ${n} other${n === 1 ? '' : 's'} without a category` : ''}.`);
      } catch (e) {
        status.className = 'cc-status err';
        status.textContent = `Couldn't save the rule: ${e.message}`;
        saveBtn.disabled = false;
      }
    } });
  const overlay = el('div', { class: 'cc-rule-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New mapping rule',
    onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); closeRule(); } } },
    el('div', { class: 'import-backdrop', onclick: closeRule }),
    el('div', { class: 'cc-rule-dialog' },
      el('div', { class: 'import-header' },
        el('h2', { textContent: 'New mapping rule' }),
        el('button', { type: 'button', class: 'import-close', title: 'Close', 'aria-label': 'Close', textContent: '✕', onclick: closeRule })),
      el('p', { class: 'import-hint', textContent: 'Transactions whose Text matches get this category automatically when imported. The new rule takes priority over existing ones.' }),
      el('label', { class: 'cc-field' }, 'Match (Text)', matchInput),
      hint,
      el('div', { class: 'cc-rule-cats' },
        el('label', { class: 'cc-field' }, 'Category', catCombo.root),
        el('label', { class: 'cc-field' }, 'SubCategory', subCombo.root)),
      status,
      el('div', { class: 'cc-actions' },
        el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancel', onclick: closeRule }),
        saveBtn)));
  modal.append(overlay);
  refresh();
  matchInput.focus();
  matchInput.select();
}

// After a rule was saved: set it on its own row, and on rows of the list without a category
// whose Text matches. Returns how many other rows were filled.
function applyRuleToRows(row, rule) {
  registerValues(rule.category, rule.subcategory);
  const re = wildcardToRegExp(rule.match);
  let n = 0;
  for (const r of state.rows) {
    if (r === row) {
      r.category = rule.category; r.subcategory = rule.subcategory; r.mapped = null;
    } else if (!canonicalCategory(r.category) && re.test(String(r.text ?? '').trim())) {
      r.category = rule.category; r.subcategory = rule.subcategory; r.mapped = rule.match;
      n++;
    }
  }
  renderRows();
  return n;
}

// Magnifying glass next to Text: Google search for it in a new window/tab.
function googleSearch(text) {
  const q = String(text ?? '').trim();
  if (!q) return;
  window.open(`https://www.google.com/search?q=${encodeURIComponent(q)}`, '_blank', 'noopener');
}

function addManualRow() {
  const period = $.period.value || thisMonth();
  const date = today().startsWith(period) ? today() : `${period}-01`;
  const row = { date, text: '', amount: '', category: '', subcategory: '', notes: '', pending: false, warnings: [] };
  state.rows.push(row);
  state.dupOnly = false; // show the new row
  state.search = ''; $.search.value = '';
  renderRows();
  $.rows.querySelector(`.cc-row[data-idx="${state.rows.indexOf(row)}"] .cc-text input`)?.focus();
}

// "Push to GitHub" checked (and a GitHub folder configured)?
const pushing = () => !!ghLoc() && $.push.checked;

function updateSummary() {
  const loc0 = ghLoc();
  const canPush = !!loc0 && !!getItem('github_pat'); // saving to GitHub needs a token
  $.push.disabled = !canPush;
  if (!canPush) $.push.checked = false;
  if (state.mode === 'recat') {
    const changed = state.rows.filter(r => isChanged(r) && !r.deleted).length;
    const deleted = state.rows.filter(r => r.deleted).length;
    const invalid = state.rows.filter(r => !r.deleted && isChanged(r) && validateRow(r).length).length;
    const loc = ghLoc();
    $.summary.textContent = `${state.rows.length} payment${state.rows.length === 1 ? '' : 's'} · ${changed} changed`
      + (deleted ? ` · ${deleted} to delete` : '') + (invalid ? ` · ${invalid} need${invalid === 1 ? 's' : ''} fixing` : '')
      + (!loc ? ' (saved in this browser only — no GitHub folder configured)' : !getItem('github_pat') ? ' (no GitHub token — saved in this browser only)' : pushing() ? ` → ${loc.owner}/${loc.repo}/${paymentsPath(loc)}` : ' → this browser (push later with ⟳ in the header)');
    $.save.disabled = state.busy || !(changed + deleted) || !!invalid;
    return;
  }
  const total = state.rows.reduce((s, r) => s + (Number.isNaN(toMinor(r.amount)) ? 0 : toMinor(r.amount)), 0);
  const invalid = state.rows.filter(r => validateRow(r, { period: $.period.value }).length).length;
  const loc = ghLoc();
  const target = !loc ? ' → this browser only (no GitHub folder configured)' : !getItem('github_pat') ? ' → this browser only (no GitHub token — read-only folder)' : pushing() ? ` → ${loc.owner}/${loc.repo}/${paymentsPath(loc)}` : ' → this browser (push later with ⟳ in the header)';
  $.summary.textContent = `${state.rows.length} transaction${state.rows.length === 1 ? '' : 's'} · ${BILLED_CURRENCY} ${(total / 100).toFixed(2)}`
    + (invalid ? ` · ${invalid} need${invalid === 1 ? 's' : ''} fixing` : '') + target;
  $.save.disabled = state.busy || !state.rows.length || !!invalid || !$.source.value.trim();
}

async function save() {
  if (state.mode === 'recat') return saveRecategorization();
  const loc = ghLoc();
  const pat = getItem('github_pat');
  const source = $.source.value.trim();
  const period = $.period.value;
  if (!source) { setStatus('Source is required.', 'err'); return; }
  const bad = state.rows.findIndex(r => validateRow(r, { period }).length);
  if (bad >= 0) { setStatus(`Transaction #${bad + 1} needs fixing before saving.`, 'err'); return; }
  const dupCount = findDuplicates(state.rows, state.existingIndex).filter(d => d.existing.length || d.batch.length).length;
  const srcCounts = {};
  for (const r of state.rows) { const k = r.source || source; srcCounts[k] = (srcCounts[k] || 0) + 1; }
  const srcText = Object.entries(srcCounts).map(([k, n]) => `${n} ${k}`).join(', ');
  const push = pushing();
  const msg = `Append ${state.rows.length} transaction${state.rows.length === 1 ? '' : 's'} (${srcText}) to ${push ? `${loc.owner}/${loc.repo}/${paymentsPath(loc)} on ${loc.branch}` : `payments.csv in this browser${loc ? ' (push later with the sync button in the header)' : ''}`}?`
    + (dupCount ? `\n\n${dupCount} flagged as possible duplicate${dupCount === 1 ? '' : 's'} will be saved too.` : '');
  if (!confirm(msg)) return;

  if (!push) return saveImportLocally(source, period, srcText);
  state.busy = true;
  updateSummary();
  setStatus('Saving to GitHub…');
  try {
    await checkWritableRepo(loc, pat);
    const records = state.rows.map(r => toPaymentRecord({ ...r, category: canonicalCategory(r.category), subcategory: canonicalSub(r.category, r.subcategory) }, r.source || source));
    const res = await appendPayments(loc, pat, records, {
      rows: state.rows,
      reviewedCount: state.reviewedCount,
      message: `Import ${records.length} transaction${records.length === 1 ? '' : 's'} (${srcText}) for ${period}`,
    });
    // Load the new file straight into the app (same slot Import → GitHub fills).
    setItem('payments.csv', res.text);
    setItem('screenshot_source', source);
    state.rows = [];
    state.search = ''; if ($.search) $.search.value = '';

    // Keep categories.csv in step: recompute the months that got new payments.
    const months = [...new Set(records.map(r => r.Date.split('.').reverse().slice(0, 2).join('-')))];
    let catNote = '';
    try {
      setStatus('Updating categories.csv…');
      const allPayments = parsePayments(res.text);
      const income = netIncomeByMonth(getItem('income.csv'));
      const cat = await updateRepoCsv(loc, pat, 'categories.csv',
        text => recomputeCategories(text, allPayments, months, income).text,
        { message: `Recompute categories for ${months.join(', ')} from payments.csv` });
      setItem('categories.csv', cat.text);
      catNote = cat.changed ? ` categories.csv recomputed for ${months.join(', ')}.` : ' categories.csv already up to date.';
    } catch (e) {
      catNote = ` ⚠ categories.csv was not updated: ${e.message.split('\n')[0]}`;
    }

    $.status.className = 'cc-status ok';
    $.status.replaceChildren(...[`✓ Added ${res.added} transaction${res.added === 1 ? '' : 's'} to payments.csv.${catNote} `,
      res.commitUrl ? el('a', { href: res.commitUrl, target: '_blank', rel: 'noopener', textContent: 'View commit' }) : null,
      res.size > 800_000 ? ' ⚠ payments.csv is approaching the 1 MB Contents API limit.' : null,
      ' Reloading…'].filter(Boolean));
    setTimeout(() => location.reload(), catNote.includes('⚠') ? 6000 : 1500);
  } catch (e) {
    setStatus(`${e.message} Your transactions are kept — fix and retry.`, 'err');
    if (e.kind === 'review') { await loadGithubExisting(); renderRows(); }
  } finally {
    state.busy = false;
    updateSummary();
  }
}

// "Push to GitHub" unchecked: append to the local payments.csv, recompute categories.csv
// locally, and (with a GitHub folder) queue the rows in the outbox for a later push.
function saveImportLocally(source, period, srcText) {
  const records = state.rows.map(r => toPaymentRecord({ ...r, category: canonicalCategory(r.category), subcategory: canonicalSub(r.category, r.subcategory) }, r.source || source));
  const months = [...new Set(records.map(r => r.Date.split('.').reverse().slice(0, 2).join('-')))];
  const op = { kind: 'append', records, months, label: `Import ${records.length} transaction${records.length === 1 ? '' : 's'} (${srcText}) for ${period}` };
  const text = replayOutbox(getItem('payments.csv') || '', [op]).text;
  setItem('payments.csv', text);
  recomputeLocalCategories(text, months);
  if (ghLoc()) addToOutbox(op);
  setItem('screenshot_source', source);
  state.rows = [];
  state.search = ''; if ($.search) $.search.value = '';
  setStatus(`✓ Saved ${records.length} transaction${records.length === 1 ? '' : 's'} in this browser${ghLoc() ? ' — not on GitHub yet: push with the sync button in the header' : ''}. Reloading…`, 'ok');
  setTimeout(() => location.reload(), 1500);
}

// --- recategorize existing payments --------------------------------------------

// Fill categories from mappings.csv for every row whose Text matches a rule (overwrites).
function applyMappingsToAll() {
  const mappings = loadMappings();
  if (!mappings.length) { setStatus('No mappings.csv rules loaded (add mappings.csv to the data folder).', 'err'); return; }
  let n = 0;
  for (const r of state.rows) {
    const m = matchCategory(r.text, mappings);
    if (!m) continue;
    r.category = canonicalCategory(m.category);
    r.subcategory = canonicalSub(m.category, m.subcategory);
    r.mapped = m.match;
    n++;
  }
  setStatus(`${n} of ${state.rows.length} payments matched a mapping rule.`);
  renderRows();
}

async function saveRecategorization() {
  const rows = state.rows.filter(isChanged);
  if (!rows.length) return;
  const bad = rows.findIndex(r => !r.deleted && validateRow(r).length);
  if (bad >= 0) { setStatus(`Payment #${state.rows.indexOf(rows[bad]) + 1} needs fixing before saving.`, 'err'); return; }
  const loc = ghLoc();
  const push = pushing();
  const recat = rows.filter(isCategoryOnly);
  const edits = rows.filter(r => !isCategoryOnly(r));
  const nDel = edits.filter(r => r.deleted).length;
  const nEdit = rows.length - nDel;
  const what = [nEdit && `change ${nEdit} payment${nEdit === 1 ? '' : 's'}`, nDel && `delete ${nDel} payment${nDel === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
  const where = push ? `${loc.owner}/${loc.repo}/${paymentsPath(loc)} on ${loc.branch}` : `payments.csv in this browser${loc ? ' (push later with the sync button in the header)' : ''}`;
  if (!confirm(`${what[0].toUpperCase()}${what.slice(1)} in ${where}?`)) return;

  // Months touched: where the payments were and where they move to.
  const months = [...new Set(rows.flatMap(r => [r.payment.date, r.deleted ? null : r.date]).filter(Boolean).map(d => d.slice(0, 7)))].sort();
  const plain = p => JSON.parse(JSON.stringify(p));
  const ops = [];
  if (recat.length) ops.push({ kind: 'recat', months,
    changes: recat.map(r => ({ payment: plain(r.payment), category: canonicalCategory(r.category), subcategory: canonicalSub(r.category, r.subcategory) })),
    label: `Recategorize ${recat.length} payment${recat.length === 1 ? '' : 's'}` });
  if (edits.length) ops.push({ kind: 'edit', months,
    changes: edits.map(r => ({ payment: plain(r.payment), values: r.deleted ? null : {
      source: String(r.source ?? '').trim() || r.payment.source, date: r.date, text: r.text, amount: String(r.amount).trim(),
      category: canonicalCategory(r.category), subcategory: canonicalSub(r.category, r.subcategory), notes: r.notes || '' } })),
    label: [nEdit - recat.length > 0 && `Edit ${nEdit - recat.length} payment${nEdit - recat.length === 1 ? '' : 's'}`, nDel && `delete ${nDel}`].filter(Boolean).join(', ') });

  state.busy = true;
  updateSummary();
  try {
    // Local first (always), then queue / push.
    const local = replayOutbox(getItem('payments.csv') || '', ops);
    if (local.missing.length === rows.length) throw new Error('None of these payments were found in payments.csv (changed in the meantime?) — reload and try again.');
    setItem('payments.csv', local.text);
    recomputeLocalCategories(local.text, months);
    let note = '';
    if (loc) {
      for (const op of ops) addToOutbox(op);
      if (push) {
        setStatus('Saving to GitHub…');
        const others = pendingCount() - rows.length;
        try {
          const res = await pushOutbox();
          note = ` Pushed to GitHub${others > 0 ? ` (with ${others} other queued change${others === 1 ? '' : 's'})` : ''}.`;
          if (res.missing.length) note += ` ⚠ ${res.missing.length} change${res.missing.length === 1 ? '' : 's'} didn't match GitHub's payments.csv (changed elsewhere) and ${res.missing.length === 1 ? 'was' : 'were'} skipped.`;
          if (res.catNote) note += ` ⚠ ${res.catNote}`;
        } catch (e) {
          note = ` ⚠ Push failed (${String(e.message).split('\n')[0]}) — the changes are saved in this browser and queued; push with the sync button in the header.`;
        }
      } else note = ' Saved in this browser — push with the sync button in the header.';
    }
    const missing = local.missing.length ? ` ⚠ ${local.missing.length} payment${local.missing.length === 1 ? ' was' : 's were'} not found in payments.csv and left as is.` : '';
    const warn = /⚠/.test(note + missing);
    setStatus(`✓ ${[nEdit && `${nEdit} changed`, nDel && `${nDel} deleted`].filter(Boolean).join(', ')}.${note}${missing} Reloading…`, warn ? 'err' : 'ok');
    state.rows = [];
    state.search = ''; if ($.search) $.search.value = '';
    setTimeout(() => location.reload(), warn ? 6000 : 1500);
  } catch (e) {
    setStatus(`${e.message} Your changes are kept — fix and retry.`, 'err');
  } finally {
    state.busy = false;
    updateSummary();
  }
}

// Switch the dialog between importing and recategorizing (same rows/fields UI).
function setMode(mode) {
  state.mode = mode;
  const recat = mode === 'recat';
  $.title.textContent = recat ? `Edit ${state.rows.length} payment${state.rows.length === 1 ? '' : 's'}` : 'Import transactions';
  $.save.textContent = 'Save';
  $.addRow.hidden = recat;
  $.applyMappings.hidden = !recat;
  $.reviewTitle.textContent = recat ? 'Payments' : 'Transactions';
  renderLayout();
}

// Open the dialog with existing payments (as loaded by parsers.loadPayments — e.g. the
// rows currently visible in the Payments table) to change their categories.
export async function openRecategorize(payments) {
  if (!modal) build();
  $.push.checked = !!ghLoc() && !!getItem('github_pat'); // saving to GitHub needs a token
  if (state.mode === 'import' && state.rows.length &&
      !confirm(`Discard the ${state.rows.length} unsaved imported transaction${state.rows.length === 1 ? '' : 's'} and recategorize instead?`)) return;
  if (payments.length > 500 && !confirm(`Recategorize ${payments.length} payments? Narrow the table with filters to work on fewer at a time.`)) return;
  if (state.busy) cancelOcr();
  for (const im of state.images) if (im.url) URL.revokeObjectURL(im.url);
  state.images = [];
  state.rows = payments.map(p => {
    const cat = p.category === 'Unclassified' ? '' : (p.category || '');
    return {
      payment: p,
      source: p.source || '',
      date: p.date, text: p.text, amount: Number(p.amount).toFixed(2), notes: p.notes || '',
      category: cat, subcategory: p.subCategory || '',
      origCategory: canonicalCategory(cat), origSub: p.subCategory || '',
      warnings: [],
    };
  });
  setMode('recat');
  $.raw.replaceChildren();
  $.warn.hidden = true;
  setStatus('Edit any field or delete payments (trash) — only changed payments are saved. "Apply mappings" fills categories from mappings.csv.');
  modal.removeAttribute('hidden');
  renderRows();
  // Fresh category lists (and mappings) from GitHub, then redraw with them.
  await loadGithubExisting();
  for (const r of state.rows) r.origCategory = canonicalCategory(r.payment.category === 'Unclassified' ? '' : r.payment.category);
  renderRows();
}

// --- modal -------------------------------------------------------------------

function build() {
  modal = el('div', { id: 'cc-modal', class: 'import-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cc-title' });
  const fileInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,.csv,text/csv', multiple: true, class: 'cc-file',
    onchange: e => { addImages(e.target.files); e.target.value = ''; } });
  $ = {
    source: el('input', { type: 'text', value: getItem('screenshot_source') || 'CC', list: 'cc-sources', autocomplete: 'off', required: true, oninput: () => { updateSummary(); renderLayout(); }, onchange: () => renderRows() }),
    period: el('input', { type: 'month', value: thisMonth(), required: true, onchange: () => changePeriod() }),
    sourceList: el('datalist', { id: 'cc-sources' }),
    images: el('div', { class: 'cc-images' }),
    cancel: el('button', { type: 'button', class: 'btn-ghost', textContent: 'Stop reading', hidden: true, onclick: cancelOcr }),
    progress: el('progress', { max: 1, value: 0, hidden: true, class: 'cc-progress' }),
    status: el('div', { class: 'cc-status', role: 'status', 'aria-live': 'polite' }),
    warn: el('div', { class: 'cc-status err', role: 'alert', hidden: true }),
    raw: el('div', { class: 'cc-raw' }),
    rows: el('div', { class: 'cc-rows' }),
    review: el('section', { class: 'cc-review', hidden: true }),
    summary: el('div', { class: 'cc-summary' }),
    save: el('button', { type: 'button', class: 'btn-primary', textContent: 'Save', disabled: true, onclick: save }),
    push: el('input', { type: 'checkbox', checked: true, onchange: () => updateSummary() }),
  };
  // Applies immediately on selection (or when a typed "Other…" value is committed).
  $.setAllCombo = combo({ names: [], label: 'Set all empty categories to', onCommit: v => { state.setAllValue = v; setAllCategories(v); } });
  $.setAll = el('div', { class: 'cc-setall', title: 'Applies to transactions that have no category yet' },
    el('label', { class: 'cc-field' }, 'Set all empty categories to', $.setAllCombo.root));
  const drop = el('div', { class: 'cc-drop', tabIndex: 0, role: 'button',
    'aria-label': 'Paste or choose screenshots or a statement CSV',
    onclick: () => fileInput.click(),
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    ondragover: e => { e.preventDefault(); e.stopPropagation(); },
    ondrop: e => { e.preventDefault(); e.stopPropagation(); addImages(e.dataTransfer.files); } },
  el('div', { class: 'zone-title', textContent: 'Paste a screenshot (Ctrl/⌘+V) or add a statement CSV' }),
  el('div', { class: 'zone-hint', textContent: 'Tap to choose or drop PNG/JPEG screenshots or a Cembra (Certo!) statement .csv — they are read straight away' }),
  fileInput);

  $.reviewTitle = el('h3', { textContent: 'Transactions' });
  $.applyMappings = el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: 'Apply mappings', hidden: true,
    title: 'Set Category/SubCategory from mappings.csv for every payment whose Text matches a rule', onclick: applyMappingsToAll });
  $.addRow = el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: '+ Add transaction', onclick: addManualRow });
  $.dupPill = el('button', { type: 'button', class: 'cc-pill', 'aria-pressed': 'false', textContent: 'Duplicates only (0)',
    title: 'Show only transactions flagged as possible duplicates',
    onclick: () => { state.dupOnly = !state.dupOnly; renderRows(); } });
  $.search = el('input', { type: 'search', placeholder: 'Search all fields…', autocomplete: 'off', 'aria-label': 'Search transactions',
    oninput: e => { state.search = e.target.value; renderRows(); } });
  $.searchCount = el('span', { class: 'cc-search-count' });
  $.setVisibleCombo = combo({ names: [], label: 'Set all shown categories to', onCommit: v => { state.setVisibleValue = v; setVisibleCategories(v); } });
  $.setVisible = el('div', { class: 'cc-setall', title: 'Overwrites the category of every transaction the list currently shows (search and Duplicates only apply)' },
    el('label', { class: 'cc-field' }, 'Set all shown categories to', $.setVisibleCombo.root));
  $.review.append(
    el('div', { class: 'cc-review-head' },
      el('div', { class: 'cc-review-title' }, $.reviewTitle, $.dupPill),
      el('div', { class: 'cc-review-tools' }, $.applyMappings, $.setAll, $.setVisible)),
    el('div', { class: 'cc-search' }, $.search, $.searchCount),
    $.rows,
    $.addRow,
  );

  // ✕ just hides the dialog (work in progress is kept); Cancel discards it.
  const close = () => modal.setAttribute('hidden', '');
  const cancelImport = () => {
    const n = state.mode === 'recat' ? state.rows.filter(isChanged).length : state.rows.length;
    if (n && !confirm(state.mode === 'recat' ? `Discard ${n} unsaved change${n === 1 ? '' : 's'} and close?` : `Discard ${n} unsaved transaction${n === 1 ? '' : 's'} and close?`)) return;
    if (state.busy) cancelOcr();
    for (const im of state.images) if (im.url) URL.revokeObjectURL(im.url);
    state.images = [];
    state.rows = [];
    state.search = ''; if ($.search) $.search.value = '';
    $.raw.replaceChildren();
    $.warn.hidden = true;
    setStatus('');
    renderImages();
    renderRows();
    close();
  };
  // Setup (source, period, drop zone, thumbnails, raw OCR) collapses once screenshots
  // are added, leaving a one-line bar so the transactions get the whole dialog.
  $.setup = el('div', { class: 'cc-setup' },
    el('p', { class: 'import-hint', textContent: 'OCR runs in your browser. Only the transactions you save are sent to GitHub (appended to payments.csv) — never the image.' }),
    el('div', { class: 'cc-controls' },
      el('label', { class: 'cc-field' }, 'Source', $.source),
      el('label', { class: 'cc-field' }, 'Period', $.period)),
    drop,
    $.images,
    $.raw);
  $.compactText = el('span', { class: 'cc-compact-text' });
  $.setupToggle = el('button', { type: 'button', class: 'btn-ghost cc-small', onclick: () => { state.showSetup = !state.showSetup; renderLayout(); } });
  $.compact = el('div', { class: 'cc-compact', hidden: true },
    $.compactText,
    el('button', { type: 'button', class: 'btn-ghost cc-small', textContent: '＋ Add files', onclick: () => fileInput.click() }),
    $.setupToggle);

  // Layout: fixed header (always reachable ✕), scrolling body, fixed footer with the
  // actions — so neither Close nor Save can end up off-screen on iOS Safari.
  modal.append(
    $.sourceList,
    el('div', { class: 'import-backdrop', onclick: close }),
    el('div', { class: 'import-dialog cc-dialog' },
      el('div', { class: 'import-header cc-head' },
        $.title = el('h2', { id: 'cc-title', textContent: 'Import transactions' }),
        el('button', { class: 'import-close cc-x', title: 'Close', 'aria-label': 'Close', textContent: '✕', onclick: close })),
      el('div', { class: 'cc-body' },
      $.compact,
      $.setup,
      el('div', { class: 'cc-controls' }, $.cancel, $.progress),
      $.status,
      $.warn,
      $.review,
      ),
      el('div', { class: 'cc-foot' },
        $.summary,
        el('div', { class: 'cc-actions' },
          el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancel', onclick: cancelImport }),
          $.pushLabel = el('label', { class: 'cc-push', title: 'Unchecked: save in this browser only — push later with the sync button in the header' }, $.push, 'Push to GitHub'),
          $.save)),
    ),
  );
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  // iPadOS Safari: after switching apps the open dialog can keep stale layout (narrow,
  // old container-query sizes). Force a fresh layout when the page comes back.
  const relayout = () => {
    if (!modal || modal.hidden) return;
    requestAnimationFrame(() => {
      modal.style.display = 'none';
      void modal.offsetHeight; // flush
      modal.style.display = '';
      const rows = modal.querySelector('.cc-rows');
      if (rows) { rows.style.containerType = 'normal'; void rows.offsetWidth; rows.style.containerType = ''; }
    });
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) relayout(); });
  window.addEventListener('pageshow', relayout);
  window.addEventListener('focus', relayout);
  window.addEventListener('resize', relayout);
  window.visualViewport?.addEventListener('resize', relayout);
  document.body.append(modal);
  state.period = $.period.value;
  loadLocalExisting();
}

function open() {
  if (!modal) build();
  if (state.mode === 'recat') {
    if (state.rows.some(isChanged) && !confirm('Discard the unsaved changes to these payments and import instead?')) return;
    state.rows = [];
    state.search = ''; if ($.search) $.search.value = '';
    setMode('import');
    setStatus('');
    renderRows();
  }
  $.push.checked = !!ghLoc() && !!getItem('github_pat'); // saving to GitHub needs a token
  modal.removeAttribute('hidden');
  if (!ghLoc()) setStatus('No GitHub folder configured (Import → GitHub) — needed to save.', 'err');
  updateSummary();
  modal.querySelector('.cc-drop').focus();
}

export function initScreenshotImporter() {
  document.getElementById('btn-screenshot')?.addEventListener('click', open);
  // Paste an image anywhere (outside text inputs) to open the importer with it.
  window.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/') || isCsvFile(f));
    if (!files.length) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName)) && !modal?.contains(t)) return;
    e.preventDefault();
    open();
    addImages(files);
  });
}
