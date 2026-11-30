#!/usr/bin/env node
// Publish the user guide (docs/wiki/*.md + img/) to the GitHub wiki of this repository.
//
//   node docs/wiki/tools/publish-wiki.mjs [--dry-run]
//
// docs/wiki stays the source (versioned with the code); the wiki is generated from it:
// README.md → Home.md, links "Page.md" → "Page", repo-relative links → github.com URLs,
// screenshots copied to img/ in the wiki, contents → _Sidebar.md. Clones the wiki into a
// temp folder, replaces its pages, commits and pushes (needs push access to the wiki).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WIKI_URL = 'https://github.com/cawoodm/fintool.wiki.git';
const REPO_URL = 'https://github.com/cawoodm/fintool/blob/main';
const dryRun = process.argv.includes('--dry-run');

const pageName = file => (file === 'README.md' ? 'Home' : file.replace(/\.md$/, ''));

export function convert(md) {
  return md
    // links to other guide pages: (Payments.md#x) → (Payments#x), (README.md) → (Home)
    .replace(/\]\(([A-Za-z0-9_-]+)\.md(#[^)]*)?\)/g, (_, p, a = '') => `](${p === 'README' ? 'Home' : p}${a})`)
    // links out of the guide folder: (../../CHANGELOG.md) → github.com URL
    .replace(/\]\(\.\.\/\.\.\/([^)]+)\)/g, (_, p) => `](${REPO_URL}/${p})`);
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

const pages = readdirSync(SRC).filter(f => f.endsWith('.md')).sort();
const dir = mkdtempSync(join(tmpdir(), 'fintool-wiki-'));
try {
  run('git', ['clone', '-q', '--depth', '1', WIKI_URL, dir]);
  for (const f of readdirSync(dir)) if (f !== '.git') rmSync(join(dir, f), { recursive: true, force: true });
  for (const f of pages) writeFileSync(join(dir, `${pageName(f)}.md`), convert(readFileSync(join(SRC, f), 'utf8')));
  mkdirSync(join(dir, 'img'));
  for (const f of readdirSync(join(SRC, 'img'))) copyFileSync(join(SRC, 'img', f), join(dir, 'img', f));
  // Sidebar: the numbered contents list of the guide's home page.
  const home = readFileSync(join(SRC, 'README.md'), 'utf8');
  const toc = home.split('\n').filter(l => /^\d+\. \[/.test(l)).map(l => convert(l.replace(/ — .*$/, ''))).join('\n');
  writeFileSync(join(dir, '_Sidebar.md'), `**[FinTool user guide](Home)**\n\n${toc}\n\n[Open FinTool](https://cawoodm.github.io/fintool/)\n`);
  run('git', ['add', '-A'], dir);
  const changed = run('git', ['status', '--porcelain'], dir);
  if (!changed) { console.log('Wiki is already up to date.'); process.exit(0); }
  console.log(changed.split('\n').length, 'files changed');
  if (dryRun) { console.log(`Dry run — wiki prepared in ${dir}`); process.exit(0); }
  run('git', ['-c', 'user.name=FinTool', '-c', 'user.email=fintool@users.noreply.github.com', 'commit', '-q', '-m', 'Publish user guide from docs/wiki'], dir);
  run('git', ['push', '-q', 'origin', 'HEAD'], dir);
  console.log('Published: https://github.com/cawoodm/fintool/wiki');
} finally {
  if (!dryRun) rmSync(dir, { recursive: true, force: true });
}
