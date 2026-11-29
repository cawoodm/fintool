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

describe('parseScreenshot — SGKB account layout', () => {
  // Synthetic equivalent of the SGKB app list (fictional payees).
  const W2 = 1290, H2 = 2796;
  const line = (y, left, right) => {
    const out = [];
    let x = 80;
    for (const t of left.split(' ')) { out.push({ text: t, x0: x, y0: y, x1: x + t.length * 22, y1: y + 40 }); x += t.length * 22 + 14; }
    if (right) {
      out.push({ text: right, x0: 920, y0: y + 2, x1: 1100, y1: y + 42 });
      out.push({ text: '>', x0: 1175, y0: y + 2, x1: 1195, y1: y + 42 });
    }
    return out;
  };
  const words = [
    ...line(457, 'Transaktionen (Test Account)'),
    ...line(618, 'November 2026'),
    ...line(717, 'Hans Muster', "-1'000.00"),
    ...line(773, '27.11.2026 e Inland Zahlung E-Banking / Re...'),
    ...line(849, 'ACME AG', '+6\'840.50'),
    ...line(905, '18.11.2026 * Zahlungseingang / Ref.-Nr. 185...'),
    ...line(981, 'Erika Beispiel', '+3000'),
    ...line(1037, '16.11.2026 » TWINT-Gutschrift'),
    ...line(1113, 'Kiosk', '-40.00'),
    ...line(1169, '5.11.2026 TWINT-Belastung'),
    ...line(1245, 'No Sign Shop', '12.50'),
    ...line(1301, '4.11.2026 • TWINT-Belastung'),
    ...line(1377, 'Unicode Minus', '− 7.25'),
    ...line(1433, '3.11.2026 • TWINT-Belastung'),
    ...line(1509, 'Cut Off Payee', '-9.90'), // no date line visible → not imported
  ];
  const { transactions, layout, source } = parseScreenshot({ words, width: W2, height: H2 }, { captureDate: '2026-11-28' });

  it('detects the layout and source', () => {
    expect(layout).toBe('sgkb');
    expect(source).toBe('SGKB');
  });

  it('takes the date from the second line, flips signs to the payments.csv convention and joins text', () => {
    expect(transactions.map(t => [t.date, t.amount, t.merchant])).toEqual([
      ['2026-11-27', '1000.00', 'Inland Zahlung E-Banking Hans Muster'],
      ['2026-11-18', '-6840.50', 'Zahlungseingang ACME AG'],
      ['2026-11-16', '-30.00', 'TWINT-Gutschrift Erika Beispiel'],
      ['2026-11-05', '40.00', 'TWINT-Belastung Kiosk'],
      ['2026-11-04', '12.50', 'TWINT-Belastung No Sign Shop'],
      ['2026-11-03', '7.25', 'TWINT-Belastung Unicode Minus'],
    ]);
  });

  it('reverses SGKB signs: + (money in) → negative, − (money out) → positive', () => {
    const byText = Object.fromEntries(transactions.map(t => [t.merchant, t.amount]));
    expect(byText['Zahlungseingang ACME AG']).toBe('-6840.50');
    expect(byText['Inland Zahlung E-Banking Hans Muster']).toBe('1000.00');
    expect(byText['TWINT-Belastung Unicode Minus']).toBe('7.25');
  });

  it('flags an amount whose sign was not recognised instead of silently assuming', () => {
    const t = transactions.find(x => x.merchant.endsWith('No Sign Shop'));
    expect(t.warnings.join()).toMatch(/Sign .* not recognised/);
  });

  it('restores a dropped decimal point ("+3000" → money in 30.00) and flags it', () => {
    expect(transactions[2].amount).toBe('-30.00');
    expect(transactions[2].warnings.join()).toMatch(/Decimal point not read \("\+3000"\) — assumed \+ 30\.00/);
  });

  it('leaves the amount empty when too few digits were read to place the decimal point', () => {
    const w = [
      ...line(100, 'Short Read', '+5'),
      ...line(156, '2.11.2026 • TWINT-Gutschrift'),
      ...line(232, 'Other Payee', '-1.00'),
      ...line(288, '1.11.2026 • TWINT-Belastung'),
    ];
    const r = parseScreenshot({ words: w, width: W2, height: H2 }, { captureDate: '2026-11-28' });
    expect(r.transactions[0].amount).toBe('');
    expect(r.transactions[0].warnings.join()).toMatch(/Amount unreadable/);
  });

  it('still uses the card layout for card screenshots', () => {
    const r = parseScreenshot({ words: words.length ? [] : [], width: W, height: H }, { captureDate: '2026-11-27' });
    expect(r.layout).toBe('card');
  });
});

describe('parseScreenshot — SGKB with the amount centred between payee and date line', () => {
  const w = (y, text, x) => ({ text, x0: x, y0: y, x1: x + text.length * 20, y1: y + 32 });
  const words = [
    w(600, 'Hans', 50), w(600, 'Muster', 180),
    w(630, "-1'000.00", 960), w(630, '>', 1210),
    w(665, '27.11.2026', 50), w(665, '•', 260), w(665, 'TWINT-Belastung', 290),
    w(750, 'Anna', 50), w(750, 'Beispiel', 180),
    w(780, '+3000', 1000), w(780, '>', 1210),
    w(815, '16.11.2026', 50), w(815, '•', 260), w(815, 'TWINT-Gutschrift', 290),
  ];
  it('takes the payee from the line above an amount-only line', () => {
    const { transactions } = parseScreenshot({ words, width: 1290, height: 2796 }, { captureDate: '2026-11-28' });
    expect(transactions.map(t => [t.date, t.amount, t.merchant])).toEqual([
      ['2026-11-27', '1000.00', 'TWINT-Belastung Hans Muster'],
      ['2026-11-16', '-30.00', 'TWINT-Gutschrift Anna Beispiel'],
    ]);
  });
});
