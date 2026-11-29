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

const csvField = v => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// Add a rule to mappings.csv text (may be empty/missing → file with header is created).
// The rule goes first (right after the header) so it wins over older, broader rules; an
// existing rule with the same `match` (case-insensitive) is replaced. BOM and line
// endings are kept. Returns { text, replaced }.
export function addMappingRule(text, { match, category, subcategory = '' }) {
  match = String(match ?? '').trim();
  category = String(category ?? '').trim();
  subcategory = String(subcategory ?? '').trim();
  if (!match) throw new Error('The match text is empty.');
  if (!category) throw new Error('Choose a category.');
  text = String(text ?? '');
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const eol = /\r\n/.test(body) ? '\r\n' : '\n';
  const lines = body ? body.split(/\r?\n/) : [];
  if (!lines.length || !lines[0].trim()) {
    if (lines.length) lines.shift();
    lines.unshift(MAPPING_COLUMNS.join(','));
  }
  parseMappings(lines[0]); // header check (throws on a foreign file)
  const key = match.toLowerCase();
  let replaced = false;
  const rest = lines.slice(1).filter(l => {
    if (!l.trim()) return true;
    const same = ((parseCsvText(l)[0] || [])[0] || '').trim().toLowerCase() === key;
    if (same) replaced = true;
    return !same;
  });
  if (rest.length && rest[rest.length - 1] !== '') rest.push(''); // keep a final newline
  if (!rest.length) rest.push('');
  const line = [match, category, subcategory].map(csvField).join(',');
  return { text: bom + [lines[0], line, ...rest].join(eol), replaced };
}
