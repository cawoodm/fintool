// Edit / delete a single payment from the Payments table (pencil / trash on the selected row).
//
// The change is applied to the local payments.csv straight away (categories are calculated
// for the affected months) and, with a GitHub folder configured, queued in the outbox as an
// `edit` operation. With "Push to GitHub" checked the outbox is pushed at once (this change
// plus anything queued before it, in order); unchecked it waits for the header sync button.

import { getItem, setItem } from './storage.js';
import { applyPaymentEdits } from './recategorize.js';
import { addToOutbox, pushOutbox, pendingCount } from './outbox.js';
import { validateRow } from './paymentrows.js';

let modal = null;

const h = (tag, props = {}, ...children) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...children.filter(c => c != null));
  return e;
};

const fmtAmount = n => (n === null || n === undefined || n === '' ? '' : Number.isFinite(Number(n)) ? Number(n).toFixed(2) : '');
const euDate = iso => (iso ? iso.split('-').reverse().join('.') : '');

// payment: a row of state.payments. categories: Map(category → Set(subcategories)).
// mode: 'edit' | 'delete'. onSaved(message) runs after the local data changed.
export function openPaymentEditor({ payment, mode = 'edit', categories = new Map(), sources = [], onSaved = () => {} }) {
  modal?.remove();
  const del = mode === 'delete';
  const hasGithub = !!getItem('github_url');
  const v = {
    source: payment.source || '',
    date: payment.date || '',
    text: payment.text || '',
    amount: fmtAmount(payment.amount),
    actual: fmtAmount(payment.actual),
    category: payment.category === 'Unclassified' ? '' : (payment.category || ''),
    subcategory: payment.subCategory || '',
    notes: payment.notes || '',
  };

  const status = h('div', { className: 'cc-status', role: 'status', 'aria-live': 'polite' });
  const list = (id, values) => h('datalist', { id }, ...[...values].sort((a, b) => a.localeCompare(b)).map(x => h('option', { value: x })));
  const subList = list('pe-subs', categories.get(v.category) || []);
  const field = (key, label, props = {}) => h('label', { className: `cc-field pe-${key}` }, label,
    h('input', { value: v[key], autocomplete: 'off', ...props,
      oninput: e => {
        v[key] = e.target.value;
        if (key === 'category') subList.replaceChildren(...[...(categories.get(v.category.trim()) || [])].sort().map(x => h('option', { value: x })));
      } }));

  const push = h('input', { type: 'checkbox', checked: hasGithub && !!getItem('github_pat'), disabled: !hasGithub });
  const saveBtn = h('button', { type: 'button', className: del ? 'btn-primary btn-danger' : 'btn-primary', textContent: del ? 'Delete' : 'Save' });
  const close = () => { modal?.remove(); modal = null; };

  const body = del
    ? h('div', { className: 'pe-summary' },
        h('div', { className: 'pe-sum-text', textContent: payment.text }),
        h('div', { className: 'pe-sum-meta', textContent: `${euDate(payment.date)} · ${payment.source || '—'} · CHF ${fmtAmount(payment.amount) || '—'}${typeof payment.actual === 'number' ? ` (actual ${fmtAmount(payment.actual)})` : ''} · ${payment.category || 'Unclassified'}${payment.subCategory ? ` / ${payment.subCategory}` : ''}` }))
    : h('div', { className: 'pe-grid' },
        field('date', 'Date', { type: 'date', required: true }),
        field('source', 'Source', { list: 'pe-sources' }),
        field('text', 'Text', { required: true }),
        field('amount', 'Amount', { inputMode: 'decimal' }),
        field('actual', 'Actual', { inputMode: 'decimal', placeholder: 'optional — instead of Amount for Salary, Transfer …' }),
        field('category', 'Category', { list: 'pe-cats', placeholder: 'Unclassified' }),
        field('subcategory', 'SubCategory', { list: 'pe-subs' }),
        field('notes', 'Notes', { placeholder: 'optional' }));

  saveBtn.addEventListener('click', async () => {
    let values = null;
    if (!del) {
      values = { ...v, source: v.source.trim(), text: v.text.trim(), amount: String(v.amount).trim().replace(/['’\s]/g, ''), actual: String(v.actual).trim().replace(/['’\s]/g, ''), category: v.category.trim(), subcategory: v.subcategory.trim(), notes: v.notes.trim() };
      const errs = validateRow(values);
      if (errs.length) { status.className = 'cc-status err'; status.textContent = `Please fix: ${errs.join(', ')}.`; return; }
    }
    const change = { payment: JSON.parse(JSON.stringify(payment)), values };
    let local;
    try {
      local = applyPaymentEdits(getItem('payments.csv') || '', [change]);
    } catch (e) {
      status.className = 'cc-status err'; status.textContent = e.message; return;
    }
    if (!local.applied) { status.className = 'cc-status err'; status.textContent = 'This payment was not found in payments.csv (changed in the meantime?) — reload and try again.'; return; }
    setItem('payments.csv', local.text);
    let msg = del ? 'Payment deleted' : 'Payment updated';
    if (hasGithub) {
      addToOutbox({ kind: 'edit', changes: [change], months: local.months, label: `${del ? 'Delete' : 'Edit'} payment ${euDate(payment.date)} ${payment.text}`.slice(0, 120) });
      if (push.checked) {
        saveBtn.disabled = true;
        status.className = 'cc-status';
        status.textContent = 'Pushing to GitHub…';
        try {
          const n = pendingCount();
          const res = await pushOutbox();
          msg += ` and pushed to GitHub${n > 1 ? ` (with ${n - 1} other queued change${n === 2 ? '' : 's'})` : ''}`;
          if (res.missing.length) msg += ` — ⚠ ${res.missing.length} change${res.missing.length === 1 ? '' : 's'} didn't match GitHub's payments.csv and ${res.missing.length === 1 ? 'was' : 'were'} skipped`;
          if (res.catNote) msg += ` — ⚠ ${res.catNote}`;
        } catch (e) {
          msg += ` in this browser — ⚠ push failed (${String(e.message).split('\n')[0]}); it's queued, push with the sync button`;
        }
      } else {
        msg += ' in this browser — push with the sync button in the header';
      }
    }
    close();
    onSaved(msg);
  });

  modal = h('div', { className: 'import-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': del ? 'Delete payment' : 'Edit payment',
    onkeydown: e => { if (e.key === 'Escape') close(); } },
    h('div', { className: 'import-backdrop', onclick: close }),
    h('div', { className: 'import-dialog pe-dialog' },
      h('div', { className: 'import-header' },
        h('h2', { textContent: del ? 'Delete payment?' : 'Edit payment' }),
        h('button', { type: 'button', className: 'import-close', title: 'Close', 'aria-label': 'Close', textContent: '✕', onclick: close })),
      body,
      list('pe-sources', new Set(sources)),
      list('pe-cats', categories.keys()),
      subList,
      status,
      h('div', { className: 'pe-actions' },
        h('label', { className: 'cc-push', title: hasGithub ? 'Unchecked: change this browser only — push later with the sync button in the header' : 'No GitHub folder configured — changes stay in this browser' }, push, 'Push to GitHub'),
        h('button', { type: 'button', className: 'btn-ghost', textContent: 'Cancel', onclick: close }),
        saveBtn)));
  document.body.append(modal);
  (modal.querySelector('.pe-text input') || saveBtn).focus();
}
