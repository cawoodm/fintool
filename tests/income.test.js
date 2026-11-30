import { describe, it, expect, vi } from 'vitest';
import { computeDerived, suggestIncome, nextIncomeMonth, hasIncomeMonth, validateIncome, toIncomeLine, parseNum, replaceIncomeRow } from '../js/income.js';
import { appendCsvLine } from '../js/github.js';
import { utf8ToBase64, base64ToUtf8 } from '../js/paymentrows.js';

const income = [
  { month: '2026-09', pensum: '0.8', wage: 8000, bankBalance: 14517.39 },
  { month: '2026-10', pensum: '0.8', wage: 8000, bankBalance: 15656.97 },
];
const categories = [{ month: '2026-11', category: 'Total', expenses: 9123.45 }, { month: '2026-11', category: 'Food', expenses: 900 }];

describe('income helpers', () => {
  it('computes Profit/loss and Balance Diff like the existing rows', () => {
    // 01.10.2026: 6630.5 net, 10377.42 expenses → -3746.92; 15656.97 - 14517.39 → 1139.58
    expect(computeDerived({ netIncome: '6630.5', expenses: '10377.42', bankBalance: '15656.97', prevBalance: 14517.39 }))
      .toEqual({ profitLoss: '-3746.92', balanceDiff: '1139.58' });
    expect(computeDerived({ netIncome: '', expenses: '1', bankBalance: '2', prevBalance: null })).toEqual({ profitLoss: '', balanceDiff: '' });
  });

  it('suggests the next month, carries Pensum/Wage and takes Expenses from categories.csv', () => {
    expect(nextIncomeMonth(income)).toBe('2026-11');
    expect(nextIncomeMonth([{ month: '2026-12' }])).toBe('2027-01');
    expect(suggestIncome('2026-11', income, categories)).toEqual({ pensum: '0.8', wage: 8000, expenses: 9123.45, prevBalance: 15656.97 });
  });

  it('detects an existing month and formats a line', () => {
    const text = '﻿Month,Pensum,Wage,Net Income,Bank Balance,Expenses,Profit/loss,Balance Diff\r\n01.10.2026,0.8,8000,6630.5,15656.97,10377.42,-3746.92,1139.58\r\n';
    expect(hasIncomeMonth(text, '2026-10')).toBe(true);
    expect(hasIncomeMonth(text, '2026-11')).toBe(false);
    expect(toIncomeLine({ month: '2026-11', pensum: '0.8', wage: '8000', netIncome: "6'630.50", bankBalance: '16000', expenses: '9123.45', profitLoss: '-2492.95', balanceDiff: '343.03' }))
      .toBe('01.11.2026,0.8,8000,6630.5,16000,9123.45,-2492.95,343.03');
  });

  it('validates required and numeric fields', () => {
    expect(validateIncome({ month: '2026-11', netIncome: '1', bankBalance: '2' })).toEqual([]);
    expect(validateIncome({ month: '', netIncome: 'x', bankBalance: '' }).join()).toMatch(/Month is required.*Net Income must be a number.*Bank Balance is required/);
    expect(parseNum("1'234.5")).toBe(1234.5);
  });
});

describe('appendCsvLine', () => {
  it('appends to the latest file, keeps BOM/CRLF, retries on conflict and runs the check', async () => {
    let file = { text: '﻿Month,X\r\n01.10.2026,1\r\n', sha: 's0' };
    let conflictOnce = true;
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const res = (status, body) => ({ ok: status < 300, status, statusText: '', headers: new Headers(), text: async () => JSON.stringify(body) });
      if (init.method === 'PUT') {
        const b = JSON.parse(init.body);
        if (conflictOnce) { conflictOnce = false; file = { text: file.text + '01.09.2026,2\r\n', sha: 's1' }; return res(409, { message: 'sha mismatch' }); }
        file = { text: base64ToUtf8(b.content), sha: 's2' };
        return res(200, { commit: { html_url: 'u' } });
      }
      return res(200, { type: 'file', encoding: 'base64', sha: file.sha, size: 1, content: utf8ToBase64(file.text) });
    }));
    const loc = { owner: 'o', repo: 'r', branch: 'main', path: 'd' };
    const r = await appendCsvLine(loc, 'tok', 'income.csv', '01.11.2026,3', { check: t => { if (t.includes('01.11.2026')) throw new Error('dup'); } });
    expect(r.text).toBe('﻿Month,X\r\n01.10.2026,1\r\n01.09.2026,2\r\n01.11.2026,3\r\n');
    await expect(appendCsvLine(loc, 'tok', 'income.csv', '01.11.2026,3', { check: t => { if (t.includes('01.11.2026')) throw new Error('dup'); } }))
      .rejects.toThrow('dup');
  });
});

describe('replaceIncomeRow (edit / delete a month)', () => {
  const TEXT = '﻿Month,Pensum,Wage,Net Income,Bank Balance,Expenses,Profit/loss,Balance Diff\r\n'
    + '01.09.2026,0.8,8000,6000,1000,5000,1000,\r\n'
    + '13th Salary,0.8,,5000,9000,,,\r\n'
    + '01.10.2026,0.8,8000,6100,1500,5600,500,500\r\n'
    + '01.11.2026,0.8,8000,6200,2500,5700,500,1000\r\n';

  it('replaces the month and recalculates the next month\'s Balance Diff', () => {
    const r = replaceIncomeRow(TEXT, '2026-10', '01.10.2026,0.8,8000,6100,1800,5600,500,800');
    expect(r.found).toBe(true);
    expect(r.text).toBe(TEXT.replace('01.10.2026,0.8,8000,6100,1500,5600,500,500', '01.10.2026,0.8,8000,6100,1800,5600,500,800')
      .replace('01.11.2026,0.8,8000,6200,2500,5700,500,1000', '01.11.2026,0.8,8000,6200,2500,5700,500,700'));
  });

  it('deletes a month; the next one is then compared with the month before', () => {
    const r = replaceIncomeRow(TEXT, '2026-10', null);
    expect(r.text).not.toContain('01.10.2026');
    expect(r.text).toContain('01.11.2026,0.8,8000,6200,2500,5700,500,1500\r\n');
    expect(r.text).toContain('13th Salary'); // rows without a month are untouched
    expect(r.text.startsWith('﻿')).toBe(true);
  });

  it('reports a missing month and changes nothing', () => {
    expect(replaceIncomeRow(TEXT, '2026-12', null)).toEqual({ text: TEXT, found: false });
  });
});
