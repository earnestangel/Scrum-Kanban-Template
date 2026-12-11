#!/usr/bin/env node
// Board checks for git: the pre-commit hook (scripts/git-hooks/pre-commit) and the merge check in CI.
//
//   node scripts/kanban/precommit-check.mjs              pre-commit: checks the staged files against HEAD
//   node scripts/kanban/precommit-check.mjs --ci <base>  CI, on a pull request: checks HEAD against <base>
//                                                        (for example origin/main); fails the merge
//
// Integrity (both modes):
// 1. The board validates and BOARD.md is up to date (render-board.mjs --check; at commit time on the staged
//    files, not the working tree).
// 2. Pre-commit only: every staged board.json, board-archive.json, design.json, and handover note is what
//    scripts/kanban/ticket.mjs last wrote (a hash in docs/kanban/.script-writes.json, which is local), unless
//    the user commits with KANBAN_ALLOW_MANUAL_EDIT=1. Agents never set it.
//
// The developers' decisions (protocol 11), when docs/kanban/team.json exists. Each change below needs a
// decision card in board.json "decisions_closed" that passed by the developers' signed votes in
// docs/kanban/votes/ (scripts/kanban/vote-lib.mjs), and every card closed in the change must have really
// passed. At commit time a missing vote is a warning and never blocks the commit; in CI it fails the merge.
// 3. A "tier_override" added, changed, or removed (a tier card), or a changed docs/kanban/tiers.json (a tier
//    card for its content).
// 4. An ADR set to an accepted status (an adr card).
// 5. A design source with a new recorded hash (a design card). In CI, a design file that differs from its
//    recorded hash fails, even while its card is open.
//
// Without team.json (a board from before 0.11), 3 and 4 block the commit unless the user commits with
// KANBAN_ALLOW_TIER_EDIT=1 or KANBAN_ALLOW_ADR_ACCEPT=1, as before.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARCHIVE_FILE, BOARD_FILE, DELETED, DESIGN_FILE, HANDOVER_DIR, contentHash, isGuarded, loadScriptWrites, tickets } from './board-lib.mjs';
import { adrConfig, adrInfo, adrStatusOf, isAccepted, sourceDrift } from './design-lib.mjs';
import { TIERS_FILE } from './tier-policy.mjs';
import { HOW, TEAM_FILE, checkTeam, readVotes, tally } from './vote-lib.mjs';

