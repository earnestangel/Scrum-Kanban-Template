#!/usr/bin/env node
// Per-clone git settings of the board, which git does not take from the repository: every developer runs it
// once after cloning (the installer runs it too; doctor checks it).
//
//   node scripts/kanban/git-setup.mjs           set them
//   node scripts/kanban/git-setup.mjs --check   exit 1 when one is missing
//
// - core.hooksPath = scripts/git-hooks, unless another hook manager owns the hooks.
// - The merge drivers of .gitattributes (scripts/kanban/merge-board.mjs): board files merge ticket by ticket,
//   notes keep both sides' entries, BOARD.md is rendered again after the merge (protocol 12.1).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const check = process.argv.includes('--check');
const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });
const top = git('rev-parse', '--show-toplevel');
if (top.status !== 0) {
  console.error('git-setup: not inside a git repository.');
  process.exit(1);
}
const root = top.stdout.trim();
const cfg = (k) => git('-C', root, 'config', '--get', k).stdout.trim();
const DRIVERS = {
  'kanban-board': ['Scrum Kanban board files, merged ticket by ticket', 'board'],
  'kanban-note': ['Scrum Kanban handover notes, entries from both sides', 'note'],
  'kanban-ours': ['Scrum Kanban BOARD.md, rendered again after the merge', 'ours'],
};
const want = {};
for (const [name, [label, mode]] of Object.entries(DRIVERS)) {
  want[`merge.${name}.name`] = label;
  want[`merge.${name}.driver`] = `node scripts/kanban/merge-board.mjs ${mode} %O %A %B %P`;
}
const other = ['.husky', 'lefthook.yml', '.pre-commit-config.yaml'].find((f) => fs.existsSync(path.join(root, f)));
const hp = cfg('core.hooksPath');
if (!hp && !other) want['core.hooksPath'] = 'scripts/git-hooks';

const missing = Object.entries(want).filter(([k, v]) => cfg(k) !== v);
const attrs = fs.existsSync(path.join(root, '.gitattributes')) ? fs.readFileSync(path.join(root, '.gitattributes'), 'utf8') : '';
const noAttrs = !/merge=kanban-board/.test(attrs);
if (check) {
  if (missing.length || noAttrs) {
    console.log(`[check] missing: ${[...missing.map(([k]) => k), ...(noAttrs ? ['.gitattributes merge=kanban-* lines (run the installer upgrade)'] : [])].join(', ')}. Run: node scripts/kanban/git-setup.mjs`);
    process.exit(1);
  }
  console.log('[check] git setup is complete: merge drivers and hooks.');
  process.exit(0);
}
for (const [k, v] of missing) {
  const r = git('-C', root, 'config', k, v);
  if (r.status !== 0) {
    console.error(`git-setup: git config ${k} failed: ${r.stderr.trim()}`);
    process.exit(1);
  }
}
console.log(missing.length ? `git-setup: set ${missing.map(([k]) => k).join(', ')}.` : 'git-setup: nothing to change.');
if (hp && hp !== 'scripts/git-hooks') console.log(`git-setup: core.hooksPath is ${hp}; call scripts/git-hooks/pre-commit and post-merge from your own hooks.`);
if (noAttrs) console.log('git-setup: .gitattributes has no merge=kanban-* lines yet; the installer upgrade adds them.');
