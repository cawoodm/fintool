import { getItem, setItem } from './storage.js';
import { parsePayments, appendToCsvText, indexPayments, findDuplicates,
  utf8ToBase64, base64ToUtf8 } from './paymentrows.js';

// GitHub directory CSV source.
//
// Parses a github.com "tree" (directory) URL and pulls the three FinTool CSVs
// via the GitHub Contents API. The Contents API is the right tool here because:
//   - it is CORS-enabled (Access-Control-Allow-Origin: *), unlike
//     raw.githubusercontent.com for PRIVATE repos;
//   - it works for private repos when given a Personal Access Token;
//   - with the "application/vnd.github.raw" Accept header it returns the file
//     body as plain text (no base64 decoding needed).
//
// Public repos work without a token (60 req/hr unauthenticated is ample for 3 files).

const API = 'https://api.github.com';

// Strip whitespace and invisible characters (zero-width space/joiners, BOM) that
// copy/paste on phones can add — any of them makes GitHub answer 401.
export function cleanToken(pat) {
  return String(pat ?? '').replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, '');
}

// Tokens GitHub answered 401 for, remembered (as a short hash, not the token) so a
// share link can't silently restore a dead token. A later success un-rejects it.
const REJECTED_KEY = 'github_pat_rejected';
function tokenId(pat) {
  let h = 5381;
  for (const c of cleanToken(pat)) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}
function rejectedIds() {
  try { return JSON.parse(getItem(REJECTED_KEY) || '[]'); } catch { return []; }
}
export function isRejectedToken(pat) {
  return !!cleanToken(pat) && rejectedIds().includes(tokenId(pat));
}
function noteTokenResult(pat, status) {
  if (!cleanToken(pat)) return;
  const id = tokenId(pat);
  const ids = rejectedIds().filter(x => x !== id);
  if (status === 401) ids.push(id);
  else if (status >= 400) return; // other errors say nothing about the token itself
  try { setItem(REJECTED_KEY, JSON.stringify(ids.slice(-20))); } catch { /* storage full/blocked */ }
}

// Short, recognisable form of a token for error messages: "github_pat_11AA…hlYm (93 chars)".
export function tokenFingerprint(pat) {
  const t = cleanToken(pat);
  if (!t) return '(no token)';
  return t.length > 20 ? `${t.slice(0, 15)}…${t.slice(-4)} (${t.length} chars)` : `${t.length} chars`;
}

// Turn a GitHub error response into a one-line detail the user can act on:
//   "GitHub said: 401 Unauthorized — Bad credentials (docs: https://…)"
// Includes `message`, any `errors[]` entries and `documentation_url`; falls
// back to the raw body (trimmed) when it isn't JSON.
export function githubErrorDetail(status, statusText, bodyText) {
  let json = null;
  try { json = bodyText ? JSON.parse(bodyText) : null; } catch { /* not JSON */ }
  const parts = [];
  if (json && typeof json === 'object') {
    if (json.message) parts.push(String(json.message));
    for (const e of Array.isArray(json.errors) ? json.errors : []) {
      if (typeof e === 'string') parts.push(e);
      else if (e && typeof e === 'object') {
        parts.push([e.resource, e.field, e.code, e.message].filter(Boolean).join(' '));
      }
    }
  } else if (bodyText && bodyText.trim()) {
    parts.push(bodyText.trim().replace(/\s+/g, ' ').slice(0, 300));
  }
  const head = `GitHub said: ${status}${statusText ? ` ${statusText}` : ''}`;
  const docs = json?.documentation_url ? ` (docs: ${json.documentation_url})` : '';
  return parts.length ? `${head} — ${parts.join('; ')}${docs}` : `${head}${docs}`;
}

// The files FinTool needs — the parsers (parsers.js) require these. Categories are
// calculated from them (js/categories.js); mappings.csv and reasons.csv are optional.
const FILES = ['income.csv', 'payments.csv'];
const OPTIONAL_FILES = ['mappings.csv', 'reasons.csv'];

