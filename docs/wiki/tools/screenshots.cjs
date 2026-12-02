// Regenerate the wiki screenshots: the built app (npx vite preview --port 4173) with the
// anonymized demo data and a simulated GitHub (nothing is read from or written to GitHub).
//
//   npx vite build && (npx vite preview --port 4173 &) && node docs/wiki/tools/screenshots.cjs [demo data dir]
//
// The data dir defaults to demo/ (the anonymized demo data in this repo — never real data).
// Import examples use the synthetic test fixtures.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const DATA = process.argv[2] || path.join(__dirname, '..', '..', '..', 'demo');
const OUT = path.join(__dirname, '..', 'img');
fs.mkdirSync(OUT, { recursive: true });
const URL = 'http://localhost:4173/';
const files = Object.fromEntries(['payments', 'income', 'reasons', 'mappings'].map(f => [`${f}.csv`, fs.readFileSync(path.join(DATA, `${f}.csv`), 'utf8')]));

async function setup(browser, { viewport = { width: 1280, height: 800 }, tab = 'overview', isMobile = false } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: isMobile ? 2 : 1, isMobile, hasTouch: isMobile });
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  const gh = { ...files };
  await p.route('https://api.github.com/**', r => {
    const u = decodeURIComponent(r.request().url());
    if (/\/repos\/demo\/data$/.test(u)) return r.fulfill({ json: { private: true, permissions: { push: true } } });
    if (/contents\/fintool\/demo\?/.test(u)) return r.fulfill({ json: Object.keys(gh).map(n => ({ name: n, type: 'file', sha: 'demo-' + n + gh[n].length })) });
    const m = u.match(/contents\/fintool\/demo\/([^?]+)/);
    if (!m) return r.fulfill({ status: 404, json: {} });
    const name = m[1];
    if (r.request().method() === 'PUT') { gh[name] = Buffer.from(JSON.parse(r.request().postData()).content, 'base64').toString(); return r.fulfill({ json: { commit: {} } }); }
    if (!gh[name]) return r.fulfill({ status: 404, json: { message: 'Not Found' } });
    if (/vnd.github.raw/.test(r.request().headers().accept || '')) return r.fulfill({ body: gh[name] });
    return r.fulfill({ json: { type: 'file', encoding: 'base64', sha: 'demo-' + name + gh[name].length, size: gh[name].length, content: Buffer.from(gh[name]).toString('base64') } });
  });
  await p.goto(URL);
  await p.evaluate(({ files, tab }) => {
    localStorage.clear();
    const set = (k, v) => localStorage.setItem('/fintool/' + k, v);
    for (const [k, v] of Object.entries(files)) set(k, v);
    set('github_url', 'https://github.com/demo/data/tree/main/fintool/demo');
    set('github_pat', 'demo-token');
    set('active_tab', tab);
    set('global_filters', JSON.stringify({ rangeFrom: '2025-12', rangeTo: '2026-11' }));
  }, { files, tab });
  await p.reload();
  await p.waitForTimeout(1200);
  return p;
}

const shot = (p, name, opts = {}) => p.screenshot({ path: path.join(OUT, `${name}.png`), ...opts }).then(() => console.log('  ' + name));

