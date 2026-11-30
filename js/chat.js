import { filterByDateString, filterByMonthIso } from './parsers.js';
import { getItem, setItem, removeItem } from './storage.js';
import { getProvider, PROVIDERS } from './providers.js';
import { dropShareHashIfOutdated } from './share.js';

const PROVIDER_STORAGE = 'provider';
const MODEL_CUSTOM_STORAGE = 'openrouter_model_custom';
const PROMPTS_STORAGE = 'chat_history';
const MESSAGES_STORAGE = 'chat_messages';
const SAVED_STORAGE = 'chat_saved_responses';
const LEGACY_FILE_ID_KEY = 'payments_file_id';
const PROMPTS_CAP = 50;
const SAVED_CAP = 200;

const DEFAULT_MAX_TOKENS = 2048;

// Prompt caching economics
// Cache write: 1.25× input price (5-min TTL). Cache read: 0.10× input price.
const CACHE_WRITE_MULT = 1.25;
const CACHE_READ_MULT = 0.10;

const PERSONA = `You are a personal finance analyst. The user is sharing one or more of their financial datasets in CHF (Swiss francs). Answer concisely. Always cite specific numbers from the data when relevant. If a question can't be answered from the provided context, say so explicitly rather than guessing.`;

// One-time cleanup of stale value from the abandoned Files-API attempt.
// /v1/files is CORS-blocked from browser-direct fetch, so any prior value is orphaned.
try { removeItem(LEGACY_FILE_ID_KEY); } catch { /* ignore */ }

// ---- module state ---------------------------------------------------------
let appState = null;            // reference to the live app state object
let provider = getProvider('anthropic');  // active provider; set for real in initChat
let messages = [];              // conversation history: array of {role, content}
let recentPrompts = [];         // reusable recent prompts (localStorage)
let savedResponses = [];        // explicitly-saved assistant responses (localStorage; survive chat clears)
let sendInFlight = false;       // serialize chat sends (multi-turn race guard)
let sendGeneration = 0;         // bumped on any state change; in-flight sends compare
let dom = {};                   // cached DOM nodes after initChat
let costAbortController = null;

// ---- localStorage helpers -------------------------------------------------
function loadRecentPrompts() {
  try { return JSON.parse(getItem(PROMPTS_STORAGE) || '[]'); }
  catch { return []; }
}
function saveRecentPrompts(h) { setItem(PROMPTS_STORAGE, JSON.stringify(h.slice(0, PROMPTS_CAP))); }

function loadMessages() {
  try { return JSON.parse(getItem(MESSAGES_STORAGE) || '[]'); }
  catch { return []; }
}
function saveMessages() {
  try { setItem(MESSAGES_STORAGE, JSON.stringify(messages)); }
  catch (err) { console.warn('Failed to persist chat history:', err); }
}

function renderRecentPrompts(sel, prompts) {
  const current = sel.value;
  sel.innerHTML = '<option value="">↻ Reuse a recent prompt…</option>';
  prompts.forEach((q, i) => {
    const label = q.length > 80 ? q.slice(0, 77) + '…' : q;
    sel.appendChild(new Option(label, String(i)));
  });
  sel.value = current;
}

// Saved responses are stored separately from the conversation (MESSAGES_STORAGE), so
// clearing the chat never removes them — they stay available in the dropdown.
function loadSavedResponses() {
  try { return JSON.parse(getItem(SAVED_STORAGE) || '[]'); }
  catch { return []; }
}
function saveSavedResponses() { setItem(SAVED_STORAGE, JSON.stringify(savedResponses.slice(0, SAVED_CAP))); }

function renderSavedResponses(sel, items) {
  const current = sel.value;
  sel.innerHTML = '<option value="">★ View a saved response…</option>';
  items.forEach((q, i) => {
    const oneLine = q.replace(/\s+/g, ' ').trim();
    const label = oneLine.length > 80 ? oneLine.slice(0, 77) + '…' : oneLine;
    sel.appendChild(new Option(label, String(i)));
  });
  sel.value = current;
}

