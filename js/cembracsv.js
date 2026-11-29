// Cembra (Certo! Mastercard) statement CSV → transactions for the import dialog.
// Pure — no DOM.
//
//   Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)
//   …,28-11-2026,Coop Pronto 5323,"Coop Pronto 5323       Arnegg        CHE",Debit,63.90
//   …,27-11-2026,VIA VERDE PAY SA,"VIA VERDE PAY SA       CIDADE        PRT11/26/26         16,87 EUR FX00.94008653",Debit,16.09
//
// Mapped to the conventions of the existing CC rows in payments.csv:
//   - Text  = Description with runs of spaces collapsed and the foreign-currency tail
//             ("11/26/26  16,87 EUR FX…") removed → "VIA VERDE PAY SA CIDADE PRT"
//   - Date  = the transaction date inside that tail when present (MM/DD/YY), else the
//             booking date (DD-MM-YYYY)
//   - Debit → positive amount, Credit (refund) → negative
//   - Card repayments ("Ihre Zahlung") are skipped: they are already in the bank account
//     data (SGKB "OUT CC CEMBRA …").

import { parseCsvText } from './paymentrows.js';

export const CEMBRA_HEADER = ['Account number', 'Credit Card', 'Booking date', 'Merchant', 'Description', 'Type', 'Amount (CHF)'];

export function isCembraCsv(text) {
  const first = parseCsvText(String(text).split(/\r?\n/, 1)[0] || '')[0] || [];
  return CEMBRA_HEADER.every((h, i) => (first[i] || '').trim() === h);
}

const FX_TAIL = /(\d{2})\/(\d{2})\/(\d{2})\s+([\d.,']+)\s+([A-Z]{3})\s+FX[\d.]+\s*$/;

const pad = n => String(n).padStart(2, '0');

function bookingIso(s) {
  const m = String(s || '').trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  return m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : null;
}

// Parse the statement. Returns { transactions, source: 'CC', skipped: { repayments } }.
// Transactions use the same shape as parseScreenshot's (merchant = Text).
export function parseCembraCsv(text) {
  const rows = parseCsvText(text);
  if (!rows.length || !isCembraCsv(text)) throw new Error('Not a Cembra statement CSV (unexpected header).');
  const transactions = [];
  let repayments = 0;
  for (const r of rows.slice(1)) {
    if (r.length < 7 || r.every(c => !String(c).trim())) continue;
    const [, , booking, merchant, description, type, amountText] = r.map(c => String(c ?? ''));
    const kind = type.trim().toLowerCase();
    if (kind === 'credit' && /^ihre zahlung$/i.test(description.trim())) { repayments++; continue; }

    const warnings = [];
    let date = bookingIso(booking);
    let desc = description.replace(/\s+/g, ' ').trim();
    const fx = description.trim().match(FX_TAIL);
    let original = '';
    if (fx) {
      const yyyy = 2000 + Number(fx[3]);
      const d = new Date(yyyy, Number(fx[1]) - 1, Number(fx[2]));
      if (d.getMonth() === Number(fx[1]) - 1) date = `${yyyy}-${pad(fx[1])}-${pad(fx[2])}`;
      original = `${fx[5]} ${fx[4].replace(/'/g, '').replace(',', '.')}`;
      desc = description.trim().slice(0, fx.index).replace(/\s+/g, ' ').trim();
    }
    if (!desc) desc = merchant.replace(/\s+/g, ' ').trim();
    if (!date) warnings.push(`Booking date "${booking}" not understood`);

    const n = Number(String(amountText).replace(/['’\s]/g, ''));
    let amount = '';
    if (!Number.isFinite(n)) warnings.push(`Amount "${amountText}" not understood`);
    else amount = (kind === 'credit' ? -n : n).toFixed(2);
    if (kind !== 'debit' && kind !== 'credit') warnings.push(`Unknown type "${type}"`);

    transactions.push({
      date: date || '',
      merchant: desc,
      amount,
      currency: 'CHF',
      original_amount: '',
      original_currency: '',
      original, // e.g. "EUR 16.87" — informational only
      details: '',
      status: 'posted',
      warnings,
    });
  }
  return { transactions, source: 'CC', layout: 'cembra', skipped: { repayments } };
}
