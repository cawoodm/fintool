import { describe, it, expect } from 'vitest';
import { computeCategories, parseReasons, setReason, reasonsFromCategoriesCsv, savingsRate } from '../js/categories.js';

const pay = (date, amount, category) => ({ date, amount, category });

describe('computeCategories', () => {
  const payments = [
    pay('2026-01-05', 100, 'Food'), pay('2026-02-05', 200, 'Food'), pay('2026-03-05', 300, 'Food'),
    pay('2026-04-02', 120, 'Food'), pay('2026-04-20', 80, 'Food'), pay('2026-04-10', 50, 'Unclassified'),
    pay('2026-04-11', -10, 'Food'), // refund
  ];
  const income = [{ month: '2026-04', netIncome: 6000 }];
  const reasons = new Map([['2026-04|Food', 'Party']]);
  const rows = computeCategories(payments, income, reasons);
  const get = (m, c) => rows.find(r => r.month === m && r.category === c);

  it('sums each category per month (refunds included) with its share', () => {
    expect(get('2026-04', 'Food').expenses).toBe(190);
    expect(get('2026-04', 'Unclassified').expenses).toBe(50);
    expect(get('2026-04', 'Food').pct).toBeCloseTo(190 / 240, 9);
  });

  it('adds a Total row with Net Income and the difference', () => {
    expect(get('2026-04', 'Total')).toMatchObject({ expenses: 240, pct: 1, income: 6000, reason: '5760' });
    expect(get('2026-01', 'Total')).toMatchObject({ income: null, reason: '' });
  });

  it('compares with the average of the previous three calendar months', () => {
    expect(get('2026-04', 'Food').vs3m).toBeCloseTo(1 - 190 / 200, 9); // avg(100,200,300) = 200
    expect(get('2026-03', 'Food').vs3m).toBeNull(); // no three earlier months in the data
    expect(get('2026-04', 'Unclassified').vs3m).toBeNull(); // average 0
  });

  it('takes Diff/Reason notes from reasons.csv', () => {
    expect(get('2026-04', 'Food').reason).toBe('Party');
    expect(get('2026-03', 'Food').reason).toBe('');
  });
});

describe('reasons.csv', () => {
  it('sets, replaces and removes a reason, keeping BOM/CRLF and sorting lines', () => {
    let t = setReason('', '2026-04', 'Food', 'Party');
    expect(t).toBe('Month,Category,Reason\n2026-04,Food,Party\n');
    t = '﻿' + t.replace(/\n/g, '\r\n');
    t = setReason(t, '2026-01', 'Extra', 'Gifts, many');
    expect(t).toBe('﻿Month,Category,Reason\r\n2026-01,Extra,"Gifts, many"\r\n2026-04,Food,Party\r\n');
    t = setReason(t, '2026-04', 'Food', 'Birthday');
    expect(parseReasons(t).get('2026-04|Food')).toBe('Birthday');
    t = setReason(t, '2026-04', 'Food', '');
    expect(parseReasons(t).has('2026-04|Food')).toBe(false);
    expect(parseReasons(t).get('2026-01|Extra')).toBe('Gifts, many');
  });

  it('migrates the Diff/Reason notes of an old categories.csv (Total rows are calculated)', () => {
    const old = '﻿Month,Category,Expenses,%,Income,Diff/Reason,Vs 3M Avg\r\n'
      + '2026-04,Total,240,1,6000,5760,\r\n2026-04,Food,190,0.79,,Party,0.05\r\n2026-04,Flat,0,0,,,\r\n2026-03,Extra,10,1,,"Van, Div",\r\n';
    const r = reasonsFromCategoriesCsv(old);
    expect(r).toBe('Month,Category,Reason\n2026-03,Extra,"Van, Div"\n2026-04,Food,Party\n');
  });
});

describe('savingsRate', () => {
  const income = [
    { month: '2026-10', netIncome: 8000, expenses: 6000 },
    { month: '2026-11', netIncome: 8000, expenses: 7000 },
  ];
  const cats = [
    { month: '2026-10', category: 'Pension', expenses: 500 },
    { month: '2026-10', category: 'Total', expenses: 6000 },
    { month: '2026-11', category: 'Pension', expenses: 500 },
    { month: '2026-11', category: 'Food', expenses: 900 },
  ];
  it('counts Pension as saving, not spending', () => {
    // avg net 8000, avg spent (5500 + 6500) / 2 = 6000 → 25%
    expect(savingsRate(income, cats)).toBeCloseTo(25);
  });
  it('without Pension rows it is plain (net − expenses) / net', () => {
    expect(savingsRate(income, [])).toBeCloseTo(18.75);
  });
  it('is 0 without positive income', () => {
    expect(savingsRate([{ month: '2026-11', netIncome: 0, expenses: 100 }], cats)).toBe(0);
  });
});