(async () => {
  const browser = await chromium.launch();

  // Tabs
  let p = await setup(browser, { tab: 'overview' });
  await shot(p, 'overview');
  await p.locator('header.topbar').screenshot({ path: path.join(OUT, 'header.png') }); console.log('  header');
  await p.click('[data-tab=income]'); await p.waitForTimeout(600); await shot(p, 'income');
  await p.click('#btn-add-income'); await p.waitForTimeout(400); await shot(p, 'income-add');
  await p.keyboard.press('Escape'); await p.click('.inc-cancel').catch(() => {});
  await p.click('[data-tab=categories]'); await p.waitForTimeout(800); await shot(p, 'categories');
  await p.click('[data-tab=payments]'); await p.waitForTimeout(600); await shot(p, 'payments');
  // Column filter drop-down + row actions
  await p.locator('#table-payments tbody tr').nth(1).locator('td.col-text').click();
  await p.waitForTimeout(200);
  await p.waitForSelector('#table-payments tr.selected .row-edit');
  const box = await p.locator('#table-payments tr.selected').boundingBox();
  await p.screenshot({ path: path.join(OUT, 'payments-row-actions.png'), clip: { x: 0, y: Math.max(0, box.y - 110), width: 1280, height: 230 } }); console.log('  payments-row-actions');
  await p.click('#table-payments tr.selected .row-edit'); await p.waitForTimeout(300); await shot(p, 'payment-edit');
  await p.click('.pe-dialog .btn-ghost');
  await p.click('[data-tab=chat]'); await p.waitForTimeout(500); await shot(p, 'chat');
  await p.click('[data-tab=settings]'); await p.waitForTimeout(500); await shot(p, 'settings');
  await p.click('#btn-backup'); await p.waitForTimeout(300); await shot(p, 'backup');
  await p.click('#backup-modal .import-close');
  await p.context().close();

  // Edit / recategorize dialog
  p = await setup(browser, { tab: 'payments' });
  await p.fill('.global-search[data-target=payments]', 'Frischmarkt');
  await p.waitForTimeout(300);
  await p.click('#btn-recategorize');
  await p.waitForFunction(() => document.querySelectorAll('#cc-modal .cc-row').length > 2); await p.waitForTimeout(600);
  const row = n => p.locator('#cc-modal .cc-row').nth(n);
  await row(0).locator('.cc-amount input').fill('88.40');
  await row(1).locator('.cc-category select').selectOption('Extra');
  await row(2).locator('.cc-del:not(.cc-wand)').click();
  await p.waitForTimeout(300);
  await shot(p, 'edit-dialog');
  // Magic wand: new mapping rule
  await row(0).locator('.cc-wand').click(); await p.waitForTimeout(300);
  await p.fill('#cc-modal .cc-rule-dialog input[type=text]', 'Frischmarkt*');
  await shot(p, 'mapping-rule');
  await p.context().close();

  // Import: Sparkasse screenshot (synthetic) + Cembra statement (synthetic)
  p = await setup(browser, { tab: 'payments' });
  await p.click('#btn-screenshot');
  await p.locator('#cc-modal label.cc-field:has-text("Source") select').first().selectOption('CC');
  await p.fill('#cc-modal input[type=month]', '2026-11');
  await p.dispatchEvent('#cc-modal input[type=month]', 'change');
  await shot(p, 'import-empty');
  await p.setInputFiles('#cc-modal .cc-file', ['tests/fixtures/spark-synthetic.png', 'tests/fixtures/cembra-synthetic.csv']);
  await p.waitForFunction(() => document.querySelectorAll('#cc-modal .cc-row').length >= 12, null, { timeout: 180000 });
  await p.waitForTimeout(800);
  await shot(p, 'import-review');
  await p.click('#cc-modal .cc-pill'); await p.waitForTimeout(300);
  await shot(p, 'import-duplicates');
  await p.click('#cc-modal .cc-pill');
  // Save locally only → header shows ↑n
  await p.uncheck('#cc-modal .cc-push input');
  await p.locator('#cc-modal .cc-foot').screenshot({ path: path.join(OUT, 'import-save.png') }); console.log('  import-save');
  await Promise.all([p.waitForNavigation(), p.click('#cc-modal .cc-foot .btn-primary')]);
  await p.waitForTimeout(1200);
  await p.locator('#btn-refresh').screenshot({ path: path.join(OUT, 'sync-pending.png') }); console.log('  sync-pending');
  await p.context().close();

  // Phone
  p = await setup(browser, { tab: 'payments', viewport: { width: 390, height: 844 }, isMobile: true });
  await shot(p, 'mobile-payments');
  await p.context().close();

  await browser.close();
})();
