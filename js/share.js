// Config share link: encode the user's stored GitHub URL/PAT + LLM API keys into a
// base64url payload carried in the URL hash, and decode it back. Pure & network-free.
import { getItem, setItem } from './storage.js';

export const SHARE_KEYS = ['github_url', 'github_pat', 'anthropic_key', 'openrouter_key'];

export function collectConfig() {
  const out = {};
  for (const k of SHARE_KEYS) {
    const v = getItem(k);
    if (v) out[k] = v;
  }
  return out;
}

// UTF-8-safe base64url (no '+' '/' '=' — all hash-safe).
function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(b64url) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeConfig(obj) {
  return toBase64Url(JSON.stringify({ v: 1, ...obj }));
}

export function buildShareUrl(obj) {
  return `${location.origin}${location.pathname}#cfg=${encodeConfig(obj)}`;
}

export function decodeConfig(hash) {
  if (!hash) return null;
  const raw = String(hash).startsWith('#') ? String(hash).slice(1) : String(hash);
  if (!raw.startsWith('cfg=')) return null;
  const payload = raw.slice('cfg='.length);
  try {
    const obj = JSON.parse(fromBase64Url(payload));
    if (!obj || obj.v !== 1) return null;
    const out = {};
    for (const k of SHARE_KEYS) {
      if (typeof obj[k] === 'string' && obj[k]) out[k] = obj[k];
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

export function diffConfig(incoming) {
  const res = { new: [], overwrite: [], unchanged: [] };
  for (const k of Object.keys(incoming)) {
    const cur = getItem(k);
    if (cur == null || cur === '') res.new.push(k);
    else if (cur === incoming[k]) res.unchanged.push(k);
    else res.overwrite.push(k);
  }
  return res;
}

export function maskValue(key, value) {
  // The GitHub URL and token are shown in plain text so you can see exactly which
  // token a share link carries; the LLM API keys stay masked.
  if (key === 'github_url' || key === 'github_pat') return value;
  const s = String(value);
  if (s.length <= 8) return '•••';
  return `${s.slice(0, 4)}•••${s.slice(-4)}`;
}

// --- keeping the link in the address bar ------------------------------------------------
//
// The #cfg= link stays in the URL while it matches the saved settings, so "Add to Home
// Screen" (which saves the current URL) keeps the credentials. It is removed as soon as
// it no longer matches — a setting (e.g. the token) was changed, or the link was declined
// — so a stale link can never put old values back. Links already handled in this browser
// are remembered (by a hash, not the secrets) and never prompt again.

const SEEN_KEY = 'share_links_seen';

// Short fingerprint of a #cfg= payload (FNV-1a) — stored instead of the link itself.
export function shareLinkId(hash) {
  const s = String(hash || '').replace(/^#/, '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function seenShareLink(id) {
  try { return (JSON.parse(getItem(SEEN_KEY) || '[]') || []).includes(id); } catch { return false; }
}

export function rememberShareLink(id) {
  let list = [];
  try { list = JSON.parse(getItem(SEEN_KEY) || '[]') || []; } catch { list = []; }
  if (!list.includes(id)) list.push(id);
  setItem(SEEN_KEY, JSON.stringify(list.slice(-20)));
}

// True when a link's values are no longer what this browser has saved.
export function shareLinkOutdated(incoming) {
  return Object.keys(incoming || {}).some(k => (getItem(k) || '') !== incoming[k]);
}

export function clearShareHash() {
  history.replaceState(null, '', location.pathname + location.search);
}

// Call after a shared setting changed: drop the #cfg= link if it no longer matches.
export function dropShareHashIfOutdated() {
  if (typeof location === 'undefined') return;
  const incoming = decodeConfig(location.hash);
  if (incoming && shareLinkOutdated(incoming)) clearShareHash();
}