// Parse a github.com URL into { owner, repo, branch, path }.
// Accepts a directory "tree" URL, e.g.
//   https://github.com/cawoodm/my-data/tree/main/fintool/data
// and a bare repo URL (branch defaults to "main", path to "").
export function parseGithubUrl(url) {
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    throw new Error('Not a valid URL.');
  }
  if (u.hostname !== 'github.com') {
    throw new Error('Expected a github.com URL, e.g. https://github.com/owner/repo/tree/main/path');
  }
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error('URL must include an owner and repository, e.g. github.com/owner/repo/tree/main/path');
  }
  const [owner, repo, kind, branch, ...rest] = parts;
  if (kind && kind !== 'tree') {
    throw new Error(`Unsupported GitHub URL — link to a directory ("/tree/<branch>/<path>"), not "/${kind}/…".`);
  }
  return {
    owner,
    repo,
    branch: branch || 'main',
    path: rest.join('/'),
  };
}

export async function fetchOne(loc, file, pat) {
  const dir = loc.path ? `${loc.path}/` : '';
  // No token → public repo: read the file from raw.githubusercontent.com. It has no API
  // rate limit (anonymous API calls are limited to 60/hour per IP, shared by everyone on
  // the same network) and allows browser requests (CORS). It may lag a few minutes behind.
  if (!cleanToken(pat)) {
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}/${loc.branch.split('/').map(encodeURIComponent).join('/')}/${encPath(dir + file)}`;
    let res;
    try {
      res = await fetch(rawUrl, { cache: 'no-store' });
    } catch (e) {
      throw new Error(`Can't reach raw.githubusercontent.com while fetching ${file} (${e.message}) — offline or blocked.`);
    }
    if (res.ok) return res.text();
    if (res.status === 404) {
      const where = `${loc.owner}/${loc.repo}/${loc.path ? loc.path + '/' : ''}${file}@${loc.branch}`;
      throw new Error(`${file} not found at ${where} (or the repo is private — add a token below).`);
    }
    throw new Error(`Failed to fetch ${file} from GitHub (${res.status} ${res.statusText}).`);
  }
  const apiUrl =
    `${API}/repos/${loc.owner}/${loc.repo}/contents/${encodeURI(dir + file)}` +
    `?ref=${encodeURIComponent(loc.branch)}`;
  const headers = { Accept: 'application/vnd.github.raw' };
  pat = cleanToken(pat);
  if (pat) headers.Authorization = `Bearer ${pat}`;

  let res;
  try {
    res = await fetch(apiUrl, { headers, cache: 'no-store' });
  } catch (e) {
    throw new Error(`Can't reach api.github.com while fetching ${file} (${e.message}) — offline, blocked by a content blocker/VPN, or the request was cancelled.`);
  }
  noteTokenResult(pat, res.status);
  if (res.ok) return res.text();

  let body = '';
  try { body = await res.text(); } catch { /* no body */ }
  const detail = githubErrorDetail(res.status, res.statusText, body);
  if (res.status === 404) {
    const where = `${loc.owner}/${loc.repo}/${loc.path ? loc.path + '/' : ''}${file}@${loc.branch}`;
    throw new Error(`${file} not found at ${where} (or the repo is private — add a token below).\n${detail}`);
  }
  if (res.status === 401) {
    throw new Error(`GitHub rejected the token for ${file} — it is invalid, revoked or expired.\nToken sent: ${tokenFingerprint(pat)}\n${detail}`);
  }
  if (res.status === 403 || res.status === 429) {
    throw new Error(
      (pat
        ? `Access denied for ${file}. Check the token has Contents: Read on this repo, or that the rate limit isn't exhausted.`
        : `Access denied for ${file}. Add a Personal Access Token for private repos or if rate-limited.`) + `\n${detail}`
    );
  }
  throw new Error(`Failed to fetch ${file}.\n${detail}`);
}

// List the data folder: { 'payments.csv': '<blob sha>', … } for the three CSVs.
// One request — used by auto-sync to see whether anything changed.
export async function listDataFolder(loc, pat) {
  const dir = loc.path ? encPath(loc.path) : '';
  const url = `${API}/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}/contents/${dir}?ref=${encodeURIComponent(loc.branch)}`;
  const { res, json, text, token } = await gh('GET', url, pat);
  if (!res.ok) throw fail(res, text, `listing ${loc.path || '/'}`, token);
  if (!Array.isArray(json)) throw new GithubError(`${loc.path} is not a folder.`, { kind: 'other' });
  const out = {};
  for (const e of json) if ((FILES.includes(e.name) || OPTIONAL_FILES.includes(e.name)) && e.type === 'file') out[e.name] = e.sha;
  return out;
}

