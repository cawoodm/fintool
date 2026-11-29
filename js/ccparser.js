// Layout-aware parser for credit-card app screenshots (see docs/ocr-spec.md §4).
//
// Input: OCR words with pixel bounding boxes + image size. We deliberately do
// NOT trust Tesseract's reading order or line grouping — merchant (left) and
// amount (right) often land in different blocks. Instead we regroup words into
// visual rows by vertical overlap, then walk rows top-to-bottom:
//
//   date heading  → sets the current date (Today / Yesterday / 25 November 2026)
//   primary row   → merchant text on the left + billed amount in the right column
//   secondary row → location / "Online transaction" / "Pending transaction",
//                   optionally with a foreign amount ("EUR 16.87") on the right
//
// Anything above the first date heading (status bar, search, logos) is ignored,
// and a heading with no complete transaction below it yields nothing.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];
const MONTH_ABBR = MONTHS.map(m => m.slice(0, 3));

// Default layout profile. Fractions are relative to image width/height.
export const DEFAULT_PROFILE = {
  amountColumnMinX: 0.55, // amount tokens must start right of this
  secondaryMaxGap: 2.2,   // max gap (in median line heights) between primary and its secondary line
  bottomEdge: 0.985,      // rows touching this are flagged as possibly truncated
};

// --- date helpers ---------------------------------------------------------

