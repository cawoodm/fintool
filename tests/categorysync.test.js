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