const git = (...args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const root = git('rev-parse', '--show-toplevel').stdout.trim();
const ciAt = process.argv.indexOf('--ci');
const ci = ciAt > 0;
const baseRef = ci ? process.argv[ciAt + 1] : null;
if (ci && !baseRef) {
  console.error('precommit-check: --ci needs the base branch, for example: --ci origin/main');
  process.exit(2);
}
const show = (ref, rel) => {
  const r = git('-C', root, 'show', `${ref}:${rel}`);
  return r.status === 0 ? r.stdout : null;
};
// The commit the change starts from, and what it changes to.
const base = ci ? git('-C', root, 'merge-base', baseRef, 'HEAD').stdout.trim() || baseRef : 'HEAD';
const before = (rel) => show(base, rel);
const after = ci ? (rel) => show('HEAD', rel) : (rel) => show('', rel);
const diffNames = (...paths) => git('-C', root, 'diff', ...(ci ? [base, 'HEAD'] : ['--cached']), '--name-status', '--no-renames', '--', ...paths).stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
const problems = [];
const decisionProblems = [];
const parse = (text, fallback = {}) => {
  try {
    return JSON.parse(text ?? '') ?? fallback;
  } catch {
    return fallback;
  }
};

const afterBoard = parse(after(BOARD_FILE));
const beforeBoard = parse(before(BOARD_FILE));
const adr = adrConfig(afterBoard);
const knowledgeDir = String(afterBoard.knowledge?.dir ?? 'docs/findings');

// 1. The board validates. Pre-commit: on a copy of the staged files, with the staged render-board.mjs.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-precommit-'));
let checkRoot = root;
try {
  if (ci) {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/kanban/render-board.mjs'), '--check'], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`board check failed:\n${(r.stderr || r.stdout).trim()}`);
  } else {
    checkRoot = tmp;
    const extra = [...(Array.isArray(afterBoard.design_sources) ? afterBoard.design_sources.map((s) => s?.path) : []), adr.dir, knowledgeDir].filter((p) => typeof p === 'string' && p.trim());
    const files = git('-C', root, 'ls-files', '--cached', '--', 'docs/kanban', 'scripts/kanban', '.codegraph/codegraph.db', ...extra).stdout.split('\n').filter(Boolean);
    // One git call writes every staged file, byte for byte (a design source may be an image). A large board
    // has hundreds of notes; one call per file would take minutes on Windows.
    const out = spawnSync('git', ['-C', root, 'checkout-index', `--prefix=${tmp.replace(/\\/g, '/')}/`, '-f', '-z', '--stdin'], { input: files.filter((f) => !f.endsWith('codegraph.db')).join('\0'), encoding: 'utf8' });
    if (out.status !== 0) problems.push(`could not read the staged files: ${out.stderr.trim()}`);
    // The working tree's index decides whether codegraph_queries are required, as in render-board.mjs.
    if (files.some((f) => f.endsWith('codegraph.db')) || fs.existsSync(path.join(root, '.codegraph', 'codegraph.db'))) {
      fs.mkdirSync(path.join(tmp, '.codegraph'), { recursive: true });
      fs.writeFileSync(path.join(tmp, '.codegraph', 'codegraph.db'), '');
    }
    const r = spawnSync(process.execPath, [path.join(tmp, 'scripts/kanban/render-board.mjs'), '--check'], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`board check failed on the staged files:\n${(r.stderr || r.stdout).trim()}\nFix it with scripts/kanban/ticket.mjs, run: node scripts/kanban/render-board.mjs, and stage BOARD.md.`);
  }
} catch (e) {
  problems.push(`board check could not run: ${e.message}`);
}
// The content after the change of a board file, from the copy made above when it is there.
const afterText = (rel) => (!ci && fs.existsSync(path.join(tmp, rel)) ? fs.readFileSync(path.join(tmp, rel), 'utf8') : after(rel));

// 2. Script-only board files (protocol 6.1), at commit time.
if (!ci && process.env.KANBAN_ALLOW_MANUAL_EDIT !== '1') {
  const record = loadScriptWrites(root);
  const manual = [];
  for (const [st, rel] of diffNames(BOARD_FILE, ARCHIVE_FILE, DESIGN_FILE, HANDOVER_DIR)) {
    if (!rel || !isGuarded(rel)) continue;
    // archive moves a note to handovers/archive/ and records the removal.
    if (st === 'D') {
      if (record[rel] !== DELETED) manual.push(`${rel} (deleted)`);
    } else if (record[rel] !== contentHash(afterText(rel) ?? '')) manual.push(rel);
  }
  if (manual.length) {
    problems.push(
      `staged board files that scripts/kanban/ticket.mjs did not write, or that changed after its last write:\n  ${manual.join('\n  ')}\n` +
        'Make the change with ticket.mjs instead (protocol 6.1). If you are the user and edited them on purpose, commit with KANBAN_ALLOW_MANUAL_EDIT=1 (agents never set it).',
    );
  }
}

// ---------- the developers' decisions ----------
const teamText = afterText(TEAM_FILE);
const team = teamText === null ? null : { ...checkTeam(parse(teamText, null)), exists: true };
// The overrides of the board and its archive together: archive moves a ticket's full record, override
// included, to board-archive.json and leaves a stub without it. That move is not a tier change.
const overrides = (boardText, archiveText) => {
  const map = {};
  for (const text of [archiveText, boardText]) {
    if (!text) continue;
    for (const t of tickets(parse(text))) if (!t.archived && t.tier_override != null) map[t.id] = JSON.stringify(t.tier_override);
  }
  return map;
};
const tierOf = (o) => (o ? (parse(o, null)?.tier ?? null) : null);
const tierChanges = () => {
  const was = overrides(before(BOARD_FILE) ?? '{}', before(ARCHIVE_FILE));
  const now = overrides(afterText(BOARD_FILE) ?? '{}', afterText(ARCHIVE_FILE));
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((id) => (was[id] ?? null) !== (now[id] ?? null)).map((id) => ({ id, from: tierOf(was[id]), to: tierOf(now[id]) }));
};
const norm = (s) => (s ?? '').replace(/\r\n/g, '\n');
const tiersChanged = () => before(TIERS_FILE) !== null && norm(before(TIERS_FILE)) !== norm(afterText(TIERS_FILE));
const acceptedAdrs = () => {
  if (adr.problem) return [];
  const out = [];
  for (const [st, rel] of diffNames(adr.dir)) {
    if (!rel || st === 'D' || !/\.md$/i.test(rel)) continue;
    const now = adrStatusOf(afterText(rel) ?? '', adr);
    const was = adrStatusOf(before(rel) ?? '', adr);
    if (isAccepted(now, adr) && !isAccepted(was, adr)) out.push({ rel, was, now });
  }
  return out;
};

if (!team) {
  // A board without votes: the user's switches, as before 0.11.
  if (process.env.KANBAN_ALLOW_TIER_EDIT !== '1') {
    const tierProblems = [];
    if (tierChanges().length) tierProblems.push(`a ${ci ? '' : 'staged '}change to ${BOARD_FILE} adds, changes, or removes a "tier_override". Only the user decides tiers (protocol 1.2).`);
    if (tiersChanged()) tierProblems.push(`a ${ci ? '' : 'staged '}change to ${TIERS_FILE}. Only the user changes which models count as each tier (protocol 1.2).`);
    if (tierProblems.length) problems.push(...tierProblems, 'If you are the user and made this change yourself, commit with KANBAN_ALLOW_TIER_EDIT=1 (agents never set it).');
  }
  if (process.env.KANBAN_ALLOW_ADR_ACCEPT !== '1') {
    const accepted = acceptedAdrs();
    if (accepted.length) {
      problems.push(
        `a ${ci ? '' : 'staged '}change accepts an ADR:\n  ${accepted.map((a) => `${a.rel} (${a.was ?? 'new'} -> ${a.now})`).join('\n  ')}\n` +
          'Only the user accepts an ADR (protocol 10.4). If you are the user and accepted it yourself, commit with KANBAN_ALLOW_ADR_ACCEPT=1 (agents never set it).',
      );
    }
  }
} else if (team.problem) {
  decisionProblems.push(`${TEAM_FILE}: ${team.problem}`);
} else {
  const closed = Array.isArray(afterBoard.decisions_closed) ? afterBoard.decisions_closed : [];
  const closedBefore = new Set((Array.isArray(beforeBoard.decisions_closed) ? beforeBoard.decisions_closed : []).map((d) => d?.id));
  // Every card closed in this change passed by the developers' signed votes, as recorded.
  for (const card of closed.filter((d) => d?.id && !closedBefore.has(d.id))) {
    const t = tally(card, readVotes(checkRoot, card.id, team), team);
    if (t.state !== 'passed' || t.choice !== card.outcome?.choice) {
      decisionProblems.push(`${card.id} is recorded as passed (${card.outcome?.choice} ${HOW[card.outcome?.how] ?? ''}), but its votes in docs/kanban/votes/${card.id}/ say: ${t.state}${t.choice ? ` ${t.choice}` : ''}.${t.invalid.length ? ` Not counted: ${t.invalid.join('; ')}.` : ''}`);
    }
  }
  const passedCard = (kind, match) => closed.find((d) => d?.kind === kind && d.outcome?.choice === 'accept' && match(d.change ?? {}));
  for (const c of tierChanges()) {
    if (!passedCard('tier', (x) => x.ticket === c.id && (x.tier ?? null) === c.to)) {
      decisionProblems.push(`${c.id}: tier_override ${c.from ?? 'none'} -> ${c.to ?? 'none'} has no passed tier card. Raise one with: ticket.mjs decision new --kind tier --ticket ${c.id} --tier ${c.to ?? 'none'} ..., and apply it once the developers passed it.`);
    }
  }
  if (tiersChanged() && !passedCard('tier', (x) => x.file === TIERS_FILE && x.sha256 === contentHash(afterText(TIERS_FILE) ?? ''))) {
    decisionProblems.push(`${TIERS_FILE} changed without a passed tier card for this content. Raise one with: ticket.mjs decision new --kind tier --tiers ...`);
  }
  for (const a of acceptedAdrs()) {
    const file = (id) => adrInfo(checkRoot, adr, id).file;
    if (!passedCard('adr', (x) => x.adr && file(x.adr) === a.rel)) decisionProblems.push(`${a.rel} is set to ${a.now} without a passed adr card. Raise one with: ticket.mjs decision new --kind adr --adr <ADR-ID> ...`);
  }
  const was = new Map((Array.isArray(beforeBoard.design_sources) ? beforeBoard.design_sources : []).map((s) => [s?.path, s?.sha256]));
  for (const s of Array.isArray(afterBoard.design_sources) ? afterBoard.design_sources : []) {
    if (!was.has(s?.path) || was.get(s.path) === s.sha256) continue;
    if (!passedCard('design', (x) => x.path === s.path && x.sha256 === s.sha256)) decisionProblems.push(`design source ${s.path} has a new recorded hash without a passed design card.`);
  }
  if (ci) {
    for (const d of sourceDrift(root, afterBoard)) {
      const open = (afterBoard.decisions_pending ?? []).find((c) => c?.kind === 'design' && c.change?.path === d.path);
      decisionProblems.push(`design source ${d.path} ${d.missing ? 'is missing' : 'changed and was not accepted'}${open ? ` (${open.id} is still open)` : ''}.`);
    }
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
const label = ci ? 'merge check' : 'pre-commit';
if (decisionProblems.length) {
  const text = `the developers' decisions (protocol 11):\n  ${decisionProblems.join('\n  ')}`;
  if (ci) problems.push(text);
  else console.warn(`${label}: warning, ${text}\nThe commit goes ahead; the merge check fails until the developers voted.`);
}
if (problems.length) {
  console.error(`${label}: ${problems.join(`\n\n${label}: `)}`);
  process.exit(1);
}
if (ci) console.log(`${label}: OK`);
