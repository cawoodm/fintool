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
export function parseScreenshot({ words, width, height }, { captureDate, currency = 'CHF', profile = DEFAULT_PROFILE } = {}) {
  if (!captureDate) throw new Error('captureDate is required');
  const rows = groupRows(words);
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
  return { transactions, rows: rows.map(r => joinText(r.words)) };
}
