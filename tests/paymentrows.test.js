import { describe, it, expect, vi } from 'vitest';
import {
  PAYMENT_COLUMNS, parsePayments, appendToCsvText, toPaymentRecord, validateRow,
  indexPayments, findDuplicates, euToIso, isoToEu, utf8ToBase64, base64ToUtf8,
} from '../js/paymentrows.js';
import { appendPayments, paymentsPath } from '../js/github.js';

const HEADER = '﻿' + PAYMENT_COLUMNS.join(',');
const FILE = [
  HEADER,
  'CC,01.11.2026,REPSOL E1587 7570-221 GRAN PRT,6.21,Holiday,Food,,,',
  'SPARK,02.11.2026,"Überweisung, online ""x""",500,Extra,Gifts,,,',
  'SGKB,03.11.2026,Salary,,Transfer,,,18788.82,330',
].join('\r\n') + '\r\n';

const row = (o = {}) => ({ date: '2026-11-27', text: 'Shop', amount: '10.00', category: 'Food', subcategory: '', notes: '', ...o });

describe('payments.csv rows', () => {
  it('converts a review row to the payments format', () => {
    expect(toPaymentRecord(row({ amount: '16.90', text: ' Coop  Pronto ', notes: 'Arnegg, CH' }), 'CC')).toEqual({
      Source: 'CC', Date: '27.11.2026', Text: 'Coop Pronto', Amount: '16.9', Category: 'Food',
      SubCategory: '', Notes: 'Arnegg, CH', Balance: '', Actual: '',
    });
  });

  it('appends without touching existing bytes (BOM, CRLF, quoting)', () => {
    const recs = [toPaymentRecord(row({ text: 'Café "Zürich", AG', notes: 'EUR 16.87' }), 'CC')];
    const { text } = appendToCsvText(FILE, recs);
    expect(text.startsWith(FILE)).toBe(true);
    expect(text.slice(FILE.length)).toBe('CC,27.11.2026,"Café ""Zürich"", AG",10,Food,,EUR 16.87,,\r\n');
    const parsed = parsePayments(text);
    expect(parsed).toHaveLength(4);
    expect(parsed[3].Text).toBe('Café "Zürich", AG');
    expect(parsed[1].Text).toBe('Überweisung, online "x"');
  });

  it('adds a missing final newline before appending', () => {
    const { text } = appendToCsvText(FILE.trimEnd(), [toPaymentRecord(row(), 'CC')]);
    expect(text.split('\r\n').at(-2)).toBe('CC,27.11.2026,Shop,10,Food,,,,');
  });

  it('rejects a different header', () => {
    expect(() => parsePayments('Date,Text,Amount\r\n')).toThrow(/unexpected header/);
  });

  it('validates rows; category is optional', () => {
    expect(validateRow(row(), { period: '2026-11' })).toEqual([]);
    expect(validateRow(row({ category: '' }))).toEqual([]);
    expect(toPaymentRecord(row({ category: '' }), 'CC').Category).toBe('');
    expect(validateRow(row({ date: '2026-10-31' }), { period: '2026-11' })).toContain('date outside 2026-11');
    expect(validateRow(row({ amount: '5,40' })).length).toBe(1);
    expect(validateRow(row({ text: '' })).length).toBe(1);
  });

  it('converts dates', () => {
    expect(euToIso('1.2.2026')).toBe('2026-02-01');
    expect(isoToEu('2026-02-01')).toBe('01.02.2026');
  });

  it('flags duplicates on date + amount only', () => {
    const idx = indexPayments(parsePayments(FILE));
    const d = findDuplicates([
      row({ date: '2026-11-01', amount: '6.21', text: 'Something else' }),
      row({ date: '2026-11-02', amount: '500' }),
      row({ date: '2026-11-01', amount: '6.20' }),
      row({ date: '2026-11-05', amount: '1.00' }),
      row({ date: '2026-11-05', amount: '1' }),
    ], idx);
    expect(d.map(x => x.existing.length)).toEqual([1, 1, 0, 0, 0]);
    expect(d[4].batch).toEqual([3]);
  });

  it('base64 round-trips UTF-8', () => {
    expect(base64ToUtf8(utf8ToBase64(FILE))).toBe(FILE);
  });
});

// --- fake GitHub Contents API --------------------------------------------

