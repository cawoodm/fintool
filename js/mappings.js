// Automatic categorisation from mappings.csv (in the GitHub data folder, next to
// payments.csv). Pure — no DOM.
//
//   match,category,subcategory
//   coop*,Food,Groceries
//   *sbb*,Vehicles,Transport
//
// `match` is a PowerShell-style wildcard (like `-like`): case-insensitive, `*` = any text,
// `?` = one character, and the pattern must cover the whole Text. The first matching row
// (file order) wins.

import { parseCsvText } from './paymentrows.js';

export const MAPPING_COLUMNS = ['match', 'category', 'subcategory'];

export function wildcardToRegExp(pattern) {
  const body = String(pattern).split('').map(ch => {
    if (ch === '*') return '.*';
    if (ch === '?') return '.';
    return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${body}$`, 'is');
}

// mappings.csv text → [{ match, category, subcategory, re }]. Rows without a match or a
// category are ignored. Throws on an unexpected header.
export function parseMappings(text) {
  if (!text) return [];
  const rows = parseCsvText(text);
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim().toLowerCase());
  if (MAPPING_COLUMNS.some((c, i) => header[i] !== c)) {
    throw new Error(`mappings.csv has an unexpected header (expected: ${MAPPING_COLUMNS.join(',')})`);
  }
  return rows.slice(1)
    .map(r => ({ match: (r[0] || '').trim(), category: (r[1] || '').trim(), subcategory: (r[2] || '').trim() }))
    .filter(m => m.match && m.category)
    .map(m => ({ ...m, re: wildcardToRegExp(m.match) }));
}

// First mapping whose pattern matches the whole text (trimmed), or null.
export function matchCategory(text, mappings) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  return mappings.find(m => m.re.test(t)) || null;
}
