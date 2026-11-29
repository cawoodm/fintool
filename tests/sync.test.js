import { describe, it, expect, vi, beforeEach } from 'vitest';
import { syncOnce } from '../js/sync.js';
import { getItem, setItem } from '../js/storage.js';
import { addToOutbox, clearOutbox, pendingCount, recomputeLocalCategories } from '../js/outbox.js';

const HEAD = {
  income: 'Month,Pensum,Wage,Net Income,Bank Balance,Expenses,Profit/loss,Balance Diff',
  categories: 'Month,Category,Expenses,%,Income,Diff/Reason',
  payments: 'Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual',
};
const files = {
  'income.csv': HEAD.income + '\r\n01.01.2026,,,1,2,3,,\r\n',
  'categories.csv': HEAD.categories + '\r\n2026-01,Food,10,1,,\r\n',
  'payments.csv': '﻿' + HEAD.payments + '\r\nCC,01.01.2026,Shop,10,Food,,,,\r\n',
};

// Fake GitHub: folder listing returns per-file SHAs; raw fetch returns text (BOM stripped, like fetch().text()).
function fakeGithub(remote) {
  const calls = [];
  const fetchMock = vi.fn(async (url) => {
    calls.push(url);
    const json = body => ({ ok: true, status: 200, statusText: '', headers: new Headers(), text: async () => JSON.stringify(body) });
    const m = url.match(/contents\/(.*?)\?/);
    const path = decodeURIComponent(m[1]);
    if (path === 'fintool/data') return json(Object.keys(remote).map(n => ({ name: n, type: 'file', sha: remote[n].sha })).concat([{ name: 'README.md', type: 'file', sha: 'x' }]));
    const name = path.split('/').pop();
    return { ok: true, status: 200, statusText: '', headers: new Headers(), text: async () => remote[name].text.replace(/^﻿/, '') };
  });
  return { fetchMock, calls };
}

describe('syncOnce', () => {
  beforeEach(() => {
    localStorage.clear();
    setItem('github_url', 'https://github.com/o/r/tree/main/fintool/data');
    setItem('github_pat', 'tok');
    for (const [k, v] of Object.entries(files)) setItem(k, v);
  });

  it('does nothing without a configured folder', async () => {
    localStorage.clear();
    expect(await syncOnce()).toMatchObject({ changed: [], skipped: expect.any(String) });
  });

  it('first run downloads, finds identical content (BOM ignored) and applies nothing', async () => {
    const remote = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { sha: k + '1', text: v }]));
    const gh = fakeGithub(remote); vi.stubGlobal('fetch', gh.fetchMock);
    expect((await syncOnce()).changed).toEqual([]);
    expect(getItem('payments.csv')).toBe(files['payments.csv']); // untouched
  });

  it('afterwards costs one request per check while nothing changes', async () => {
    const remote = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { sha: k + '1', text: v }]));
    const gh = fakeGithub(remote); vi.stubGlobal('fetch', gh.fetchMock);
    await syncOnce();
    const before = gh.calls.length;
    await syncOnce();
    expect(gh.calls.length - before).toBe(1);
  });

  it('pulls only the file that changed on GitHub', async () => {
    const remote = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { sha: k + '1', text: v }]));
    const gh = fakeGithub(remote); vi.stubGlobal('fetch', gh.fetchMock);
    await syncOnce();
    remote['payments.csv'] = { sha: 'p2', text: files['payments.csv'] + 'SGKB,02.01.2026,New row,5,Food,,,,\r\n' };
    const r = await syncOnce();
    expect(r.changed).toEqual(['payments']);
    expect(getItem('payments.csv')).toContain('New row');
    expect(gh.calls.filter(u => /income|categories/.test(u)).length).toBe(2); // only fetched on the first run
  });

  it('refuses a file with the wrong columns and keeps local data', async () => {
    const remote = { 'payments.csv': { sha: 'bad', text: 'Foo,Bar\r\n1,2\r\n' } };
    vi.stubGlobal('fetch', fakeGithub(remote).fetchMock);
    await expect(syncOnce()).rejects.toThrow(/expected columns/);
    expect(getItem('payments.csv')).toBe(files['payments.csv']);
  });

  it('reports a rejected token as an auth error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, statusText: '', headers: new Headers(), text: async () => '{"message":"Bad credentials"}' })));
    await expect(syncOnce()).rejects.toMatchObject({ kind: 'auth' });
  });

  it('keeps unpushed local changes (outbox) on top of a pulled payments.csv', async () => {
    const remote = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { sha: k + '1', text: v }]));
    vi.stubGlobal('fetch', fakeGithub(remote).fetchMock);
    await syncOnce();
    addToOutbox({ kind: 'append', records: [{ Source: 'CC', Date: '03.01.2026', Text: 'Local only', Amount: '7.00', Category: 'Food', SubCategory: '', Notes: '', Balance: '', Actual: '' }], months: ['2026-01'] });
    remote['payments.csv'] = { sha: 'p2', text: files['payments.csv'] + 'SGKB,02.01.2026,New row,5,Food,,,,\r\n' };
    const r = await syncOnce();
    expect(r.changed).toContain('payments');
    const local = getItem('payments.csv');
    expect(local).toContain('New row');
    expect(local).toContain('Local only');
    expect(local.indexOf('New row')).toBeLessThan(local.indexOf('Local only'));
    expect(pendingCount()).toBe(1);
    clearOutbox();
  });
});

describe('syncOnce repairs a replaced local copy', () => {
  beforeEach(() => {
    localStorage.clear();
    setItem('github_url', 'https://github.com/o/r/tree/main/fintool/data');
    setItem('github_pat', 'tok');
    for (const [k, v] of Object.entries(files)) setItem(k, v);
  });

  it('re-downloads payments.csv when the local copy was replaced (e.g. demo data), though GitHub is unchanged', async () => {
    const remote = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { sha: k + '1', text: v }]));
    const gh = fakeGithub(remote); vi.stubGlobal('fetch', gh.fetchMock);
    await syncOnce();
    setItem('payments.csv', HEAD.payments + '\r\nCC,01.01.2026,Demo row,1,Food,,,,\r\n'); // replaced locally
    const n = gh.calls.length;
    const r = await syncOnce();
    expect(r.changed).toEqual(['payments']);
    expect(getItem('payments.csv').replace(/^\uFEFF/, '')).toBe(files['payments.csv'].replace(/^\uFEFF/, ''));
    expect(gh.calls.length - n).toBe(2); // listing + payments.csv only
    // …and then it's quiet again
    const m = gh.calls.length;
    expect((await syncOnce()).changed).toEqual([]);
    expect(gh.calls.length - m).toBe(1);
  });

  it('a local-only save (outbox) does not cause churn', async () => {
    const remote = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { sha: k + '1', text: v }]));
    vi.stubGlobal('fetch', fakeGithub(remote).fetchMock);
    await syncOnce();
    const op = { kind: 'append', records: [{ Source: 'CC', Date: '03.01.2026', Text: 'Local only', Amount: '7', Category: 'Food', SubCategory: '', Notes: '', Balance: '', Actual: '' }], months: ['2026-01'] };
    addToOutbox(op);
    setItem('payments.csv', getItem('payments.csv') + 'CC,03.01.2026,Local only,7,Food,,,,\r\n');
    recomputeLocalCategories(getItem('payments.csv'), ['2026-01']); // as the app does on a local save
    expect((await syncOnce()).changed).toEqual([]); // re-checked, same result
    expect(getItem('payments.csv')).toContain('Local only');
    expect((await syncOnce()).changed).toEqual([]);
    clearOutbox();
  });
});