function fakeGithub(text) {
  let file = { text, sha: 'sha0' };
  let n = 0;
  const hooks = { beforePut: null, losePutResponse: false };
  const res = (status, body) => ({ ok: status < 300, status, statusText: '', headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) });
  const fetchMock = vi.fn(async (url, init = {}) => {
    if (init.method === 'PUT') {
      if (hooks.beforePut) { const h = hooks.beforePut; hooks.beforePut = null; h(); }
      const body = JSON.parse(init.body);
      if (body.sha !== file.sha) return res(409, { message: 'sha does not match' });
      file = { text: base64ToUtf8(body.content), sha: `sha${++n}` };
      if (hooks.losePutResponse) { hooks.losePutResponse = false; throw new TypeError('Failed to fetch'); }
      return res(200, { commit: { html_url: `https://github.com/o/r/commit/${file.sha}` } });
    }
    return res(200, { type: 'file', encoding: 'base64', sha: file.sha, size: file.text.length, content: utf8ToBase64(file.text) });
  });
  return { fetchMock, hooks, get text() { return file.text; }, set text(t) { file = { text: t, sha: `ext${++n}` }; } };
}

describe('appendPayments', () => {
  const loc = { owner: 'o', repo: 'r', branch: 'main', path: 'fintool/data' };
  const rec = r => toPaymentRecord(r, 'CC');

  it('targets payments.csv in the data folder and appends', async () => {
    expect(paymentsPath(loc)).toBe('fintool/data/payments.csv');
    const gh = fakeGithub(FILE);
    vi.stubGlobal('fetch', gh.fetchMock);
    const r = await appendPayments(loc, 'tok', [rec(row())], { rows: [row()], reviewedCount: 3 });
    expect(r.text).toBe(gh.text);
    expect(gh.text).toBe(FILE + 'CC,27.11.2026,Shop,10,Food,,,,\r\n');
    expect(r.commitUrl).toContain('/commit/');
    const put = gh.fetchMock.mock.calls.find(c => c[1]?.method === 'PUT');
    expect(put[0]).toContain('/contents/fintool/data/payments.csv');
    expect(put[1].headers.Authorization).toBe('Bearer tok');
  });

  it('keeps rows written concurrently (stale SHA → refetch & re-append)', async () => {
    const gh = fakeGithub(FILE);
    vi.stubGlobal('fetch', gh.fetchMock);
    gh.hooks.beforePut = () => { gh.text = FILE + 'SGKB,04.11.2026,Other,99,Food,,,,\r\n'; };
    await appendPayments(loc, 'tok', [rec(row())], { rows: [row()], reviewedCount: 3 });
    expect(parsePayments(gh.text).map(p => p.Text)).toEqual(['REPSOL E1587 7570-221 GRAN PRT', 'Überweisung, online "x"', 'Salary', 'Other', 'Shop']);
  });

  it('stops for review when a concurrent write added a date+amount match', async () => {
    const gh = fakeGithub(FILE);
    vi.stubGlobal('fetch', gh.fetchMock);
    gh.hooks.beforePut = () => { gh.text = FILE + 'CC,27.11.2026,Shop twin,10,Food,,,,\r\n'; };
    await expect(appendPayments(loc, 'tok', [rec(row())], { rows: [row()], reviewedCount: 3 }))
      .rejects.toMatchObject({ kind: 'review' });
  });

  it('does not append twice after a lost response', async () => {
    const gh = fakeGithub(FILE);
    vi.stubGlobal('fetch', gh.fetchMock);
    gh.hooks.losePutResponse = true;
    await appendPayments(loc, 'tok', [rec(row())], { rows: [row()], reviewedCount: 3 });
    expect(parsePayments(gh.text)).toHaveLength(4);
  });

  it('surfaces auth errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, statusText: '', headers: new Headers(), text: async () => '{"message":"Bad credentials"}' })));
    await expect(appendPayments(loc, 'bad', [rec(row())])).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('GitHub error details', () => {
  it('formats message, errors[] and docs link', async () => {
    const { githubErrorDetail } = await import('../js/github.js');
    expect(githubErrorDetail(401, 'Unauthorized', JSON.stringify({ message: 'Bad credentials', documentation_url: 'https://docs.github.com/rest' })))
      .toBe('GitHub said: 401 Unauthorized — Bad credentials (docs: https://docs.github.com/rest)');
    expect(githubErrorDetail(422, '', JSON.stringify({ message: 'Invalid request.', errors: [{ resource: 'Commit', field: 'sha', code: 'invalid' }, 'Branch is protected'] })))
      .toBe('GitHub said: 422 — Invalid request.; Commit sha invalid; Branch is protected');
    expect(githubErrorDetail(502, 'Bad Gateway', '<html>  upstream\n down </html>')).toBe('GitHub said: 502 Bad Gateway — <html> upstream down </html>');
    expect(githubErrorDetail(500, '', '')).toBe('GitHub said: 500');
  });

  const resp = (status, body, headers = {}) => ({ ok: false, status, statusText: '', headers: new Headers(headers), text: async () => body, json: async () => JSON.parse(body) });

  it('shows the body message on write failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => resp(403, JSON.stringify({ message: 'Resource not accessible by personal access token' }))));
    const { appendPayments } = await import('../js/github.js');
    const loc = { owner: 'o', repo: 'r', branch: 'main', path: '' };
    await expect(appendPayments(loc, 'tok', [])).rejects.toThrow(/Permission denied[\s\S]*Resource not accessible by personal access token/);
  });

  it('shows the body message on CSV import failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => resp(401, JSON.stringify({ message: 'Bad credentials' }))));
    const { fetchGithubCsvs } = await import('../js/github.js');
    await expect(fetchGithubCsvs('https://github.com/o/r/tree/main/d', 'tok')).rejects.toThrow(/invalid, revoked or expired\.\nToken sent: github_pat_?…?[\s\S]*GitHub said: 401 — Bad credentials|invalid, revoked or expired\.\nToken sent: \d+ chars\nGitHub said: 401 — Bad credentials/);
  });
});

describe('token diagnostics', () => {
  it('cleans invisible characters and fingerprints tokens', async () => {
    const { cleanToken, tokenFingerprint } = await import('../js/github.js');
    expect(cleanToken(' github_pat_ABC​\n')).toBe('github_pat_ABC');
    expect(tokenFingerprint('github_pat_11AADZZEQ00U8voKS1GrBd_xyz_hlYm')).toBe('github_pat_11AA…hlYm (42 chars)');
    expect(tokenFingerprint('')).toBe('(no token)');
  });

  it('includes the token fingerprint on 401 and sends the cleaned token', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 401, statusText: '', headers: new Headers(), text: async () => '{"message":"Bad credentials"}' }));
    vi.stubGlobal('fetch', f);
    const { appendPayments } = await import('../js/github.js');
    await expect(appendPayments({ owner: 'o', repo: 'r', branch: 'main', path: '' }, 'github_pat_1234567890ABCDEFGHIJ​ ', []))
      .rejects.toThrow(/Token sent: github_pat_1234…GHIJ \(31 chars\)/);
    expect(f.mock.calls[0][1].headers.Authorization).toBe('Bearer github_pat_1234567890ABCDEFGHIJ');
  });

  it('testToken reports access, write permission and file readability', async () => {
    vi.stubGlobal('fetch', vi.fn(async url => ({
      ok: true, status: 200, statusText: '', headers: new Headers(),
      text: async () => JSON.stringify(/contents/.test(url) ? { type: 'file' } : { private: true, permissions: { push: true } }),
    })));
    const { testToken } = await import('../js/github.js');
    const r = await testToken('https://github.com/o/r/tree/main/fintool/data', 'github_pat_1234567890ABCDEFGHIJ');
    expect(r).toMatch(/✓ GitHub accepts the token for o\/r \(private repo\)/);
    expect(r).toMatch(/✓ Write access/);
    expect(r).toMatch(/✓ Can read fintool\/data\/payments.csv on main/);
  });
});

