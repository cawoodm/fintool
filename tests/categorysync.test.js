import { describe, it, expect } from 'vitest';
import { recomputeCategories, netIncomeByMonth, sumPaymentsByCategory } from '../js/categorysync.js';
import { parsePayments } from '../js/paymentrows.js';

const CAT = '﻿Month,Category,Expenses,%,Income,Diff/Reason\r\n' +
  '2026-09,Total,500,1,6000,5500\r\n2026-09,Food,500,1,0.5,\r\n' +
  '2026-10,Total,999,1,6630.5,0\r\n2026-10,Flat,800,0.8,-0.2,"Rent, deposit"\r\n2026-10,Food,199,0.2,0.69,\r\n2026-10,Unclassified,0,0,,\r\n' +
  '2026-12,Total,1,1,1,0\r\n';
const PAY = 'Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\r\n' +
  'CC,03.10.2026,Rent,1650,Flat,,,,\r\nCC,05.10.2026,Shop,100.5,Food,,,,\r\nCC,06.10.2026,Shop,50,Food,,,,\r\n' +
  'CC,07.10.2026,Insurer,712.3,Insurance,,,,\r\nSGKB,08.10.2026,Refund,-25.6,,,,,\r\nSGKB,09.10.2026,Salary,,Salary,,,,6630.5\r\n' +
  'CC,02.11.2026,Shop,20,Food,,,,\r\nCC,03.11.2026,New thing,5,Hobby,,,,\r\n';
const P = parsePayments(PAY);
const income = netIncomeByMonth('Month,Pensum,Wage,Net Income,Bank Balance,Expenses,Profit/loss,Balance Diff\r\n01.10.2026,0.8,8000,6630.5,1,,,\r\n01.11.2026,0.8,8000,7000,1,,,\r\n');

describe('categories.csv recompute', () => {
  it('sums payments by category, folding unknown categories into Unclassified and skipping rows without Amount', () => {
    const s = sumPaymentsByCategory(P, '2026-10', new Set(['Flat', 'Food', 'Unclassified']));
    expect(s.get('Flat')).toBe(1650);
    expect(s.get('Food')).toBe(150.5);
    expect(s.get('Unclassified')).toBeCloseTo(686.7, 6);
    expect([...s.keys()].sort()).toEqual(['Flat', 'Food', 'Unclassified']);
  });

  it('recomputes an existing month in place, keeping notes and the per-category Income value', () => {
    const { text, changed } = recomputeCategories(CAT, P, ['2026-10'], income);
    expect(changed).toEqual(['2026-10']);
    const oct = text.split('\r\n').filter(l => l.startsWith('2026-10'));
    expect(oct).toEqual([
      '2026-10,Total,2487.2,1,6630.5,4143.3',
      '2026-10,Flat,1650,0.663396591,-0.2,"Rent, deposit"',
      '2026-10,Food,150.5,0.060509810,0.69,'.replace('0.060509810', String(Number((150.5 / 2487.2).toFixed(9)))),
      '2026-10,Unclassified,686.7,' + String(Number((686.7 / 2487.2).toFixed(9))) + ',,',
    ]);
  });

  it('leaves every other line byte-for-byte (BOM, CRLF, other months)', () => {
    const { text } = recomputeCategories(CAT, P, ['2026-10'], income);
    const rest = t => t.split('\r\n').filter(l => !l.startsWith('2026-10'));
    expect(rest(text)).toEqual(rest(CAT));
    expect(text.startsWith('﻿')).toBe(true);
  });

  it('creates a block for a new month in chronological position', () => {
    const { text } = recomputeCategories(CAT, P, ['2026-11'], income);
    const lines = text.split('\r\n');
    const nov = lines.filter(l => l.startsWith('2026-11'));
    expect(nov[0]).toBe('2026-11,Total,25,1,7000,6975');
    expect(nov).toContain('2026-11,Food,20,0.8,,');
    expect(nov).toContain('2026-11,Unclassified,5,0.2,,'); // "Hobby" isn't a known category
    expect(lines.findIndex(l => l.startsWith('2026-11'))).toBeGreaterThan(lines.findIndex(l => l.startsWith('2026-10')));
    expect(lines.findIndex(l => l.startsWith('2026-11'))).toBeLessThan(lines.findIndex(l => l.startsWith('2026-12')));
  });

  it('refuses an unexpected header', () => {
    expect(() => recomputeCategories('Month,Cat\r\n', P, ['2026-10'])).toThrow(/unexpected header/);
  });
});

import { splitVs3mColumn, vs3mValue } from '../js/categorysync.js';

describe('Vs 3M Avg column', () => {
  const V1 = '﻿Month,Category,Expenses,%,Income,Diff/Reason\r\n' +
    '2026-06,Total,100,1,5000,4900\r\n2026-06,Food,100,1,-0.5,"Tanja, Birthday"\r\n2026-06,Tax,0,0,-,\r\n2026-06,Extra,0,0,"Van, Div",\r\n';

  it('moves the per-category ratio out of Income into a new last column, leaving text notes', () => {
    const { text, moved } = splitVs3mColumn(V1);
    expect(moved).toBe(2);
    expect(text).toBe('﻿Month,Category,Expenses,%,Income,Diff/Reason,Vs 3M Avg\r\n' +
      '2026-06,Total,100,1,5000,4900,\r\n2026-06,Food,100,1,,"Tanja, Birthday",-0.5\r\n2026-06,Tax,0,0,,,-\r\n2026-06,Extra,0,0,"Van, Div",,\r\n');
    expect(splitVs3mColumn(text)).toEqual({ text, moved: 0 }); // idempotent
  });

  it('computes 1 − current ÷ average of the previous 3 months', () => {
    expect(vs3mValue(593.45, [1000, 800, 792.81])).toBe(String(Number((1 - 593.45 / ((1000 + 800 + 792.81) / 3)).toFixed(9))));
    expect(vs3mValue(5, [0, 0, 0])).toBe('-');
    expect(vs3mValue(5, [1, 2])).toBe('');
  });

  it('recompute fills it for the month and refreshes the 3 following months', () => {
    const base = 'Month,Category,Expenses,%,Income,Diff/Reason,Vs 3M Avg\r\n' +
      ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'].map(m => `${m},Total,100,1,,,\r\n${m},Food,100,1,,,`).join('\r\n') + '\r\n';
    const pay = parsePayments('Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\r\nCC,10.04.2026,Big shop,400,Food,,,,\r\n');
    const { text, changed } = recomputeCategories(base, pay, ['2026-04']);
    const vs = m => text.split('\r\n').find(l => l.startsWith(`${m},Food`)).split(',')[6];
    expect(vs('2026-04')).toBe('-3');            // 400 vs avg 100 → 1 − 4
    expect(vs('2026-05')).toBe('0.5');           // 100 vs avg(100,100,400)=200 → 1 − 0.5
    expect(vs('2026-07')).toBe('0.5');           // avg(400,100,100)=200 → still affected
    expect(vs('2026-08')).toBe('');              // outside the window → not touched
    expect(changed).toEqual(['2026-04', '2026-05', '2026-06', '2026-07']);
  });
});