function addSavedResponse(text) {
  if (!text) return;
  savedResponses = [text, ...savedResponses.filter(t => t !== text)].slice(0, SAVED_CAP);
  saveSavedResponses();
  renderSavedResponses(dom.savedSel, savedResponses);
}

// ---- dataset serializers --------------------------------------------------
function tsv(rows, cols) {
  if (!rows.length) return '(no data)';
  const header = cols.join('\t');
  const lines = rows.map(r =>
    cols.map(c => {
      const v = r[c];
      return (v === null || v === undefined) ? '' : String(v);
    }).join('\t')
  );
  return [header, ...lines].join('\n');
}

function serializeIncome(income, dateRange) {
  const rows = filterByMonthIso(income, dateRange)
    .sort((a, b) => a.month.localeCompare(b.month));
  return `## income (${rows.length} monthly rows, CHF)\n` + tsv(rows, [
    'month', 'pensum', 'wage', 'netIncome', 'bankBalance', 'expenses', 'profitLoss', 'balanceDiff',
  ]);
}

function serializeCategories(categories, dateRange, filters) {
  let rows = filterByMonthIso(categories, dateRange);
  // SubCategory doesn't exist on category-level rows, so only the category filter applies here.
  if (filters?.categories?.length) rows = rows.filter(r => filters.categories.includes(r.category));
  return `## categories (${rows.length} category-month rows, CHF)\n` + tsv(rows, [
    'month', 'category', 'expenses', 'pct', 'income', 'reason',
  ]);
}

// Aggregated payments: group by (Month, Category, SubCategory).
// Source (the paying account) is deliberately omitted — it isn't useful for the
// chat analysis and dropping it collapses more rows into each group.
// Sum Amount, count transactions. ~3-4x smaller than the raw per-transaction CSV,
// which keeps us under the 10K input-TPM limit on consecutive sends.
function buildPaymentsCsv(payments, dateRange, filters) {
  let filtered = filterByDateString(payments, dateRange);
  if (filters?.categories?.length) filtered = filtered.filter(p => filters.categories.includes(p.category));
  if (filters?.subCategories?.length) filtered = filtered.filter(p => filters.subCategories.includes(p.subCategory));
  const groups = new Map();
  for (const p of filtered) {
    const month = (p.date || '').slice(0, 7);
    if (!month || typeof p.amount !== 'number') continue; // Actual-only rows aren't spending
    const key = `${month}|${p.category}|${p.subCategory}`;
    const e = groups.get(key) || {
      month, category: p.category, subCategory: p.subCategory,
      amount: 0, count: 0,
    };
    e.amount += (p.amount || 0);
    e.count += 1;
    groups.set(key, e);
  }
  const rows = [...groups.values()].sort((a, b) =>
    a.month.localeCompare(b.month) ||
    a.category.localeCompare(b.category) ||
    a.subCategory.localeCompare(b.subCategory)
  );
  const header = 'Month,Category,SubCategory,Amount,Count';
  const esc = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map(r => [
    esc(r.month), esc(r.category), esc(r.subCategory),
    r.amount.toFixed(2), String(r.count),
  ].join(','));
  return { csv: [header, ...lines].join('\n'), rowCount: rows.length };
}

// ---- payload assembly -----------------------------------------------------
function buildSystemBlocks() {
  const blocks = [{ type: 'text', text: PERSONA }];
  const parts = [];
  if (appState.chatDatasets.income) {
    parts.push(serializeIncome(appState.income, appState.dateRange));
  }
  if (appState.chatDatasets.categories) {
    parts.push(serializeCategories(appState.categories, appState.dateRange, appState.filters));
  }
  if (appState.chatDatasets.payments) {
    const { csv, rowCount } = buildPaymentsCsv(appState.payments, appState.dateRange, appState.filters);
    parts.push(`## payments — monthly aggregate (${rowCount} rows, CSV: Month,Category,SubCategory,Amount,Count)\nAmount is the SUM of all transactions in that month for that (Category, SubCategory) combination. Count is the number of transactions in that group.\n\n${csv}`);
  }
  if (parts.length) {
    const f = appState.filters || {};
    const cats = f.categories || [];
    const subs = f.subCategories || [];
    const filterNote = (cats.length || subs.length)
      ? `, Filter: ${cats.length ? cats.join('+') : 'All'}${subs.length ? ' / ' + subs.join('+') : ''}`
      : '';
    parts.unshift(`# Financial data — Date Range: ${appState.dateRange.start} → ${appState.dateRange.end}${filterNote}`);
    blocks.push({
      type: 'text',
      text: parts.join('\n\n'),
      cache_control: { type: 'ephemeral' },
    });
  }
  return blocks;
}

