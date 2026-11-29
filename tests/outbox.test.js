import { describe, it, expect, vi, beforeEach } from 'vitest';
import { replayOutbox, addToOutbox, getOutbox, pendingCount, outboxMonths, pushOutbox } from '../js/outbox.js';
import { getItem, setItem } from '../js/storage.js';

const HEAD = 'Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual';
const PAY = '﻿' + HEAD + '\r\nCC,01.01.2026,Shop,10,Food,,,,\r\nCC,02.01.2026,Cafe,4.5,,,,,\r\n';
const rec = (Date, Text, Amount) => ({ Source: 'CC', Date, Text, Amount, Category: 'Food', SubCategory: 'Out', Notes: '', Balance: '', Actual: '' });

describe('outbox', () => {
  beforeEach(() => localStorage.clear());

  it('replays appends and recategorizations in order, keeping BOM/CRLF', () => {
    // Shape of parsers.loadPayments rows (what Recategorize works with).
    const cafe = { source: 'CC', date: '2026-01-02', text: 'Cafe', amount: 4.5, category: 'Unclassified', subCategory: '' };
    const ops = [
      { kind: 'append', records: [rec('05.01.2026', 'Bakery', '3.20')], months: ['2026-01'] },
      { kind: 'recat', changes: [{ payment: cafe, category: 'Food', subcategory: 'Out' }], months: ['2026-01'] },
    ];
    const { text, missing } = replayOutbox(PAY, JSON.parse(JSON.stringify(ops))); // survives storage
    expect(missing).toEqual([]);
    expect(text.startsWith('﻿')).toBe(true);
    expect(text).toBe('﻿' + HEAD + '\r\nCC,01.01.2026,Shop,10,Food,,,,\r\nCC,02.01.2026,Cafe,4.5,Food,Out,,,\r\nCC,05.01.2026,Bakery,3.20,Food,Out,,,\r\n');
  });

  it('counts pending payments and months', () => {
    addToOutbox({ kind: 'append', records: [rec('05.01.2026', 'A', '1'), rec('06.02.2026', 'B', '2')], months: ['2026-01', '2026-02'] });
    addToOutbox({ kind: 'recat', changes: [{ payment: {}, category: 'X' }], months: ['2026-01'] });
    expect(getOutbox()).toHaveLength(2);
    expect(pendingCount()).toBe(3);
    expect(outboxMonths()).toEqual(['2026-01', '2026-02']);
  });

  it('push replays on the latest GitHub file in one commit and clears the outbox', async () => {
    setItem('github_url', 'https://github.com/o/r/tree/main/d');
    setItem('github_pat', 'tok');
    addToOutbox({ kind: 'append', records: [rec('05.01.2026', 'Bakery', '3.20')], months: [] });
    let remote = PAY + 'SGKB,04.01.2026,From elsewhere,1,Food,,,,\r\n';
    const puts = [];
    const res = (body, status = 200) => ({ ok: status < 300, status, statusText: '', headers: new Headers(), text: async () => JSON.stringify(body) });
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      if (/\/repos\/o\/r$/.test(url)) return res({ private: true, permissions: { push: true } });
      if (opts.method === 'PUT') { const b = JSON.parse(opts.body); remote = new TextDecoder('utf-8', { ignoreBOM: true }).decode(Uint8Array.from(atob(b.content), c => c.charCodeAt(0))); puts.push(b.message); return res({ commit: {} }); }
      const bytes = new TextEncoder().encode(remote);
      return res({ type: 'file', encoding: 'base64', sha: 's', size: bytes.length, content: btoa(String.fromCharCode(...bytes)) });
    }));
    const r = await pushOutbox();
    expect(r.pushed).toBe(1);
    expect(puts).toHaveLength(1);
    expect(remote).toContain('From elsewhere');
    expect(remote.endsWith('CC,05.01.2026,Bakery,3.20,Food,Out,,,\r\n')).toBe(true);
    expect(getItem('payments.csv')).toBe(remote);
    expect(pendingCount()).toBe(0);
  });
});
