import { describe, it, expect } from 'vitest';
import { applyRecategorization, splitRawFields, paymentKey, applyPaymentEdits } from '../js/recategorize.js';

const FILE = '﻿Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\r\n' +
  'CC,01.11.2026,Coop Pronto,63.9,Food,Groceries,,,\r\n' +
  'CC,02.11.2026,"Shop A, B ""quoted""",12,,,note,,\r\n' +
  'SGKB,03.11.2026,Twin,5,Extra,,,,\r\n' +
  'SGKB,03.11.2026,Twin,5,Extra,,,,\r\n' +
  'SGKB,04.11.2026,Salary,,Transfer,,,1000,6630.5\r\n' +
  'CC,05.12.2026,Other month,1.5,Food,,,,\r\n';

// As parsers.loadPayments returns them.
const pay = o => ({ source: 'CC', date: '2026-11-01', text: 'Coop Pronto', amount: 63.9, category: 'Food', subCategory: 'Groceries', notes: '', ...o });

describe('recategorize payments.csv', () => {
  it('splits raw fields keeping quotes', () => {
    expect(splitRawFields('CC,"a, ""b""",3')).toEqual(['CC', '"a, ""b"""', '3']);
  });

  it('rewrites only Category/SubCategory of the matched line; every other byte is kept', () => {
    const r = applyRecategorization(FILE, [{ payment: pay(), category: 'Vehicles', subcategory: 'Petrol' }]);
    expect(r.applied).toBe(1);
    expect(r.months).toEqual(['2026-11']);
    const want = FILE.replace('CC,01.11.2026,Coop Pronto,63.9,Food,Groceries,,,', 'CC,01.11.2026,Coop Pronto,63.9,Vehicles,Petrol,,,');
    expect(r.text).toBe(want);
  });

  it('matches quoted text and an empty category (shown as Unclassified in the app)', () => {
    const r = applyRecategorization(FILE, [{ payment: pay({ date: '2026-11-02', text: 'Shop A, B "quoted"', amount: 12, category: 'Unclassified', subCategory: '', notes: 'note' }), category: 'Extra, misc', subcategory: '' }]);
    expect(r.applied).toBe(1);
    expect(r.text).toContain('CC,02.11.2026,"Shop A, B ""quoted""",12,"Extra, misc",,note,,\r\n');
  });

  it('changes identical rows one by one', () => {
    const twin = pay({ source: 'SGKB', date: '2026-11-03', text: 'Twin', amount: 5, category: 'Extra', subCategory: '' });
    const one = applyRecategorization(FILE, [{ payment: twin, category: 'Food', subcategory: '' }]);
    expect(one.text.match(/SGKB,03\.11\.2026,Twin,5,Food/g)).toHaveLength(1);
    const both = applyRecategorization(FILE, [{ payment: twin, category: 'Food', subcategory: '' }, { payment: twin, category: 'Food', subcategory: '' }]);
    expect(both.text.match(/SGKB,03\.11\.2026,Twin,5,Food/g)).toHaveLength(2);
  });

  it('reports payments it cannot find (e.g. changed on GitHub meanwhile) and leaves the file as is', () => {
    const r = applyRecategorization(FILE, [{ payment: pay({ amount: 99 }), category: 'X', subcategory: '' }]);
    expect(r.applied).toBe(0);
    expect(r.missing).toHaveLength(1);
    expect(r.text).toBe(FILE);
  });

  it('keys ignore whitespace differences in Text and the Unclassified/empty distinction', () => {
    expect(paymentKey(pay({ text: 'Coop  Pronto ' }))).toBe(paymentKey(pay()));
    expect(paymentKey(pay({ category: 'Unclassified' }))).toBe(paymentKey(pay({ category: '' })));
  });

  it('refuses a file with an unexpected header', () => {
    expect(() => applyRecategorization('A,B\r\n1,2\r\n', [])).toThrow(/unexpected header/);
  });
});

describe('applyPaymentEdits', () => {
  const TEXT = '﻿Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\r\nCC,01.01.2026,Shop,10,Food,,,123.4,\r\nCC,02.01.2026,"Cafe, Bar",4.5,,,,,\r\nCC,02.01.2026,"Cafe, Bar",4.5,,,,,\r\n';
  const shop = { source: 'CC', date: '2026-01-01', text: 'Shop', amount: 10, category: 'Food', subCategory: '' };
  const cafe = { source: 'CC', date: '2026-01-02', text: 'Cafe, Bar', amount: 4.5, category: 'Unclassified', subCategory: '' };

  it('rewrites the edited fields, keeps Balance/Actual, BOM and CRLF', () => {
    const r = applyPaymentEdits(TEXT, [{ payment: shop, values: { source: 'SGKB', date: '2026-02-03', text: 'Shop, big', amount: '12.50', category: 'Food', subcategory: 'Groceries', notes: 'n' } }]);
    expect(r.applied).toBe(1);
    expect(r.months).toEqual(['2026-01', '2026-02']);
    expect(r.text).toBe(TEXT.replace('CC,01.01.2026,Shop,10,Food,,,123.4,', 'SGKB,03.02.2026,"Shop, big",12.5,Food,Groceries,n,123.4,'));
  });

  it('deletes one of two identical lines', () => {
    const r = applyPaymentEdits(TEXT, [{ payment: cafe, values: null }]);
    expect(r.text.match(/Cafe, Bar/g)).toHaveLength(1);
    expect(r.text.endsWith('4.5,,,,,\r\n')).toBe(true);
  });

  it('reports payments that are not there', () => {
    const r = applyPaymentEdits(TEXT, [{ payment: { ...shop, amount: 99 }, values: null }]);
    expect(r.applied).toBe(0);
    expect(r.missing).toHaveLength(1);
    expect(r.text).toBe(TEXT);
  });
});

describe('applyPaymentEdits with Actual', () => {
  it('moves an Amount into Actual (Amount empty), Balance kept', () => {
    const TEXT = 'Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\nBANK,25.11.2026,Pay,-6500,Salary,,,9000,\n';
    const pay = { source: 'BANK', date: '2026-11-25', text: 'Pay', amount: -6500, category: 'Salary', subCategory: '' };
    const r = applyPaymentEdits(TEXT, [{ payment: pay, values: { source: 'BANK', date: '2026-11-25', text: 'Pay', amount: '', actual: '-6500', category: 'Salary', subcategory: '', notes: '' } }]);
    expect(r.text).toBe('Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\nBANK,25.11.2026,Pay,,Salary,,,9000,-6500\n');
    // …and the moved row is still found by its (now empty) Amount
    const again = applyPaymentEdits(r.text, [{ payment: { ...pay, amount: null }, values: null }]);
    expect(again.applied).toBe(1);
  });
});
