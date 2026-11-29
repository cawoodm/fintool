#!/usr/bin/env node
// Snapshot the app's OCR output for screenshot fixtures, so parser tests run without OCR.
//
//   node tests/tools/ocr-fixtures.mjs [dir ...] [--force]
//
// For every <name>.png / .jpg in the given directories (default: tests/fixtures) that has
// no <name>.ocr.json yet (or with --force), this starts the Vite dev server, opens the app
// in headless Chromium (Playwright) and runs the exact browser pipeline from js/ocr.js
// (preprocessing + Tesseract.js). The result { width, height, dark, words, text } is
// written to <name>.ocr.json. Needs network once for Tesseract's language data.

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, extname, basename } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const force = args.includes('--force');
const dirs = args.filter(a => !a.startsWith('--'));
if (!dirs.length) dirs.push('tests/fixtures');

const images = dirs.flatMap(d => readdirSync(d)
  .filter(f => /\.(png|jpe?g)$/i.test(f))
  .map(f => join(resolve(d), f)))
  .filter(f => force || !existsSync(f.replace(/\.(png|jpe?g)$/i, '.ocr.json')));

if (!images.length) { console.log('All screenshots already have .ocr.json (use --force to redo).'); process.exit(0); }

const port = 5199;
const server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { stdio: 'ignore' });
const stop = () => { try { server.kill(); } catch { /* gone */ } };
process.on('exit', stop);

try {
  for (let i = 0; i < 60; i++) {
    try { await fetch(`http://localhost:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`http://localhost:${port}/`);
  for (const file of images) {
    const mime = extname(file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
    const b64 = readFileSync(file).toString('base64');
    const out = await page.evaluate(async ({ b64, mime }) => {
      const { createOcrWorker, recognize, recognizeRegions } = await import('/js/ocr.js');
      const { parseScreenshot, amountRegions, sparkAmountWords } = await import('/js/ccparser.js');
      const blob = await (await fetch(`data:${mime};base64,${b64}`)).blob();
      const w = await createOcrWorker();
      try {
        const r = await recognize(w, blob);
        // Same second pass as the import dialog: re-read amounts the full-page pass skipped.
        const regions = amountRegions(parseScreenshot(r, {}));
        if (regions.length) r.words = [...r.words, ...sparkAmountWords(await recognizeRegions(w, blob, regions))];
        // Round boxes: smaller files, and sub-pixel noise doesn't matter to the parser.
        r.words = r.words.map(x => ({ text: x.text, conf: Math.round(x.conf), x0: Math.round(x.x0), y0: Math.round(x.y0), x1: Math.round(x.x1), y1: Math.round(x.y1) }));
        return r;
      } finally { await w.terminate(); }
    }, { b64, mime });
    const target = file.replace(/\.(png|jpe?g)$/i, '.ocr.json');
    writeFileSync(target, JSON.stringify(out, null, 1) + '\n');
    console.log(`${basename(file)} → ${basename(target)} (${out.words.length} words)`);
  }
  await browser.close();
} finally {
  stop();
}