// Single builder used by both real sends and count_tokens previews.
function buildPayload({ model, pendingQuestion }) {
  const newUserContent = [{ type: 'text', text: pendingQuestion }];
  const newMessages = [...messages, { role: 'user', content: newUserContent }];
  return {
    model,
    max_tokens: DEFAULT_MAX_TOKENS,
    system: buildSystemBlocks(),
    messages: newMessages,
  };
}

// ---- chat UI helpers ------------------------------------------------------
const MARKDOWN_HINT = /(^|\n)(#{1,6} |[-*] |\d+\. |> |```|\|.*\|)|(\*\*[^*]+\*\*)|(`[^`]+`)|(\[[^\]]+\]\([^)]+\))/;

function renderContent(el, role, text) {
  if (role === 'assistant' && typeof marked !== 'undefined' && MARKDOWN_HINT.test(text)) {
    el.classList.add('markdown');
    el.innerHTML = marked.parse(text, { breaks: true, gfm: true });
  } else {
    el.classList.remove('markdown');
    el.textContent = text;
  }
}

function appendTurn(role, content, meta = '') {
  const log = dom.log;
  const turn = document.createElement('div');
  turn.className = `chat-turn ${role}`;
  const rEl = document.createElement('div'); rEl.className = 'role'; rEl.textContent = role;
  const cEl = document.createElement('div'); cEl.className = 'content';
  renderContent(cEl, role, content);
  const mEl = document.createElement('div'); mEl.className = 'meta'; mEl.textContent = meta;
  turn.append(rEl, cEl, mEl);
  log.appendChild(turn);
  log.scrollTop = log.scrollHeight;
  return {
    el: turn,
    update(newRole, newContent, newMeta = '') {
      turn.className = `chat-turn ${newRole}`;
      rEl.textContent = newRole;
      renderContent(cEl, newRole, newContent);
      mEl.textContent = newMeta;
      log.scrollTop = log.scrollHeight;
    },
  };
}

// Buttons below a turn's content (Save, Fullscreen) live in a shared row so they're
// appended to the turn element — not the meta node — so a later update() (which
// rewrites meta text) won't remove them.
function getTurnActions(turnApi) {
  let actions = turnApi.el.querySelector('.turn-actions');
  if (!actions) {
    actions = document.createElement('div');
    actions.className = 'turn-actions';
    turnApi.el.appendChild(actions);
  }
  return actions;
}

// Add a "★ Save" button to an assistant turn so its response is kept permanently
// (survives clearing the chat).
function attachSaveButton(turnApi, text) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'turn-save';
  const already = savedResponses.includes(text);
  btn.textContent = already ? '✓ Saved' : '★ Save';
  btn.disabled = already;
  btn.title = 'Save this response — kept even if you clear the chat';
  btn.addEventListener('click', () => {
    addSavedResponse(text);
    btn.textContent = '✓ Saved';
    btn.disabled = true;
  });
  getTurnActions(turnApi).appendChild(btn);
}

// Long responses are hard to read in the small chat log on mobile — give them an
// expand-to-fullscreen affordance for easy, full-viewport scrolling.
const FULLSCREEN_TEXT_THRESHOLD = 400;
const EXPAND_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>';
const CLOSE_ICON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

let fullscreenDom = null; // lazily-built singleton reader modal

