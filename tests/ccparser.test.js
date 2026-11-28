import { describe, it, expect } from 'vitest';
import { parseScreenshot, parseDateHeading, parseAmount, groupRows } from '../js/ccparser.js';

// Build OCR words for a synthetic banking-app layout (1000 x 2000 px).
// Each line: [y, leftText, rightText?]. Left text starts at x=120 (after logo);
// right text is right-aligned ending at x=960.
const W = 1000;
const H = 2000;
function words(lines) {
  const out = [];
  for (const [y, left, right, opts = {}] of lines) {
    let x = opts.x ?? 120;
    for (const t of left ? left.split(' ') : []) {
      const w = t.length * 18;
      out.push({ text: t, x0: x, y0: y, x1: x + w, y1: y + 30 });
      x += w + 12;
    }
    if (right) {
      const parts = right.split(' ');
      let rx = 960 - parts.reduce((s, t) => s + t.length * 18 + 12, -12);
      for (const t of parts) {
        const w = t.length * 18;
        // Slight vertical jitter so grouping can't rely on identical y.
        out.push({ text: t, x0: rx, y0: y + 3, x1: rx + w, y1: y + 31 });
        rx += w + 12;
      }
    }
  }
  // Shuffle to prove we don't depend on OCR reading order.
  return out.sort((a, b) => (a.x0 * 7 + a.y0 * 13) % 17 - (b.x0 * 7 + b.y0 * 13) % 17);
}

// Synthetic equivalent of the reference screenshot (fictional merchants).
const REFERENCE = [
  [40, '09:41', '5G 87%'],
  [120, 'Q Search transactions'],
  [220, 'Today', null, { x: 40 }],
  [300, 'Corner Shop 1234', '63.90'],
  [345, 'Townsville, CH'],
  [430, 'MINI MARKT EINS', '5.40'],
  [475, 'Villageton SG, CH'],
  [580, 'Yesterday', null, { x: 40 }],
  [660, 'Grocer M Hilltop', '47.50'],
  [705, 'Pending transaction'],
  [790, 'ROAD TOLL PAY SA', '16.09'],
  [835, 'Online transaction', 'EUR 16.87'],
  [940, '25 November 2026', null, { x: 40 }],
  [1020, 'Burger Place St. Gallen', '8.90'],
  [1065, 'St. Gallen, CH'],
  [1150, 'RAIL CO Mobile Tic', '16.60'],
  [1195, 'Online transaction'],
  [1280, 'SEASIDE EATING POINT', '11.82'],
  [1325, 'FARO, PT', 'EUR 12.35'],
  [1430, '24 November 2026', null, { x: 40 }],
  [1900, 'Home   Cards   Payments'],
];

describe('parseScreenshot — reference layout', () => {
  const { transactions } = parseScreenshot(
    { words: words(REFERENCE), width: W, height: H },
    { captureDate: '2026-11-27', currency: 'CHF' },
  );

  it('produces exactly seven candidates (no phantom from the last heading)', () => {
    expect(transactions).toHaveLength(7);
  });

  it('extracts fields as expected', () => {
    const slim = transactions.map(({ warnings, ...t }) => t);
    expect(slim).toEqual([
      { date: '2026-11-27', merchant: 'Corner Shop 1234', amount: '63.90', currency: 'CHF', original_amount: '', original_currency: '', details: 'Townsville, CH', status: 'unknown' },
      { date: '2026-11-27', merchant: 'MINI MARKT EINS', amount: '5.40', currency: 'CHF', original_amount: '', original_currency: '', details: 'Villageton SG, CH', status: 'unknown' },
      { date: '2026-11-26', merchant: 'Grocer M Hilltop', amount: '47.50', currency: 'CHF', original_amount: '', original_currency: '', details: '', status: 'pending' },
      { date: '2026-11-26', merchant: 'ROAD TOLL PAY SA', amount: '16.09', currency: 'CHF', original_amount: '16.87', original_currency: 'EUR', details: 'Online transaction', status: 'unknown' },
      { date: '2026-11-25', merchant: 'Burger Place St. Gallen', amount: '8.90', currency: 'CHF', original_amount: '', original_currency: '', details: 'St. Gallen, CH', status: 'unknown' },
      { date: '2026-11-25', merchant: 'RAIL CO Mobile Tic', amount: '16.60', currency: 'CHF', original_amount: '', original_currency: '', details: 'Online transaction', status: 'unknown' },
      { date: '2026-11-25', merchant: 'SEASIDE EATING POINT', amount: '11.82', currency: 'CHF', original_amount: '12.35', original_currency: 'EUR', details: 'FARO, PT', status: 'unknown' },
    ]);
  });
});

describe('parseScreenshot — edge cases', () => {
  it('does not invent a row when the amount is cut off', () => {
    const { transactions } = parseScreenshot({
      words: words([[100, 'Today', null, { x: 40 }], [180, 'Shop A', '10.00'], [260, 'Shop B', '12.']]),
      width: W, height: H,
    }, { captureDate: '2026-11-27' });
    expect(transactions.map(t => t.merchant)).toEqual(['Shop A']);
  });

  it('flags a row touching the bottom edge', () => {
    const { transactions } = parseScreenshot({
      words: words([[100, 'Today', null, { x: 40 }], [1975, 'Shop A', '10.00']]),
      width: W, height: H,
    }, { captureDate: '2026-11-27' });
    expect(transactions[0].warnings.join()).toMatch(/bottom edge/);
  });

  it('treats an explicit + as a refund', () => {
    const { transactions } = parseScreenshot({
      words: words([[100, 'Today', null, { x: 40 }], [180, 'Refund Shop', '+20.00']]),
      width: W, height: H,
    }, { captureDate: '2026-11-27' });
    expect(transactions[0].amount).toBe('-20.00');
  });
});

describe('parseDateHeading', () => {
  it('resolves relative dates against capture date across month/year boundaries', () => {
    expect(parseDateHeading('Today', '2026-03-01')).toBe('2026-03-01');
    expect(parseDateHeading('Yesterday', '2026-03-01')).toBe('2026-02-28');
    expect(parseDateHeading('Yesterday', '2028-03-01')).toBe('2028-02-29');
    expect(parseDateHeading('Yesterday', '2027-01-01')).toBe('2026-12-31');
  });
  it('parses explicit dates', () => {
    expect(parseDateHeading('25 November 2026', '2026-11-27')).toBe('2026-11-25');
    expect(parseDateHeading('3 Dec 2026', '2026-12-27')).toBe('2026-12-03');
    expect(parseDateHeading('31 February 2026', '2026-11-27')).toBe(null);
    expect(parseDateHeading('Coop 5323', '2026-11-27')).toBe(null);
  });
});

describe('parseAmount', () => {
  it('handles separators and currency', () => {
    expect(parseAmount("1'234.50")).toMatchObject({ value: '1234.50' });
    expect(parseAmount('CHF 63.90')).toMatchObject({ value: '63.90', currency: 'CHF' });
    expect(parseAmount('EUR 16.87')).toMatchObject({ value: '16.87', currency: 'EUR' });
    expect(parseAmount('-8.90')).toMatchObject({ value: '8.90', refund: false });
    expect(parseAmount('12.')).toBe(null);
  });
});

describe('groupRows', () => {
  it('groups words by vertical overlap regardless of order', () => {
    const rows = groupRows(words([[100, 'A B', '1.00'], [150, 'C']]));
    expect(rows.map(r => r.words.map(w => w.text).join(' '))).toEqual(['A B 1.00', 'C']);
  });
});
