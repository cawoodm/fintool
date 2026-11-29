import { describe, it, expect } from 'vitest';
import { isCembraCsv, parseCembraCsv } from '../js/cembracsv.js';
import { findDuplicates, indexPayments, parsePayments } from '../js/paymentrows.js';

const CSV = [
  'Account number,Credit Card,Booking date,Merchant,Description,Type,Amount (CHF)',
  '1234567890,Certo! Mastercard,28-11-2026,Corner Shop 12,Corner Shop 12         Townsville    CHE,Debit,63.90',
  '1234567890,Certo! Mastercard,27-11-2026,ROAD TOLL SA,"ROAD TOLL SA           CIDADE        PRT11/26/26         16,87 EUR FX00.94008653",Debit,16.09',
  '1234567890,Certo! Mastercard,24-11-2026,Cembra,Ihre Zahlung,Credit,5000.00',
  '1234567890,Certo! Mastercard,23-11-2026,"SHOP A,B","SHOP A,B   TOWN          PRT11/22/26          9,30 EUR FX00.94848870",Debit,8.95',
  '1234567890,Certo! Mastercard,14-11-2026,Cembra,Transaktion in CHF (Ausland),Debit,0.35',
  '1234567890,Certo! Mastercard,12-11-2026,Online Store,Online Store (Onlin Zürich CHE,Credit,47.90',
  '1234567890,Certo! Mastercard,13-11-2026,FERRY CO,"FERRY CO            ASHFORD       GBR11/13/26        226,00 GBP FX01.13588037",Debit,260.55',
].join('\n') + '\n';

describe('Cembra statement CSV', () => {
  it('recognises the header', () => {
    expect(isCembraCsv(CSV)).toBe(true);
    expect(isCembraCsv('Source,Date,Text\n')).toBe(false);
  });

  const r = parseCembraCsv(CSV);

  it('is source CC and skips card repayments', () => {
    expect(r.source).toBe('CC');
    expect(r.skipped.repayments).toBe(1);
    expect(r.transactions).toHaveLength(6);
  });

  it('maps to the payments.csv conventions', () => {
    expect(r.transactions.map(t => [t.date, t.merchant, t.amount])).toEqual([
      ['2026-11-28', 'Corner Shop 12 Townsville CHE', '63.90'],          // booking date, spaces collapsed
      ['2026-11-27', 'ROAD TOLL SA CIDADE PRT', '16.09'],                 // booking date (not the FX tail's), tail removed
      ['2026-11-23', 'SHOP A,B TOWN PRT', '8.95'],                        // quoted comma kept
      ['2026-11-14', 'Transaktion in CHF (Ausland)', '0.35'],             // fees are expenses
      ['2026-11-12', 'Online Store (Onlin Zürich CHE', '-47.90'],         // refund (credit) → negative
      ['2026-11-13', 'FERRY CO ASHFORD GBR', '260.55'],
    ]);
    expect(r.transactions[1].original).toBe('EUR 16.87');
  });

  it('rejects other files', () => {
    expect(() => parseCembraCsv('a,b\n1,2\n')).toThrow(/Not a Cembra/);
  });
});

describe('duplicates within ±2 days', () => {
  const existing = indexPayments(parsePayments('Source,Date,Text,Amount,Category,SubCategory,Notes,Balance,Actual\r\nCC,05.11.2026,SBB Ticket,269,Holiday,,,,\r\n'));
  const row = (date, amount) => ({ date, text: 'x', amount, category: '' });
  it('flags the same amount a day apart, not 3 days apart', () => {
    const d = findDuplicates([row('2026-11-06', '269.00'), row('2026-11-07', '269'), row('2026-11-08', '269'), row('2026-11-06', '270')], existing);
    expect(d.map(x => x.existing.length)).toEqual([1, 1, 0, 0]);
  });
  it('within the import itself only the exact date counts', () => {
    const d = findDuplicates([row('2026-11-16', '18.75'), row('2026-11-17', '18.75'), row('2026-11-17', '18.75')], new Map());
    expect(d.map(x => x.batch.length)).toEqual([0, 0, 1]);
  });
});
