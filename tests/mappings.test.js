import { describe, it, expect } from 'vitest';
import { parseMappings, matchCategory, wildcardToRegExp } from '../js/mappings.js';

const CSV = 'match,category,subcategory\r\n' +
  'food,Food,\r\nspar *,Food,Groceries\r\ncoop*,Food,Groceries\r\n*ckerei*,Food,Out\r\nBurger*,Food,Out\r\n' +
  '*parking *,Vehicles,Parking\r\n*parkingpay*,Vehicles,Parking\r\n*sbb*,Vehicles,Transport\r\n*shell *,Vehicles,Petrol\r\n' +
  '*example ltd*,Flat,Rent\r\nshop?,Other,\r\n,Ignored,\r\nno-category,,\r\n';
const M = parseMappings(CSV);

describe('mappings.csv', () => {
  it('parses rows, skipping ones without match or category', () => {
    expect(M.map(m => m.match)).toEqual(['food', 'spar *', 'coop*', '*ckerei*', 'Burger*', '*parking *', '*parkingpay*', '*sbb*', '*shell *', '*example ltd*', 'shop?']);
  });

  it('matches like PowerShell -like: whole text, case-insensitive, * and ?', () => {
    const cat = t => { const m = matchCategory(t, M); return m ? `${m.category}/${m.subcategory}` : null; };
    expect(cat('Coop Pronto 5323 Arnegg CHE')).toBe('Food/Groceries');
    expect(cat('SPAR DANKT Andwil SG CHE')).toBe('Food/Groceries');
    expect(cat('Sparkasse')).toBe(null);                       // "spar *" needs a space after spar
    expect(cat('Baeckerei Muster')).toBe('Food/Out');
    expect(cat('Burger King St. Gallen')).toBe('Food/Out');
    expect(cat('SBB CFF FFS Mobile Tic Bern CHE')).toBe('Vehicles/Transport');
    expect(cat('SHELL MACKNADE FAVERSHAM GBR')).toBe('Vehicles/Petrol'); // * also matches nothing
    expect(cat('TOTAL SHELL STATION')).toBe('Vehicles/Petrol');
    expect(cat('SHELLFISH')).toBe(null);                           // "*shell *" needs a space after shell
    expect(cat('Food')).toBe('Food/');                          // exact pattern
    expect(cat('Foodstore')).toBe(null);
    expect(cat('Inland Zahlung E-Banking Example Ltd')).toBe('Flat/Rent');
    expect(cat('shop1')).toBe('Other/');
    expect(cat('shop12')).toBe(null);
    expect(cat('')).toBe(null);
  });

  it('first matching row wins', () => {
    // "*parking *" comes before "*parkingpay*"
    expect(matchCategory('City parking Muster', M).match).toBe('*parking *');
    expect(matchCategory('ParkingPay Zurich', M).match).toBe('*parkingpay*');
  });

  it('treats regex characters in patterns literally', () => {
    expect(wildcardToRegExp('a.b(c)*').test('a.b(c) whatever')).toBe(true);
    expect(wildcardToRegExp('a.b').test('axb')).toBe(false);
  });

  it('rejects an unexpected header, accepts an empty file', () => {
    expect(() => parseMappings('pattern,cat\r\n')).toThrow(/unexpected header/);
    expect(parseMappings('')).toEqual([]);
  });
});
