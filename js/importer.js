import { getItem, setItem, removeItem, setDemoMode } from './storage.js';
import { dropShareHashIfOutdated } from './share.js';
import { getOutbox, replayOutbox, outboxMonths, recomputeLocalCategories } from './outbox.js';
import { fetchGithubCsvs, cleanToken, testToken } from './github.js';

const KEYS = {
  income: 'income.csv',
  categories: 'categories.csv',
  payments: 'payments.csv',
};

// Where the GitHub source is remembered so Refresh can re-pull without re-entry.
const GH_URL_KEY = 'github_url';
const GH_PAT_KEY = 'github_pat';

// Exact header columns each CSV must contain. A file is accepted if its header
// row contains EVERY column listed here (extras allowed). These mirror the
// columns read by loadIncome/loadCategories/loadPayments in parsers.js — keep
// them in sync when the parsers gain or drop a field.
export const EXPECTED_HEADERS = {
  income: ['Month', 'Pensum', 'Wage', 'Net Income', 'Bank Balance',
           'Expenses', 'Profit/loss', 'Balance Diff'],
  categories: ['Month', 'Category', 'Expenses', '%', 'Diff/Reason'],
  payments: ['Source', 'Date', 'Text', 'Amount', 'Category', 'SubCategory',
             'Notes', 'Balance', 'Actual'],
};

const META = {
  income: { title: 'Income', hint: 'Month · Wage · Net Income · Bank Balance · …' },
  categories: { title: 'Categories', hint: 'Month · Category · Expenses · % · Diff/Reason · …' },
  payments: { title: 'Payments', hint: 'Date · Text · Amount · Category · SubCategory · …' },
};

function parseHeaderRow(text) {
  const firstLine = text.split(/\r?\n/)[0] || '';
  return firstLine.split(',').map(h => h.trim());
}

export function validateHeaders(text, forcedType) {
  const headers = parseHeaderRow(text);
  const set = new Set(headers);
  if (forcedType) {
    const missing = EXPECTED_HEADERS[forcedType].filter(c => !set.has(c));
    return { ok: missing.length === 0, type: forcedType, missing, headers };
  }
  // Type is detected from the file's HEADER ROW, not its filename: try each
  // known CSV type in order and accept the first one whose required columns
  // are all present in the dropped file's header. Extras are allowed.
  for (const [type, expected] of Object.entries(EXPECTED_HEADERS)) {
    if (expected.every(c => set.has(c))) return { ok: true, type, missing: [], headers };
  }
  return { ok: false, type: null, missing: [], headers };
}

export function getLocalCsv(type) {
  return getItem(KEYS[type]);
}

export function clearAllCsvs() {
  Object.values(KEYS).forEach(k => removeItem(k));
  setDemoMode(false);
}

// Load the demo data (anonymized, demo/ in the repo: ~2 years of payments, income,
// categories and mapping rules) into the /fintool/ localStorage namespace. Fetched at
// runtime from /demo/ (dist/demo/ in prod via vite.config.js, the project root in dev).
// Honors Vite's --base so it works at /fintool/ too.
export async function loadDemoData() {
  const base = import.meta.env?.BASE_URL || '/';
  const files = ['income.csv', 'categories.csv', 'payments.csv', 'mappings.csv'];
  const texts = await Promise.all(files.map(async (f) => {
    const res = await fetch(`${base}demo/${f}`);
    if (!res.ok) throw new Error(`Demo fetch failed for ${f}: ${res.status}`);
    return res.text();
  }));
  setItem(KEYS.income, texts[0]);
  setItem(KEYS.categories, texts[1]);
  setItem(KEYS.payments, texts[2]);
  setItem('mappings.csv', texts[3]);
  setDemoMode(true);
}

