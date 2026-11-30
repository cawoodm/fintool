import { describe, it, expect } from 'vitest';
import { dateFilter } from '../js/tables.js';

const days = ['2026-10-31', '2026-11-01', '2026-11-08', '2026-11-09', '2026-11-12', '2026-11-30', '2026-12-01'];
const pick = f => days.filter(dateFilter(f));

describe('dateFilter', () => {
  it('compares with > >= < <= =', () => {
    expect(pick('>2026-11-08')).toEqual(['2026-11-09', '2026-11-12', '2026-11-30', '2026-12-01']);
    expect(pick('>= 2026-11-08')).toEqual(['2026-11-08', '2026-11-09', '2026-11-12', '2026-11-30', '2026-12-01']);
    expect(pick('<2026-11-08')).toEqual(['2026-10-31', '2026-11-01']);
    expect(pick('<=2026-11-08')).toEqual(['2026-10-31', '2026-11-01', '2026-11-08']);
    expect(pick('=2026-11-08')).toEqual(['2026-11-08']);
  });
  it('treats a month or year as a whole period', () => {
    expect(pick('>2026-11')).toEqual(['2026-12-01']);
    expect(pick('<=2026-11')).toEqual(days.slice(0, 6));
    expect(pick('<2026-11')).toEqual(['2026-10-31']);
    expect(pick('=2026-11')).toEqual(days.slice(1, 6));
  });
  it('supports inclusive ranges with several separators and EU dates', () => {
    const want = ['2026-11-08', '2026-11-09', '2026-11-12'];
    expect(pick('2026-11-08 - 2026-11-12')).toEqual(want);
    expect(pick('2026-11-08-2026-11-12')).toEqual(want);
    expect(pick('2026-11-08..2026-11-12')).toEqual(want);
    expect(pick('2026-11-08 – 2026-11-12')).toEqual(want);
    expect(pick('8.11.2026 - 12.11.2026')).toEqual(want);
    expect(pick('2026-11-12 - 2026-11-08')).toEqual(want);
    expect(pick('2026-11 - 2026-12')).toEqual(days.slice(1));
  });
  it('returns null for plain text (contains filter)', () => {
    expect(dateFilter('2026-11')).toBeNull();
    expect(dateFilter('11-08')).toBeNull();
    expect(dateFilter('abc')).toBeNull();
  });
});
