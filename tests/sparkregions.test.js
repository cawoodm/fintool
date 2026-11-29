import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseScreenshot, amountRegions, sparkAmountWords } from '../js/ccparser.js';

// Sparkasse screenshots: when the full-page OCR pass misses an amount line, the parser
// reports where it should be; the importer re-reads that area and merges the words back.
const ocr = JSON.parse(readFileSync('tests/fixtures/spark-synthetic.ocr.json', 'utf8'));
const isMissing = w => w.y0 > 1100 && w.y0 < 1200 && w.x0 > 800; // "-1.240,50 €" of the 2nd card

describe('Sparkasse: re-reading missed amounts', () => {
  const missing = ocr.words.filter(isMissing);
  const without = { ...ocr, words: ocr.words.filter(w => !isMissing(w)) };

  it('keeps the card with an empty amount and reports where the amount should be', () => {
    expect(missing.map(w => w.text).join(' ')).toBe('-1.240,50 €');
    const parsed = parseScreenshot(without, {});
    const t = parsed.transactions.find(x => x.date === '2026-11-20');
    expect(t.amount).toBe('');
    const regions = amountRegions(parsed);
    expect(regions).toHaveLength(1);
    const [r] = regions;
    for (const w of missing) {
      expect(w.x0).toBeGreaterThanOrEqual(r.x0); expect(w.x1).toBeLessThanOrEqual(r.x1);
      expect(w.y0).toBeGreaterThanOrEqual(r.y0); expect(w.y1).toBeLessThanOrEqual(r.y1);
    }
  });

  it('merging the re-read words restores the amount; other text from the crop is ignored', () => {
    const noise = [{ text: 'UH...', x0: 600, y0: 1110, x1: 700, y1: 1140 }, { text: '|', x0: 1200, y0: 1150, x1: 1210, y1: 1190 }];
    const extra = sparkAmountWords([...missing, ...noise]);
    expect(extra.map(w => w.text)).toEqual(['-1.240,50', '€']);
    const parsed = parseScreenshot({ ...without, words: [...without.words, ...extra] }, {});
    expect(parsed.transactions.find(x => x.date === '2026-11-20').amount).toBe('1240.50');
    expect(amountRegions(parsed)).toEqual([]);
  });
});