function pad(n) { return String(n).padStart(2, '0'); }
export function isoDate(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

// captureDate is an ISO string 'YYYY-MM-DD'. Built from parts so no TZ drift.
function fromIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Returns ISO date or null if `text` is not a date heading.
export function parseDateHeading(text, captureDate) {
  const t = text.trim().replace(/[.,:]+$/, '');
  if (/^today$/i.test(t)) return captureDate;
  if (/^yesterday$/i.test(t)) {
    const d = fromIso(captureDate);
    d.setDate(d.getDate() - 1);
    return isoDate(d);
  }
  // "25 November 2026" / "25. Nov 2026" / "Tuesday, 25 November 2026"
  const m = t.match(/(?:^|\s)(\d{1,2})\.?\s+([A-Za-z]{3,})\.?\s+(\d{4})$/);
  if (m) {
    const word = m[2].toLowerCase();
    let mi = MONTHS.indexOf(word);
    if (mi < 0) mi = MONTH_ABBR.indexOf(word.slice(0, 3));
    const day = Number(m[1]);
    if (mi >= 0 && day >= 1 && day <= 31) {
      const d = new Date(Number(m[3]), mi, day);
      if (d.getMonth() === mi) return isoDate(d);
    }
  }
  return null;
}

// --- amount helpers -------------------------------------------------------

// Billed amount, optionally with currency prefix/suffix: "63.90", "CHF 63.90",
// "-1'234.50", "+12.00". Returns { value: '63.90', refund } or null.
const AMOUNT_RE = /^(?:([A-Z]{3})\s*)?([+\-−–]?)\s*(\d{1,3}(?:['’ ,]\d{3})*|\d+)[.,](\d{2})(?:\s*([A-Z]{3}))?$/;

export function parseAmount(text) {
  const m = text.trim().match(AMOUNT_RE);
  if (!m) return null;
  const intPart = m[3].replace(/['’ ,]/g, '');
  return {
    value: `${Number(intPart)}.${m[4]}`,
    currency: m[1] || m[5] || null,
    // Purchases are often shown unsigned or with "-". An explicit "+" is a credit/refund.
    refund: m[2] === '+',
    sign: m[2] === '+' ? '+' : m[2] ? '-' : '', // '' = no sign shown/recognised
  };
}

// --- geometry -------------------------------------------------------------

// Group words into visual rows by vertical overlap. Words: { text, x0, y0, x1, y1 }.
export function groupRows(words) {
  const sorted = words
    .filter(w => w.text && w.text.trim())
    .slice()
    .sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const rows = [];
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    const row = rows.find(r => cy >= r.y0 && cy <= r.y1) // centre inside the row band
      || rows.find(r => {
        const overlap = Math.min(r.y1, w.y1) - Math.max(r.y0, w.y0);
        return overlap > 0.5 * Math.min(r.y1 - r.y0, w.y1 - w.y0);
      });
    if (row) {
      row.words.push(w);
      row.y0 = Math.min(row.y0, w.y0);
      row.y1 = Math.max(row.y1, w.y1);
    } else {
      rows.push({ words: [w], y0: w.y0, y1: w.y1 });
    }
  }
  for (const r of rows) r.words.sort((a, b) => a.x0 - b.x0);
  rows.sort((a, b) => a.y0 - b.y0);
  return rows;
}

const joinText = ws => ws.map(w => w.text).join(' ').replace(/\s+/g, ' ').trim();

// Split a row into left text and a right-column amount (if any). The amount is
// taken from the trailing words that start in the amount column.
function splitRow(row, width, profile) {
  const minX = profile.amountColumnMinX * width;
  const right = [];
  for (let i = row.words.length - 1; i >= 0; i--) {
    const w = row.words[i];
    if (w.x0 < minX) break;
    right.unshift(w);
  }
  // Try longest trailing run that parses as an amount ("CHF 63.90" or "63.90").
  for (let k = 0; k < right.length; k++) {
    const tail = right.slice(k);
    const amt = parseAmount(joinText(tail));
    if (amt) {
      const leftWords = row.words.slice(0, row.words.length - tail.length);
      return { left: joinText(leftWords), amount: amt, amountText: joinText(tail) };
    }
  }
  return { left: joinText(row.words), amount: null, amountText: '' };
}

const PENDING_RE = /^pending(\s+transaction)?$/i;
const NOISE_RE = /^[\W_]+$/; // stray icon glyphs

function cleanMerchant(s) {
  // Strip leading logo-glyph noise ("@ ", "| ", "© ") OCR often picks up from icons.
  return s.replace(/^(?:[^A-Za-z0-9À-ž]{1,3}\s+)+/, '').trim();
}

// Main entry. Returns { transactions: [...], rows } — rows for debugging.
export function parseScreenshot(ocr, opts = {}) {
  const rows = groupRows(ocr.words);
  const layout = detectLayout(rows, ocr.width);
  if (layout === 'spark') return parseSpark(ocr, rows, opts);
  if (layout === 'sgkb') return parseSgkb(ocr, rows, opts);
  return parseCard(ocr, rows, opts);
}

// --- layout detection --------------------------------------------------------

// SGKB (St.Galler Kantonalbank) account list: the line under each payee starts with the
// booking date, e.g. "27.11.2026 • Inland Zahlung E-Banking / Re…".
const SGKB_DATE_LINE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\b\s*(?:[•·*»«¢e°o.,-]\s+)?(.*)$/;

export function detectLayout(rows, width = 0) {
  if (width && sparkDateRows(rows, width).length >= 2 && rows.some(r => SPARK_AMOUNT.test(joinText(r.words)))) return 'spark';
  const dateLines = rows.filter(r => SGKB_DATE_LINE.test(joinText(r.words))).length;
  return dateLines >= 2 ? 'sgkb' : 'card';
}

// --- card app layout (date headings → merchant + amount → secondary) -------

function parseCard({ width, height }, rows, { captureDate, currency = 'CHF', profile = DEFAULT_PROFILE } = {}) {
  if (!captureDate) throw new Error('captureDate is required');
  const heights = rows.map(r => r.y1 - r.y0).sort((a, b) => a - b);
  const lineH = heights.length ? heights[Math.floor(heights.length / 2)] : 20;

  const txs = [];
  let date = null;
  let current = null; // last primary transaction (awaiting secondary line)

  for (const row of rows) {
    const { left, amount, amountText } = splitRow(row, width, profile);
    const full = joinText(row.words);

    const heading = !amount ? parseDateHeading(full, captureDate) : null;
    if (heading) {
      date = heading;
      current = null;
      continue;
    }
    if (!date) continue; // above the first heading: status bar, search, etc.
    if (!left && !amount) continue;
    if (NOISE_RE.test(full)) continue;

    const gapOk = current && (row.y0 - current._y1) <= profile.secondaryMaxGap * lineH;
    // A foreign amount line looks like "Online transaction   EUR 16.87" — amount
    // with an explicit currency different from billing currency.
    const isForeign = amount && amount.currency && amount.currency !== currency;

    if (current && gapOk && (!amount || isForeign) && !current._secondaryDone) {
      // Secondary line for the preceding merchant.
      if (PENDING_RE.test(left)) {
        current.status = 'pending';
      } else if (left && !current.details) {
        current.details = left;
      }
      if (isForeign && !current.original_amount) {
        current.original_amount = amount.value;
        current.original_currency = amount.currency;
      }
      current._y1 = row.y1;
      current._secondaryLines = (current._secondaryLines || 0) + 1;
      if (current._secondaryLines >= 2) current._secondaryDone = true;
      continue;
    }

    if (amount && left && !isForeign) {
      const merchant = cleanMerchant(left);
      current = {
        date,
        merchant,
        amount: amount.refund ? `-${amount.value}` : amount.value,
        currency,
        original_amount: '',
        original_currency: '',
        details: '',
        status: 'unknown',
        warnings: [],
        _y1: row.y1,
        _raw: `${full}`,
      };
      if (amount.currency && amount.currency !== currency) {
        current.warnings.push(`Amount shown in ${amount.currency}`);
      }
      if (row.y1 >= profile.bottomEdge * height) current.warnings.push('Row touches bottom edge — may be truncated');
      txs.push(current);
      continue;
    }

    // Merchant without a parsable amount (cut off, or OCR missed it): do not invent it.
    current = null;
  }

  const transactions = txs.map(({ _y1, _raw, _secondaryDone, _secondaryLines, ...t }) => t);
  return { transactions, layout: 'card', source: null, rows: rows.map(r => joinText(r.words)) };
}

// --- SGKB account layout ------------------------------------------------------
//
//   Hans Muster                             - 1'000.00  >
//   27.11.2026 • Inland Zahlung E-Banking / Re…
//
// Outgoing ("-") amounts are stored positive and incoming ("+") negative, matching the
// existing SGKB rows in payments.csv. Text is "<descriptor> <payee>" like the bank export.

// SGKB shows "+" for money in and "−" for money out. payments.csv uses the opposite
// convention (positive = money out, negative = money in), so the sign is reversed.
function sgkbAmount(amount) {
  return amount.sign === '+' ? `-${amount.value}` : amount.value;
}

const CHEVRON = /^[>›»)\]}|]+$/;

// Drop truncated tail ("Re...", "185…", "...") and trailing separators.
function stripTruncation(s) {
  return s.replace(/\s*\S*(?:\.{3}|…)$/, '')
    .replace(/[\s/•·*-]*Ref\.?-?Nr\.?$/i, '') // reference label whose number was cut off
    .replace(/[\s/•·*-]+$/, '').trim();
}

function parseSgkb({ width, height }, rows, { profile = DEFAULT_PROFILE, currency = 'CHF' } = {}) {
  const txs = [];
  let current = null;
  // A line with only a payee (no amount): if the amount sits a little lower — vertically
  // centred between payee and date line — the next, amount-only line belongs to it.
  let payeeOnly = null;
  const heights = rows.map(r => r.y1 - r.y0).sort((a, b) => a - b);
  const lineH = heights.length ? heights[Math.floor(heights.length / 2)] : 20;
  for (const row of rows) {
    const words = row.words.slice();
    while (words.length && CHEVRON.test(words.at(-1).text)) words.pop(); // row chevron
    if (!words.length) continue;
    const full = joinText(words);
    const dm = full.match(SGKB_DATE_LINE);
    if (dm) {
      if (current && !current.date) {
        const d = new Date(Number(dm[3]), Number(dm[2]) - 1, Number(dm[1]));
        if (d.getDate() === Number(dm[1])) current.date = isoDate(d);
        current.details = stripTruncation(dm[4] || '');
        if (row.y1 >= profile.bottomEdge * height) current.warnings.push('Row touches bottom edge — may be truncated');
      }
      current = null;
      continue;
    }
    let { left, amount } = splitRow({ ...row, words }, width, profile);
    const above = payeeOnly && row.y0 - payeeOnly.y1 < lineH ? payeeOnly.text : '';
    payeeOnly = null;
    if (amount && !left && above) left = above;
    if (amount && left) {
      current = {
        merchant: left, amount: sgkbAmount(amount),
        date: '', details: '', warnings: amount.sign ? [] : ['Sign (+/−) not recognised — saved as money out; check it'],
      };
      txs.push(current);
      continue;
    }
    // Payee with something amount-like on the right that doesn't parse — typically OCR
    // dropped the decimal point ("+3000" for "+ 30.00"). SGKB always shows exactly two
    // decimals, so the last two digits are the cents; the row is flagged for checking.
    const tail = words.filter(w => w.x0 >= profile.amountColumnMinX * width).map(w => w.text).join(' ');
    const tm = tail.match(/^([+\-−–])\s*([\d'’.,]+)$/);
    if (tm) {
      const leftText = joinText(words.filter(w => w.x0 < profile.amountColumnMinX * width)) || above;
      const digits = tm[2].replace(/\D/g, '');
      let amount = '';
      let warning = `Amount unreadable ("${tail}") — please enter it`;
      if (digits.length >= 3) {
        const value = `${Number(digits.slice(0, -2))}.${digits.slice(-2)}`;
        amount = sgkbAmount({ sign: tm[1] === '+' ? '+' : '-', value });
        warning = `Decimal point not read ("${tail}") — assumed ${tm[1] === '+' ? '+' : '−'} ${value}; check it`;
      }
      current = { merchant: leftText, amount, date: '', details: '', warnings: [warning] };
      txs.push(current);
      continue;
    }
    // Title, month heading, or a payee whose amount follows on the next line.
    if (!amount && words.every(w => w.x0 < profile.amountColumnMinX * width)) payeeOnly = { text: full, y1: row.y1 };
    current = null;
  }
  const transactions = txs
    .filter(t => t.date) // never invent a date
    .map(t => ({
      date: t.date,
      merchant: [t.details, t.merchant].filter(Boolean).join(' '),
      amount: t.amount,
      currency,
      original_amount: '',
      original_currency: '',
      details: '',
      status: 'posted',
      warnings: t.warnings,
    }));
  return { transactions, layout: 'sgkb', source: 'SGKB', rows: rows.map(r => joinText(r.words)) };
}

// --- Sparkasse app ("Transaction search") ------------------------------------
//
//   (icon)  26.11.2026
//           Sophia Muster                 ← payee (may wrap onto 2 lines)
//           payday                        ← purpose, often cut off with "…"
//                                 −890,00 €   (money in: no sign, in a green pill)
//
// Amounts are EUR, German format. Stored like the existing SPARK rows: the EUR value as is,
// money out positive, money in negative. Text = payee + purpose (truncated tail dropped).

const SPARK_AMOUNT = /^([+\-−–]?)\s*(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})\s*€$/;
// DD.MM.YYYY; OCR sometimes drops the first dot ("2711.2026").
const DATE_ONLY = /^(\d{2})\.?(\d{2})\.(\d{4})$/;

// Left edge of the text column: just left of where the card dates start. Words further
// left are the round icon (OCR noise like "/7", "©.", "S").
function sparkTextX(rows, width) {
  const xs = rows.flatMap(r => r.words.filter(w => DATE_ONLY.test(w.text)).map(w => w.x0)).sort((a, b) => a - b);
  const median = xs.length ? xs[Math.floor(xs.length / 2)] : 0.16 * width;
  return median - 0.025 * width;
}

function sparkWords(row, textX) {
  return row.words.filter(w => w.x0 >= textX);
}

// Rows that are just a date (in the text column) — the first line of every card.
function sparkDateRows(rows, width) {
  const textX = sparkTextX(rows, width);
  return rows.filter(r => {
    const ws = sparkWords(r, textX);
    return ws.length === 1 && DATE_ONLY.test(ws[0].text);
  });
}

function parseSpark({ width, height }, rows, { profile = DEFAULT_PROFILE } = {}) {
  const txs = [];
  let current = null;
  const textX = sparkTextX(rows, width);
  for (const row of rows) {
    const ws = sparkWords(row, textX);
    if (!ws.length) continue;
    const text = joinText(ws);
    if (ws.length === 1 && DATE_ONLY.test(ws[0].text)) {
      // The previous card ended without a readable amount (OCR missed it): keep it, to be filled in.
      if (current?.lines.length) {
        current.amount = '';
        current.warnings.push('Amount not read — please enter it (− in the app = money out)');
        // Where the amount should be (right half, between the card's text and the next
        // card) — the importer re-reads just this area (see amountRegions).
        current.amountRegion = { x0: Math.round(0.4 * width), y0: current.lastY1 + 2, x1: width, y1: Math.max(current.lastY1 + 3, row.y0 - 2) };
        txs.push(current);
      }
      const [, d, m, y] = ws[0].text.match(DATE_ONLY);
      const dt = new Date(Number(y), Number(m) - 1, Number(d));
      current = dt.getDate() === Number(d) ? { date: isoDate(dt), lines: [], warnings: [] } : null;
      continue;
    }
    if (!current) continue;
    const am = text.match(SPARK_AMOUNT);
    if (am) {
      const value = `${Number(am[2].replace(/\./g, ''))}.${am[3]}`;
      // "−" = money out → positive; no sign (green pill) = money in → negative.
      current.amount = am[1] ? value : `-${value}`;
      if (row.y1 >= profile.bottomEdge * height) current.warnings.push('Row touches bottom edge — may be truncated');
      txs.push(current);
      current = null;
      continue;
    }
    const line = cleanMerchant(text);
    if (line && !NOISE_RE.test(line)) { current.lines.push(line); current.lastY1 = row.y1; }
  }
  const transactions = txs.map(t => ({
    date: t.date,
    merchant: sparkText(t.lines),
    amount: t.amount,
    currency: 'EUR',
    original_amount: '',
    original_currency: '',
    details: '',
    status: 'posted',
    warnings: t.warnings,
    ...(t.amountRegion ? { amountRegion: t.amountRegion } : {}),
  }));
  return { transactions, layout: 'spark', source: 'SPARK', rows: rows.map(r => joinText(r.words)) };
}

// Regions (OCR image coordinates) where a Sparkasse card's amount wasn't recognised.
// Tesseract's page layout analysis occasionally skips a lone amount line; read on its own
// (a crop of just that area) it is recognised fine.
export function amountRegions(parsed) {
  return (parsed.transactions || []).map(t => t.amountRegion).filter(Boolean);
}

// From the words OCR found in such a crop, keep only rows that are a Sparkasse amount
// ("−1.200,00 €"), so card borders or cut-off text can't leak into a transaction.
export function sparkAmountWords(words) {
  const out = [];
  for (const r of groupRows(words)) {
    // The amount may share its line with a stray glyph (card border, cut-off text):
    // take the longest run of words that is exactly an amount.
    let best = null;
    for (let i = 0; i < r.words.length; i++) {
      for (let j = r.words.length; j > i; j--) {
        const run = r.words.slice(i, j);
        if (SPARK_AMOUNT.test(joinText(run)) && (!best || run.length > best.length)) best = run;
      }
    }
    if (best) out.push(...best);
  }
  return out;
}

// Payee + purpose; the purpose's cut-off tail ("08.11…", "UH…") and a dangling "DATUM"
// label are dropped.
function sparkText(lines) {
  const out = lines.slice();
  if (out.length > 1) {
    const last = out.pop();
    const purpose = /(?:\.{3}|…)$/.test(last) ? last.replace(/\s*\S*(?:\.{3}|…)$/, '').replace(/\s*\bDATUM$/, '').trim() : last;
    if (purpose) out.push(purpose);
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

// The Text a parsed transaction gets in the import dialog / payments.csv: all recognised
// text (merchant, location or descriptor, foreign amount) joined with spaces.
export function transactionText(t) {
  const parts = [t.merchant, t.details];
  if (t.original_amount) parts.push(`${t.original_currency} ${t.original_amount}`);
  return parts.filter(Boolean).join(' ');
}