// Pull the three CSVs from a GitHub directory URL, validate their headers, and
// save them. Persists the URL (and the PAT, or clears it when blank) so the
// topbar Refresh button can re-pull later. Validates ALL files before saving
// ANY, so storage stays all-or-nothing. Throws on any fetch/validation failure;
// the caller is responsible for reloading the app.
export async function importFromGithub({ url, pat }) {
  const trimmedUrl = (url || '').trim();
  const trimmedPat = cleanToken(pat);
  if (!trimmedUrl) throw new Error('Enter a GitHub directory URL.');

  const blobs = await fetchGithubCsvs(trimmedUrl, trimmedPat);

  for (const type of ['income', 'categories', 'payments']) {
    const result = validateHeaders(blobs[type], type);
    if (!result.ok) {
      throw new Error(
        `${type}.csv doesn't match the ${META[type].title} schema.\n` +
        `Missing columns: ${result.missing.join(', ') || '(none — unrecognised header)'}`
      );
    }
  }

  setItem(KEYS.income, blobs.income);
  setItem(KEYS.categories, blobs.categories);
  // Unpushed local changes (outbox) stay on top of the pulled payments.csv.
  const ops = getOutbox();
  setItem(KEYS.payments, ops.length ? replayOutbox(blobs.payments, ops).text : blobs.payments);
  if (ops.length) recomputeLocalCategories(getItem(KEYS.payments), outboxMonths(ops));
  if (blobs.mappings != null) setItem('mappings.csv', blobs.mappings); // optional auto-categorisation rules
  setItem(GH_URL_KEY, trimmedUrl);
  setDemoMode(false); // real data loaded
  // Only ever store a token here; never delete the saved one because a field was blank
  // (clearing the token field itself is the explicit way to remove it).
  if (trimmedPat) setItem(GH_PAT_KEY, trimmedPat);
  dropShareHashIfOutdated();
}

// Save (or clear when blank) a GitHub setting typed into the Import dialog.
export function saveGithubSetting(key, value) {
  const v = key === GH_PAT_KEY ? cleanToken(value) : (value || '').trim();
  if (v) setItem(key, v);
  else removeItem(key);
  dropShareHashIfOutdated(); // a #cfg= link with the old value must not stay in the URL
}