describe('rejected token memory', () => {
  it('remembers a 401 token and forgets it after a success', async () => {
    const { isRejectedToken, appendPayments } = await import('../js/github.js');
    const loc = { owner: 'o', repo: 'r', branch: 'main', path: '' };
    const bad = 'github_pat_DEADDEADDEADDEADDEAD';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, statusText: '', headers: new Headers(), text: async () => '{}' })));
    await expect(appendPayments(loc, bad, [])).rejects.toBeTruthy();
    expect(isRejectedToken(bad)).toBe(true);
    expect(isRejectedToken('github_pat_OTHEROTHEROTHEROTHER')).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, statusText: '', headers: new Headers(), text: async () => JSON.stringify({ type: 'file', encoding: 'base64', sha: 's', size: 1, content: btoa('Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\n') }) })));
    await appendPayments(loc, bad, []).catch(() => {});
    expect(isRejectedToken(bad)).toBe(false);
  });
});

describe('Actual instead of Amount', () => {
  it('a row needs an Amount or an Actual; Actual is written to its column', async () => {
    const { validateRow, toPaymentRecord, serializeRecord } = await import('../js/paymentrows.js');
    const base = { date: '2026-11-25', text: 'Salary ACME', category: 'Salary', subcategory: '', notes: '' };
    expect(validateRow({ ...base, amount: '', actual: '' })).toEqual(['amount or actual required']);
    expect(validateRow({ ...base, amount: '', actual: '-6500.50' })).toEqual([]);
    expect(validateRow({ ...base, amount: '', actual: 'x' })).toEqual(['actual must be like 12.50']);
    expect(serializeRecord(toPaymentRecord({ ...base, amount: '', actual: '-6500.50' }, 'SGKB'))).toBe('SGKB,25.11.2026,Salary ACME,,Salary,,,,-6500.5');
    expect(serializeRecord(toPaymentRecord({ ...base, amount: '12.5', actual: '' }, 'CC'))).toBe('CC,25.11.2026,Salary ACME,12.5,Salary,,,,');
  });
});
