// Fixture-driven tests: every <name>.expected.json in the fixture folders describes what
// the import dialog must produce for <name>.png/.jpg (via its OCR snapshot <name>.ocr.json,
// made with `node tests/tools/ocr-fixtures.mjs <dir>`) or <name>.csv.
//
// Folders: tests/fixtures (synthetic, public) plus any folders listed in the environment
// variable FINTOOL_PRIVATE_FIXTURES (separated by the OS path delimiter) — real bank
// screenshots/statements live in the private data repo, never in this public one:
//   FINTOOL_PRIVATE_FIXTURES=../my-data/fintool/test-fixtures npm test
//
// expected.json: { captureDate?, layout, source, skippedRepayments?, transactions: [
//   { date: "YYYY-MM-DD", amount: "12.50", text: "…", pending?: true,
//     acceptText?: "known OCR misread of text", acceptAmount?: "" (OCR missed the amount),
//     ocrIssue?: "why",
//     category?: "…", subcategory?: "…" } ] }
// category/subcategory are checked when given, using the folder's mappings.csv (or
// ../data/mappings.csv — the real rules next to the real data).
// Dates, amounts and the number of transactions must match exactly; the Text must match
// after collapsing whitespace.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { parseScreenshot, transactionText } from '../js/ccparser.js';
import { parseCembraCsv } from '../js/cembracsv.js';
import { parseMappings, matchCategory } from '../js/mappings.js';

const dirs = [resolve('tests/fixtures'), ...(process.env.FINTOOL_PRIVATE_FIXTURES || '').split(delimiter).filter(Boolean).map(d => resolve(d))];
const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim();

for (const dir of dirs) {
  const fixtures = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.expected.json')).sort() : [];
  describe(`import fixtures: ${dir.includes('my-data') ? 'private (real data)' : 'public (synthetic)'} — ${dir}`, () => {
    if (!existsSync(dir)) {
      it.skip(`${dir} not found`, () => {});
      return;
    }
    for (const file of fixtures) {
      const name = file.replace(/\.expected\.json$/, '');
      it(name, () => {
        const exp = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        let result;
        if (existsSync(join(dir, `${name}.csv`))) {
          result = parseCembraCsv(readFileSync(join(dir, `${name}.csv`), 'utf8'));
        } else {
          const ocrFile = join(dir, `${name}.ocr.json`);
          if (!existsSync(ocrFile)) throw new Error(`${name}: no ${name}.ocr.json — run: node tests/tools/ocr-fixtures.mjs ${dir}`);
          result = parseScreenshot(JSON.parse(readFileSync(ocrFile, 'utf8')), { captureDate: exp.captureDate, currency: 'CHF' });
        }
        expect(result.layout).toBe(exp.layout);
        expect(result.source ?? null).toBe(exp.source ?? null);
        if ('skippedRepayments' in exp) expect(result.skipped?.repayments).toBe(exp.skippedRepayments);
        const mapFile = [join(dir, 'mappings.csv'), join(dir, '..', 'data', 'mappings.csv')].find(f => existsSync(f));
        const mappings = mapFile ? parseMappings(readFileSync(mapFile, 'utf8')) : [];
        const got = result.transactions.map((t, i) => {
          const text = norm(transactionText(t));
          const row = { date: t.date, amount: t.amount, text, ...(t.status === 'pending' ? { pending: true } : {}) };
          if (exp.transactions[i] && 'category' in exp.transactions[i]) {
            const m = matchCategory(text, mappings);
            row.category = m?.category || '';
            row.subcategory = m?.subcategory || '';
          }
          return row;
        });
        // `acceptText` documents a known OCR misread of the true `text` (e.g. "Ü" read as "U");
        // either is accepted for that row. Dates and amounts must always be exact.
        const want = exp.transactions.map((t, i) => {
          const { acceptText, acceptAmount, ocrIssue, ...rest } = t;
          const text = acceptText && got[i] && norm(got[i].text) === norm(acceptText) ? norm(acceptText) : norm(t.text);
          // acceptAmount: the amount the import shows when OCR missed it (usually "" = to be entered).
          const amount = acceptAmount !== undefined && got[i] && got[i].amount === acceptAmount ? acceptAmount : rest.amount;
          return { ...rest, amount, text };
        });
        expect(got).toEqual(want);
      });
    }
  });
}