export function initImporter(onReload) {
  const modal = document.createElement('div');
  modal.id = 'import-modal';
  modal.className = 'import-modal';
  modal.setAttribute('hidden', '');
  modal.innerHTML = `
    <div class="import-backdrop"></div>
    <div class="import-dialog">
      <div class="import-header">
        <h2>Import CSV files</h2>
        <button class="import-close" title="Close">✕</button>
      </div>
      <p class="import-hint">Stored in your browser only — nothing is uploaded to any server.</p>
      <div class="github-import">
        <div class="gh-title">Import from a GitHub folder</div>
        <div class="gh-hint">Paste a link to a folder containing income.csv, categories.csv &amp; payments.csv (e.g. github.com/owner/repo/tree/main/path). The URL and token are saved in this browser only.</div>
        <div class="gh-row">
          <input type="url" id="gh-url" class="gh-input" placeholder="https://github.com/owner/repo/tree/main/path" />
          <span class="gh-pat-wrap">
            <input type="text" id="gh-pat" class="gh-input gh-pat" placeholder="Token (private repos)" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
            <button type="button" class="gh-clear" id="btn-gh-clear" title="Clear token" aria-label="Clear token" hidden>&times;</button>
          </span>
          <button class="btn-ghost gh-test" id="btn-gh-test" type="button">Test token</button>
          <button class="btn-primary" id="btn-gh-import">Import from GitHub</button>
        </div>
        <div class="gh-status" id="gh-status"></div>
      </div>
      <div class="drop-zones">
        ${Object.entries(META).map(([type, m]) => `
          <div class="drop-zone" data-type="${type}">
            <div class="zone-title">${m.title}</div>
            <div class="zone-hint">${m.hint}</div>
            <div class="zone-status"></div>
            <input type="file" accept=".csv,text/csv" class="zone-file-input" tabindex="-1" />
          </div>
        `).join('')}
      </div>
      <div class="import-footer">
        <button class="btn-primary" id="btn-import-reload">Reload app</button>
        <button class="btn-ghost" id="btn-import-clear">Clear all data</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const overlay = document.createElement('div');
  overlay.id = 'drop-overlay';
  overlay.className = 'drop-overlay';
  overlay.setAttribute('hidden', '');
  overlay.innerHTML = `
    <div class="drop-overlay-card">
      <div class="drop-overlay-title">Drop CSV files anywhere</div>
      <div class="drop-overlay-hint">
        Each file is matched by its header row — income, categories, or payments —
        and replaces that dataset in localStorage. Headers must match exactly (extras allowed).
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  function open() { modal.removeAttribute('hidden'); syncGithubFields(); refresh(); }
  function close() { modal.setAttribute('hidden', ''); }

  function refresh() {
    modal.querySelectorAll('.drop-zone').forEach(zone => {
      const csv = getItem(KEYS[zone.dataset.type]);
      zone.classList.toggle('loaded', !!csv);
      zone.querySelector('.zone-status').textContent = csv
        ? `✓ loaded (${(csv.length / 1024).toFixed(0)} KB)`
        : 'Drop file here or click to browse';
    });
    const allLoaded = Object.values(KEYS).every(k => !!getItem(k));
    document.getElementById('btn-import-reload').classList.toggle('ready', allLoaded);
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = e => resolve(e.target.result);
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
      reader.readAsText(file, 'utf-8');
    });
  }

  async function handleFiles(files, targetType) {
    const list = Array.from(files);
    if (!list.length) return;
    const successes = [];
    const errors = [];

    for (const file of list) {
      try {
        const text = await readFile(file);
        const result = validateHeaders(text, targetType);
        if (result.ok) {
          setItem(KEYS[result.type], text);
          setDemoMode(false); // own files dropped in
          successes.push({ file: file.name, type: result.type });
        } else if (targetType) {
          errors.push(
            `"${file.name}" doesn't match the ${META[targetType].title} schema.\n` +
            `Missing columns: ${result.missing.join(', ') || '(none — unrecognised)'}`
          );
        } else {
          errors.push(
            `"${file.name}" doesn't match any known CSV type.\n` +
            `Headers found: ${result.headers.join(', ') || '(empty)'}`
          );
        }
      } catch (err) {
        errors.push(err.message);
      }
    }

    if (errors.length) alert(errors.join('\n\n'));

    if (successes.length) {
      refresh();
      onReload();
    }
  }

  modal.querySelector('.import-backdrop').addEventListener('click', close);
  modal.querySelector('.import-close').addEventListener('click', close);

  modal.querySelectorAll('.drop-zone').forEach(zone => {
    const type = zone.dataset.type;
    const input = zone.querySelector('.zone-file-input');

    zone.addEventListener('click', e => { if (e.target !== input) input.click(); });
    input.addEventListener('change', () => {
      if (input.files.length) handleFiles(input.files, type);
      input.value = '';
    });

    zone.addEventListener('dragenter', e => { e.preventDefault(); zone.classList.add('drag-over'); });
    zone.addEventListener('dragover', e => { e.preventDefault(); });
    zone.addEventListener('dragleave', e => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove('drag-over');
    });
    zone.addEventListener('drop', e => {
      e.preventDefault();
      // Stop the window-level handler from also processing this drop.
      e.stopPropagation();
      zone.classList.remove('drag-over');
      handleFiles(e.dataTransfer.files, type);
    });
  });

  document.getElementById('btn-import-reload').addEventListener('click', () => { close(); onReload(); });
  document.getElementById('btn-import-clear').addEventListener('click', () => {
    if (confirm('Remove all imported CSV data from this browser?')) {
      clearAllCsvs();
      refresh();
    }
  });

  // GitHub folder import: prefill from saved source, fetch + validate + save,
  // then reload (importFromGithub persists the URL/PAT).
  const ghUrl = modal.querySelector('#gh-url');
  const ghPat = modal.querySelector('#gh-pat');
  const ghStatus = modal.querySelector('#gh-status');
  const ghBtn = modal.querySelector('#btn-gh-import');
  // Always show what is saved NOW (not what was saved when this page loaded): another
  // tab, the screenshot importer or a share link may have changed it since. A stale
  // field here used to write an old token back on "Import from GitHub".
  function syncGithubFields() {
    if (document.activeElement !== ghUrl) ghUrl.value = getItem(GH_URL_KEY) || '';
    if (document.activeElement !== ghPat) ghPat.value = getItem(GH_PAT_KEY) || '';
    const c = modal.querySelector('#btn-gh-clear');
    if (c) c.hidden = !ghPat.value;
  }
  syncGithubFields();
  window.addEventListener('storage', e => { if (!e.key || e.key.startsWith('/fintool/github_')) syncGithubFields(); });
  // Persist edits immediately (on change), not only after a successful import, so the
  // last token/URL entered is what Refresh, the screenshot importer and Share use.
  ghUrl.addEventListener('change', () => saveGithubSetting(GH_URL_KEY, ghUrl.value));
  ghPat.addEventListener('change', () => saveGithubSetting(GH_PAT_KEY, ghPat.value));
  // One-click clear: empties the field and removes the saved token.
  const ghClear = modal.querySelector('#btn-gh-clear');
  const syncClear = () => { ghClear.hidden = !ghPat.value; };
  ghPat.addEventListener('input', syncClear);
  ghClear.addEventListener('click', () => {
    ghPat.value = '';
    saveGithubSetting(GH_PAT_KEY, '');
    syncClear();
    ghStatus.className = 'gh-status';
    ghStatus.textContent = 'Token cleared.';
    ghPat.focus();
  });

  modal.querySelector('#btn-gh-test').addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    saveGithubSetting(GH_URL_KEY, ghUrl.value);
    saveGithubSetting(GH_PAT_KEY, ghPat.value);
    ghStatus.className = 'gh-status';
    ghStatus.textContent = 'Asking GitHub…';
    const report = await testToken(ghUrl.value, ghPat.value);
    ghStatus.classList.add(report.includes('✗') ? 'err' : 'ok');
    ghStatus.textContent = report;
    btn.disabled = false;
  });

  ghBtn.addEventListener('click', async () => {
    ghBtn.disabled = true;
    ghStatus.className = 'gh-status';
    ghStatus.textContent = 'Fetching from GitHub…';
    try {
      await importFromGithub({ url: ghUrl.value, pat: ghPat.value });
      ghStatus.classList.add('ok');
      ghStatus.textContent = '✓ Imported — reloading…';
      refresh();
      onReload();
    } catch (err) {
      ghStatus.classList.add('err');
      ghStatus.textContent = err.message;
      ghBtn.disabled = false;
    }
  });

  document.getElementById('btn-import').addEventListener('click', open);

  // Window-level drag-and-drop: drop CSVs anywhere on the page to import.
  // Modal drop-zones above call stopPropagation, so this only fires for drops
  // that land outside any drop-zone.
  let dragDepth = 0;
  const hasFiles = dt => dt && Array.from(dt.types || []).includes('Files');

  window.addEventListener('dragenter', e => {
    if (!hasFiles(e.dataTransfer)) return;
    dragDepth++;
    overlay.removeAttribute('hidden');
  });
  window.addEventListener('dragover', e => {
    if (hasFiles(e.dataTransfer)) e.preventDefault();
  });
  window.addEventListener('dragleave', e => {
    if (!hasFiles(e.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.setAttribute('hidden', '');
  });
  window.addEventListener('drop', e => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth = 0;
    overlay.setAttribute('hidden', '');
    handleFiles(e.dataTransfer.files, null);
  });

  return { open, close };
}
