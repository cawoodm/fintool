// Thin wrapper around localStorage. All fintool keys live under the /fintool/ prefix
// so the namespace is easy to audit, clear, or migrate as a unit.

const PREFIX = '/fintool/';

export function getItem(key) {
  return localStorage.getItem(PREFIX + key);
}

export function setItem(key, value) {
  localStorage.setItem(PREFIX + key, value);
}

export function removeItem(key) {
  localStorage.removeItem(PREFIX + key);
}

// Demo mode: the demo data replaced the data in this browser. While it's on, nothing is
// read from or written to the GitHub data folder (auto-sync paused, saves stay local), so
// demo rows can never reach the real repository and the real files can't overwrite the demo.
export function isDemoMode() { return getItem('demo_mode') === '1'; }
export function setDemoMode(on) { if (on) setItem('demo_mode', '1'); else removeItem('demo_mode'); }