function ensureFullscreenModal() {
  if (fullscreenDom) return fullscreenDom;
  const modal = document.createElement('div');
  modal.className = 'fullscreen-modal';
  modal.setAttribute('hidden', '');
  modal.innerHTML = `
    <div class="fullscreen-header">
      <h2>Full response</h2>
      <button type="button" class="fullscreen-close" title="Close" aria-label="Close">${CLOSE_ICON_SVG}</button>
    </div>
    <div class="fullscreen-body"></div>
  `;
  document.body.appendChild(modal);
  const body = modal.querySelector('.fullscreen-body');
  const close = () => modal.setAttribute('hidden', '');
  modal.querySelector('.fullscreen-close').addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hasAttribute('hidden')) close();
  });
  fullscreenDom = { modal, body };
  return fullscreenDom;
}

function openFullscreen(text) {
  const { modal, body } = ensureFullscreenModal();
  renderContent(body, 'assistant', text);
  modal.removeAttribute('hidden');
  body.scrollTop = 0;
}

// Adds a fullscreen-expand icon to an assistant turn once its text passes
// FULLSCREEN_TEXT_THRESHOLD — short answers don't need it.
function attachFullscreenButton(turnApi, text) {
  if (!text || text.length < FULLSCREEN_TEXT_THRESHOLD) return;
  const actions = getTurnActions(turnApi);
  if (actions.querySelector('.turn-fullscreen')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'turn-fullscreen';
  btn.title = 'Open this response fullscreen for easier reading';
  btn.setAttribute('aria-label', 'Open this response fullscreen for easier reading');
  btn.innerHTML = `${EXPAND_ICON_SVG}<span>Fullscreen</span>`;
  btn.addEventListener('click', () => openFullscreen(text));
  actions.appendChild(btn);
}

function appendNotice(text) {
  const log = dom.log;
  const div = document.createElement('div');
  div.className = 'chat-turn assistant';
  div.style.opacity = '0.7';
  div.style.fontStyle = 'italic';
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

// ---- conversation control -------------------------------------------------
export function clearConversation(noticeText) {
  messages = [];
  saveMessages();
  sendGeneration++;  // invalidate any in-flight send
  if (dom.log) {
    dom.log.innerHTML = '';
    if (noticeText) appendNotice(noticeText);
  }
}

// Lightweight signal that the chat's context (Date Range, dataset selection) just
// changed underneath. Preserves history but invalidates any in-flight send and
// drops a one-liner in the log so the user sees why subsequent answers may differ.
export function noteContextChange(noticeText) {
  sendGeneration++;
  if (dom.log && noticeText) appendNotice(noticeText);
}

// ---- cost preview ---------------------------------------------------------
function formatUsd(n) {
  if (n < 0.0001) return `<$0.0001`;
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

// Context changed — just mark the estimate stale. The actual estimate is a
// count_tokens API call, which we run ONLY on demand (the "Estimate cost" button)
// to avoid hammering the rate limit on every keystroke / filter change.
export function recomputeCostPreview() {
  if (!dom.costPreview) return;
  const apiKey = (getItem(provider.keyStorageKey) || '').trim();
  dom.costPreview.classList.remove('estimating');
  dom.costPreview.textContent = apiKey
    ? 'Click “Estimate cost” to preview tokens & price.'
    : 'Set an API key to estimate cost.';
}

// On-demand cost estimate (count_tokens). Triggered by the "Estimate cost" button.
async function estimateCost() {
  if (!dom.costPreview) return;
  const apiKey = (getItem(provider.keyStorageKey) || '').trim();
  const model = getActiveModel();
  const question = dom.input.value.trim();

  if (!apiKey) {
    dom.costPreview.textContent = 'Set an API key to estimate cost.';
    return;
  }
  if (!appState) return;

  if (costAbortController) costAbortController.abort();
  costAbortController = new AbortController();

  dom.costPreview.classList.add('estimating');
  try {
    const payload = buildPayload({ model, pendingQuestion: question || '(empty)' });
    const { inputTokens, heuristic } = await provider.estimateInputTokens(payload, apiKey, costAbortController.signal);
    const price = provider.getInputPrice(model); // number | null
    const newTokens = Math.max(1, Math.round((question.length || 1) / 4));
    const cachedTokens = Math.max(0, inputTokens - newTokens);

    const tokenStr = `~<span class="cost-num">${inputTokens.toLocaleString()}</span> input tokens`;
    const suffix = `<span class="muted">(${model}${heuristic ? ', est.' : ''})</span>`;

    if (price == null) {
      dom.costPreview.innerHTML = `${tokenStr} · price unavailable ${suffix}`;
    } else if (provider.supportsCaching) {
      const firstCost = (cachedTokens * CACHE_WRITE_MULT + newTokens) * price / 1_000_000;
      const followUpCost = (cachedTokens * CACHE_READ_MULT + newTokens) * price / 1_000_000;
      const isFirstSend = messages.length === 0;
      const primaryLabel = isFirstSend ? 'next send' : 'follow-up';
      const primaryCost = isFirstSend ? firstCost : followUpCost;
      const otherLabel = isFirstSend ? 'cached follow-ups' : 'if first send';
      const otherCost = isFirstSend ? followUpCost : firstCost;
      dom.costPreview.innerHTML =
        `${tokenStr} · ${primaryLabel}: <span class="cost-num">${formatUsd(primaryCost)}</span> · ` +
        `${otherLabel}: ${formatUsd(otherCost)} ${suffix}`;
    } else {
      const flatCost = inputTokens * price / 1_000_000;
      dom.costPreview.innerHTML =
        `${tokenStr} · est. send: <span class="cost-num">${formatUsd(flatCost)}</span> ${suffix}`;
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    dom.costPreview.textContent = `Cost estimate unavailable: ${err.message}`;
  } finally {
    dom.costPreview.classList.remove('estimating');
  }
}

// ---- send ----------------------------------------------------------------
async function sendChat(question) {
  if (sendInFlight) {
    appendTurn('error', 'Previous request still in flight — wait for it to finish.');
    return;
  }
  const apiKey = (getItem(provider.keyStorageKey) || dom.keyInput.value || '').trim();
  if (!apiKey) {
    appendTurn('error', `Set a ${provider.label} API key first.`);
    return;
  }
  sendInFlight = true;
  const myGen = sendGeneration;
  const model = getActiveModel();

  appendTurn('user', question);
  recentPrompts = [question, ...recentPrompts.filter(q => q !== question)].slice(0, PROMPTS_CAP);
  saveRecentPrompts(recentPrompts);
  renderRecentPrompts(dom.historySel, recentPrompts);

  const pending = appendTurn('assistant', '…thinking');

  const payload = buildPayload({ model, pendingQuestion: question });

  try {
    const { url, headers, body } = provider.buildRequest(payload, apiKey);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      pending.update('error', `API error ${res.status}: ${errText}`);
      return;
    }

    const json = await res.json();
    const { text, usage } = provider.parseResponse(json);

    // Discard if state changed during the request (Date Range, dataset toggle, provider, clear).
    if (myGen !== sendGeneration) {
      pending.update('assistant', '(response discarded — state changed during request)');
      return;
    }

    // Commit the user message and the assistant response to history. Store assistant text as a
    // single Anthropic-style text block so both providers persist a uniform, re-sendable shape.
    messages = payload.messages;
    messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
    saveMessages();

    const usageMeta = [
      usage.inputTokens != null ? `in:${usage.inputTokens}` : null,
      usage.cacheWriteTokens ? `write:${usage.cacheWriteTokens}` : null,
      usage.cacheReadTokens ? `read:${usage.cacheReadTokens}` : null,
      usage.outputTokens != null ? `out:${usage.outputTokens}` : null,
      usage.cost != null ? `cost:${formatUsd(usage.cost)}` : null,
    ].filter(Boolean).join(' ');
    console.log('[chat] usage:', usage);
    pending.update('assistant', text || '(empty response)', usageMeta);
    if (text) {
      attachSaveButton(pending, text);
      attachFullscreenButton(pending, text);
    }
    recomputeCostPreview();
  } catch (err) {
    pending.update('error', `Request failed: ${err.message}`);
  } finally {
    sendInFlight = false;
  }
}

// Read the model the user actually wants to send: the free-text slug wins when present
// (OpenRouter only), otherwise the dropdown selection.
function getActiveModel() {
  if (provider.id === 'openrouter') {
    const slug = (dom.modelCustom?.value || '').trim();
    if (slug) return slug;
  }
  return dom.modelSelect.value;
}

// Rebuild the model dropdown from the active provider and restore its last-used model.
function populateModels() {
  const last = getItem(provider.modelStorageKey) || '';
  dom.modelSelect.innerHTML = '';
  provider.models.forEach(m => dom.modelSelect.appendChild(new Option(m.label, m.id)));
  if (last && provider.models.some(m => m.id === last)) dom.modelSelect.value = last;
  // Free-text slug override is OpenRouter-only.
  const isOR = provider.id === 'openrouter';
  dom.modelCustomLabel.hidden = !isOR;
  dom.modelCustom.value = isOR ? (getItem(MODEL_CUSTOM_STORAGE) || '') : '';
}

// Switch the active provider: swap the API key shown, repopulate models, persist choice.
function applyProvider(id) {
  provider = getProvider(id);
  setItem(PROVIDER_STORAGE, provider.id);
  const k = getItem(provider.keyStorageKey) || '';
  dom.keyInput.value = k;
  dom.keyInput.placeholder = `${provider.label} API Key`;
  dom.stateEl.textContent = k ? '✓ key saved locally' : '';
  populateModels();
}

// ---- initChat -------------------------------------------------------------
export function initChat(stateRef) {
  appState = stateRef;

  dom = {
    keyInput: document.getElementById('chat-key'),
    modelSelect: document.getElementById('chat-model'),
    saveBtn: document.getElementById('chat-save'),
    stateEl: document.getElementById('chat-key-state'),
    form: document.getElementById('chat-form'),
    input: document.getElementById('chat-input'),
    log: document.getElementById('chat-log'),
    historySel: document.getElementById('chat-history'),
    historyClearBtn: document.getElementById('chat-history-clear'),
    savedSel: document.getElementById('chat-saved'),
    savedClearBtn: document.getElementById('chat-saved-clear'),
    clearConvBtn: document.getElementById('chat-clear-conversation'),
    costPreview: document.getElementById('cost-preview'),
    costEstimateBtn: document.getElementById('cost-estimate-btn'),
    dsPayments: document.getElementById('ds-payments'),
    dsCategories: document.getElementById('ds-categories'),
    dsIncome: document.getElementById('ds-income'),
    providerSelect: document.getElementById('chat-provider'),
    modelCustom: document.getElementById('chat-model-custom'),
    modelCustomLabel: document.getElementById('chat-model-custom-label'),
  };

  provider = getProvider(getItem(PROVIDER_STORAGE) || 'anthropic');
  dom.providerSelect.value = provider.id;
  applyProvider(provider.id);  // populates key field, model dropdown, slug visibility

  // Restore the saved dataset selection (persists across sessions).
  try {
    const saved = JSON.parse(getItem('chat_datasets') || 'null');
    if (saved && typeof saved === 'object') {
      for (const k of ['payments', 'categories', 'income']) if (typeof saved[k] === 'boolean') appState.chatDatasets[k] = saved[k];
    }
  } catch { /* ignore corrupt value */ }
  // Reflect current state into dataset checkboxes (in case state was changed elsewhere).
  dom.dsPayments.checked = appState.chatDatasets.payments;
  dom.dsCategories.checked = appState.chatDatasets.categories;
  dom.dsIncome.checked = appState.chatDatasets.income;

  recentPrompts = loadRecentPrompts();
  renderRecentPrompts(dom.historySel, recentPrompts);
  savedResponses = loadSavedResponses();
  renderSavedResponses(dom.savedSel, savedResponses);

  // Restore persisted conversation. Re-render each turn into the log.
  messages = loadMessages();
  for (const m of messages) {
    const role = m.role;
    const text = Array.isArray(m.content)
      ? m.content.filter(c => c.type === 'text').map(c => c.text).join('\n')
      : String(m.content);
    if (text) {
      const turnApi = appendTurn(role, text);
      if (role === 'assistant') {
        attachSaveButton(turnApi, text);
        attachFullscreenButton(turnApi, text);
      }
    }
  }

  const persistKey = () => {
    const k = dom.keyInput.value.trim();
    if (k) setItem(provider.keyStorageKey, k); else removeItem(provider.keyStorageKey);
    dropShareHashIfOutdated(); // a #cfg= link with the old key must not stay in the URL
    dom.stateEl.textContent = k ? '✓ key saved locally' : 'key cleared';
    recomputeCostPreview();
  };

  dom.saveBtn.addEventListener('click', persistKey);
  dom.keyInput.addEventListener('blur', persistKey);
  dom.modelSelect.addEventListener('change', () => {
    setItem(provider.modelStorageKey, dom.modelSelect.value);
    recomputeCostPreview();
  });
  dom.modelCustom.addEventListener('input', () => {
    setItem(MODEL_CUSTOM_STORAGE, dom.modelCustom.value.trim());
    recomputeCostPreview();
  });
  dom.providerSelect.addEventListener('change', () => {
    applyProvider(dom.providerSelect.value);
    noteContextChange(`Provider changed to ${provider.label} — subsequent answers use ${getActiveModel()}.`);
    recomputeCostPreview();
  });

  dom.historySel.addEventListener('change', () => {
    const i = Number(dom.historySel.value);
    if (Number.isFinite(i) && recentPrompts[i] !== undefined) {
      dom.input.value = recentPrompts[i];
      dom.input.focus();
      recomputeCostPreview();
    }
    dom.historySel.value = '';
  });
  dom.historyClearBtn.addEventListener('click', () => {
    if (!confirm('Clear all stored chat prompts?')) return;
    recentPrompts = [];
    saveRecentPrompts(recentPrompts);
    renderRecentPrompts(dom.historySel, recentPrompts);
  });

  // Picking a saved response re-displays it in the log (it stays in the dropdown).
  dom.savedSel.addEventListener('change', () => {
    const i = Number(dom.savedSel.value);
    if (Number.isFinite(i) && savedResponses[i] !== undefined) {
      const turnApi = appendTurn('assistant', savedResponses[i], '★ saved response');
      attachFullscreenButton(turnApi, savedResponses[i]);
    }
    dom.savedSel.value = '';
  });
  dom.savedClearBtn.addEventListener('click', () => {
    if (!confirm('Delete all saved responses? This cannot be undone.')) return;
    savedResponses = [];
    saveSavedResponses();
    renderSavedResponses(dom.savedSel, savedResponses);
  });

  dom.clearConvBtn.addEventListener('click', () => {
    clearConversation('Conversation cleared.');
    recomputeCostPreview();
  });

  // Dataset selector — preserves chat history; just signals the model that subsequent
  // answers will reference a different data slice.
  const onDatasetToggle = (key) => {
    appState.chatDatasets[key] = ({ payments: dom.dsPayments.checked, categories: dom.dsCategories.checked, income: dom.dsIncome.checked })[key];
    setItem('chat_datasets', JSON.stringify(appState.chatDatasets));
    noteContextChange('Datasets changed — subsequent answers reflect the new selection.');
    recomputeCostPreview();
  };
  dom.dsPayments.addEventListener('change', () => onDatasetToggle('payments'));
  dom.dsCategories.addEventListener('change', () => onDatasetToggle('categories'));
  dom.dsIncome.addEventListener('change', () => onDatasetToggle('income'));

  if (dom.costEstimateBtn) dom.costEstimateBtn.addEventListener('click', () => estimateCost());

  dom.input.addEventListener('input', () => recomputeCostPreview());
  dom.input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      dom.form.requestSubmit();
    }
  });

  dom.form.addEventListener('submit', async e => {
    e.preventDefault();
    const question = dom.input.value.trim();
    if (!question) return;
    dom.input.value = '';
    await sendChat(question);
  });

  // Initial estimate render.
  recomputeCostPreview();
}