// An optional file from the data folder: its text, or null when it doesn't exist.
export async function fetchOptional(loc, file, pat) {
  try { return await fetchOne(loc, file, pat); }
  catch (e) { if (/not found/i.test(e.message)) return null; throw e; }
}

// Optional mappings.csv from the same folder: its text, or null when it doesn't exist.
export async function fetchMappings(loc, pat) {
  try { return await fetchOne(loc, 'mappings.csv', pat); }
  catch (e) { if (/not found/i.test(e.message)) return null; throw e; }
}

// Fetch the three CSVs from a GitHub directory URL. Returns { income, categories,
// payments } text blobs. Does NOT touch storage — the caller validates and saves.
export async function fetchGithubCsvs(url, pat) {
  const loc = parseGithubUrl(url);
  const [income, payments, mappings, reasons] = await Promise.all([
    ...FILES.map((f) => fetchOne(loc, f, pat)),
    fetchMappings(loc, pat).catch(() => null), // optional — never fails the import
    fetchOptional(loc, 'reasons.csv', pat).catch(() => null),
  ]);
  return { income, payments, mappings, reasons };
}

// ---------------------------------------------------------------------------
// Write path: append credit-card transactions to a monthly CSV via the
// Contents API (GET → merge → PUT with blob SHA as optimistic lock).
// ---------------------------------------------------------------------------

const API_VERSION = '2022-11-28';
const encPath = p => p.split('/').filter(Boolean).map(encodeURIComponent).join('/');

export class GithubError extends Error {
  constructor(message, { status, kind, detail } = {}) {
    super(message);
    this.status = status;
    this.detail = detail || ''; // GitHub's own message from the response body
    this.kind = kind; // 'auth' | 'permission' | 'rate' | 'notfound' | 'conflict' | 'network' | 'review' | 'other'
  }
}

async function gh(method, url, pat, body) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
  };
  pat = cleanToken(pat);
  if (pat) headers.Authorization = `Bearer ${pat}`;
  if (body) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch (e) {
    throw new GithubError(`Can't reach api.github.com (${e.message}) — offline, blocked by a content blocker/VPN, or the request was cancelled.`, { kind: 'network' });
  }
  noteTokenResult(pat, res.status);
  let text = '';
  try { text = await res.text(); } catch { /* no body */ }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { res, json, text, token: tokenFingerprint(pat) };
}

function fail(res, text, what, token) {
  const detail = `${res.status === 401 && token ? `\nToken sent: ${token}` : ''}\n${githubErrorDetail(res.status, res.statusText, text)}`;
  const opts = kind => ({ status: res.status, kind, detail });
  if (res.status === 401) return new GithubError(`GitHub rejected the token ${what} — it is invalid, revoked or expired. Update it in Import → GitHub.${detail}`, opts('auth'));
  if (res.status === 403 || res.status === 429) {
    if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      const when = reset ? ` Try again after ${new Date(reset).toLocaleTimeString()}.` : '';
      return new GithubError(`GitHub rate limit reached.${when}${detail}`, opts('rate'));
    }
    return new GithubError(`Permission denied ${what}. The token needs Contents: read & write on this repo; branch protection may also block direct commits.${detail}`, opts('permission'));
  }
  if (res.status === 404) return new GithubError(`Not found ${what}. Check owner/repo/branch, and that the token can access this repo.${detail}`, opts('notfound'));
  if (res.status === 409) return new GithubError(`Conflict ${what}.${detail}`, opts('conflict'));
  if (res.status === 422) return new GithubError(`GitHub refused the change ${what}.${detail}`, opts('other'));
  return new GithubError(`GitHub error ${what}.${detail}`, opts('other'));
}

// Verify the repo is reachable, PRIVATE, and the token can push.
export async function checkWritableRepo(loc, pat) {
  if (!cleanToken(pat)) throw new GithubError('A GitHub token is required to write. Add one in Import → GitHub.', { kind: 'auth' });
  const { res, json, text, token } = await gh('GET', `${API}/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}`, pat);
  if (!res.ok) throw fail(res, text, `for repo ${loc.owner}/${loc.repo}`, token);
  if (!json.private) throw new GithubError(`${loc.owner}/${loc.repo} is public — refusing to write financial data to it.`, { kind: 'permission' });
  if (json.permissions && !json.permissions.push) throw new GithubError(`Token has no write access to ${loc.owner}/${loc.repo}.`, { kind: 'permission' });
  return json;
}

// Returns { sha, text } or null when the file does not exist. Only call after
// checkWritableRepo so a 404 really means "missing file", not "no access".
export async function getRepoFile(loc, path, pat) {
  const url = `${API}/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}/contents/${encPath(path)}?ref=${encodeURIComponent(loc.branch)}`;
  const { res, json, text, token } = await gh('GET', url, pat);
  if (res.status === 404) return null;
  if (!res.ok) throw fail(res, text, `reading ${path}`, token);
  if (Array.isArray(json) || json.type !== 'file') throw new GithubError(`${path} is not a file.`, { kind: 'other' });
  if (json.content == null || json.encoding !== 'base64') {
    throw new GithubError(`${path} is too large for the Contents API (>1 MB). Split the ledger.`, { kind: 'other' });
  }
  return { sha: json.sha, text: base64ToUtf8(json.content), size: json.size };
}

async function putRepoFile(loc, path, pat, { text, sha, message }) {
  const url = `${API}/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}/contents/${encPath(path)}`;
  const body = { message, content: utf8ToBase64(text), branch: loc.branch };
  if (sha) body.sha = sha;
  const { res, json, text: resText, token } = await gh('PUT', url, pat, body);
  if (res.ok) return json;
  // Stale SHA: 409, or 422 complaining about sha (file created concurrently).
  if (res.status === 409 || (res.status === 422 && /sha/i.test(json?.message || ''))) {
    throw new GithubError('File changed on GitHub since it was read.', { status: res.status, kind: 'conflict' });
  }
  throw fail(res, resText, `writing ${path}`, token);
}

// Path of payments.csv inside the configured data folder.
export function paymentsPath(loc) {
  return loc.path ? `${loc.path}/payments.csv` : 'payments.csv';
}

// Append `records` (payments.csv objects) to payments.csv on GitHub.
// `rows` are the matching review rows (ISO date + amount); `reviewedCount` is
// how many data rows the file had when the user reviewed duplicates. Rows
// appended after that are re-checked for date+amount matches.
// Existing bytes are preserved: new lines are appended to the raw text.
// Retries at most 3 times on stale SHA / ambiguous network failure.
// Returns { text, commitUrl, added, size } where text is the new full file.
export async function appendPayments(loc, pat, records, { rows = [], reviewedCount = null, message } = {}) {
  const path = paymentsPath(loc);
  let lastErr;
  let pendingBlock = null; // block sent in a PUT whose response was lost
  for (let attempt = 0; attempt < 4; attempt++) {
    const file = await getRepoFile(loc, path, pat);
    if (!file) throw new GithubError(`${path} not found on ${loc.branch}. Import it once via Import → GitHub first.`, { kind: 'notfound' });

    // A previous PUT may have succeeded even though we never saw the response.
    if (pendingBlock && file.text.endsWith(pendingBlock)) {
      return { text: file.text, commitUrl: null, added: records.length, size: file.size, path };
    }
    pendingBlock = null;

    const existing = parsePayments(file.text);
    if (reviewedCount != null && existing.length > reviewedCount) {
      // Rows appended by someone else since review: matches need a fresh review.
      const fresh = existing.slice(reviewedCount);
      if (findDuplicates(rows, indexPayments(fresh)).some(d => d.existing.length)) {
        throw new GithubError(`${path} received matching date+amount rows from elsewhere since you reviewed — review again before saving.`, { kind: 'review' });
      }
    }

    const { text, block } = appendToCsvText(file.text, records);
    try {
      const json = await putRepoFile(loc, path, pat, {
        text,
        sha: file.sha,
        message: message || `Import ${records.length} transaction${records.length === 1 ? '' : 's'} from screenshot`,
      });
      return {
        text,
        commitUrl: json?.commit?.html_url || null,
        added: records.length,
        size: new TextEncoder().encode(text).length,
        path,
      };
    } catch (e) {
      if (e.kind === 'conflict') { lastErr = e; continue; }
      if (e.kind === 'network') { lastErr = e; pendingBlock = block; continue; }
      throw e;
    }
  }
  throw lastErr || new GithubError('Gave up after repeated conflicts.', { kind: 'conflict' });
}

// Diagnose a token against the configured repo without touching any file.
// Returns a human-readable multi-line report (never throws).
export async function testToken(url, pat) {
  const lines = [`Token: ${tokenFingerprint(pat)}`];
  let loc;
  try { loc = parseGithubUrl(url); } catch (e) { return [...lines, `✗ ${e.message}`].join('\n'); }
  if (!cleanToken(pat)) return [...lines, '✗ No token entered.'].join('\n');
  try {
    const { res, json, text } = await gh('GET', `${API}/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}`, pat);
    if (!res.ok) return [...lines, `✗ ${loc.owner}/${loc.repo}: ${githubErrorDetail(res.status, res.statusText, text)}`].join('\n');
    lines.push(`✓ GitHub accepts the token for ${loc.owner}/${loc.repo} (${json.private ? 'private' : 'PUBLIC'} repo)`);
    lines.push(json.permissions?.push ? '✓ Write access (needed to save)' : '✗ No write access — set Contents: Read and write');
    const f = await gh('GET', `${API}/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}/contents/${encPath(paymentsPath(loc))}?ref=${encodeURIComponent(loc.branch)}`, pat);
    lines.push(f.res.ok ? `✓ Can read ${paymentsPath(loc)} on ${loc.branch}` : `✗ ${paymentsPath(loc)}: ${githubErrorDetail(f.res.status, f.res.statusText, f.text)}`);
  } catch (e) {
    lines.push(`✗ ${e.message}`);
  }
  return lines.join('\n');
}

// Append one already-serialised CSV line to `<data folder>/<file>` on GitHub, with
// the same guarantees as appendPayments: fresh read, raw-text append (BOM/CRLF kept),
// SHA-guarded PUT, refetch + retry on conflict, lost-response check.
// `check(text)` runs against the latest file before each attempt and may throw
// (e.g. "a row for that month already exists").
export async function appendCsvLine(loc, pat, file, line, { check, message } = {}) {
  const path = loc.path ? `${loc.path}/${file}` : file;
  let lastErr;
  let pending = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await getRepoFile(loc, path, pat);
    if (!cur) throw new GithubError(`${path} not found on ${loc.branch}.`, { kind: 'notfound' });
    if (pending && cur.text.endsWith(pending)) return { text: cur.text, commitUrl: null, path };
    pending = null;
    if (check) check(cur.text);
    const eol = /\r\n/.test(cur.text) ? '\r\n' : '\n';
    const base = /\r?\n$/.test(cur.text) ? cur.text : cur.text + eol;
    const block = line + eol;
    const text = base + block;
    try {
      const json = await putRepoFile(loc, path, pat, { text, sha: cur.sha, message: message || `Add a row to ${file}` });
      return { text, commitUrl: json?.commit?.html_url || null, path };
    } catch (e) {
      if (e.kind === 'conflict') { lastErr = e; continue; }
      if (e.kind === 'network') { lastErr = e; pending = block; continue; }
      throw e;
    }
  }
  throw lastErr || new GithubError('Gave up after repeated conflicts.', { kind: 'conflict' });
}

// Rewrite `<data folder>/<file>` on GitHub as transform(latestText) → newText, with a
// fresh read and SHA-guarded PUT, retrying on conflict. Returns { text, changed }.
// createIfMissing: a missing file is treated as empty and created.
export async function updateRepoCsv(loc, pat, file, transform, { message, createIfMissing = false } = {}) {
  const path = loc.path ? `${loc.path}/${file}` : file;
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    let cur = await getRepoFile(loc, path, pat);
    if (!cur && createIfMissing) cur = { text: '', sha: undefined, created: true };
    if (!cur) throw new GithubError(`${path} not found on ${loc.branch}.`, { kind: 'notfound' });
    const text = transform(cur.text);
    if (text === cur.text && !cur.created) return { text, changed: false, path };
    try {
      const json = await putRepoFile(loc, path, pat, { text, sha: cur.sha, message: message || `Update ${file}` });
      return { text, changed: true, commitUrl: json?.commit?.html_url || null, path };
    } catch (e) {
      if (e.kind === 'conflict' || e.kind === 'network') { lastErr = e; continue; }
      throw e;
    }
  }
  throw lastErr || new GithubError('Gave up after repeated conflicts.', { kind: 'conflict' });
}
