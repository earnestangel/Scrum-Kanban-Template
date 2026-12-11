// Shared board state (protocol section 12): what many developers and their agents must agree on at once.
// It lives on a git branch with no code (default kanban/state), so there is no service to run:
//
//   claims/<ID>.json      a live claim: owner (developer), assignee (agent), model, tier, write set, lease
//   locks/<name>.json     an environment lock (an account apply, a deploy), with a lease like a claim
//   worktrees/<ID>.json   the git worktree a ticket is worked in, when claims make worktrees
//   counters.json         the last number used per ID prefix (TASK, STORY, ..., DEC)
//   jira-map.json         ticket ID -> Jira key, written only by jira-mirror.mjs
//
// Every write is a compare-and-swap: fetch the branch, check the rule on its tip, commit the change on top
// of that tip (git plumbing, the working tree is never touched), push without force. A rejected push means
// somebody wrote first: start again from the fetch. With "remote": null the branch is local only, shared by
// the worktrees of one clone. Plain Node and git, no dependencies.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STATE_DEFAULTS = { branch: 'kanban/state', remote: 'origin', lease_hours: 2, wip_per_developer: null, wip_team: null, worktrees: false, worktree_dir: null };
export const sharedConfig = (board) => (board?.shared && typeof board.shared === 'object' ? { ...STATE_DEFAULTS, ...board.shared } : null);
export class StateError extends Error {}

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
export const leaseUntil = (cfg, from = Date.now()) => iso(from + Number(cfg.lease_hours || 2) * 3600e3);
export const live = (rec, now = Date.now()) => !!rec && Date.parse(rec.lease_until ?? '') > now;

// The developer behind this checkout: KANBAN_DEVELOPER, the team.json entry matching git config, or the git email.
export function developerId(root, team = null) {
  if (process.env.KANBAN_DEVELOPER) return process.env.KANBAN_DEVELOPER;
  const cfg = (k) => spawnSync('git', ['-C', root, 'config', '--get', k], { encoding: 'utf8' }).stdout?.trim() || null;
  const email = cfg('user.email');
  const name = cfg('user.name');
  const hit = team?.developers?.find((d) => (email && d.email?.toLowerCase() === email.toLowerCase()) || (name && [d.name, d.id].some((x) => x?.toLowerCase() === name.toLowerCase())));
  return hit?.id ?? email ?? name ?? os.userInfo().username;
}

// ---------- write sets ----------
// Two lists of repository paths or globs overlap when some pair can name the same file. Conservative: a glob
// is compared by the part before its first wildcard, so "src/api/*" and "src/api/user.ts" overlap.
const norm = (g) => String(g).replace(/\\/g, '/').replace(/^\.?\//, '');
const wild = (g) => /[*?[{]/.test(g);
export function overlaps(a = [], b = []) {
  const out = [];
  for (const x of a.map(norm)) {
    for (const y of b.map(norm)) {
      const px = x.split(/[*?[{]/)[0];
      const py = y.split(/[*?[{]/)[0];
      const under = (p, dir) => p === dir.replace(/\/$/, '') || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
      const hit = wild(x) || wild(y) ? px.startsWith(py) || py.startsWith(px) : x === y || under(x, y) || under(y, x);
      if (hit) out.push([x, y]);
    }
  }
  return out;
}

// ---------- the store ----------
export function openStore(root, cfg) {
  const run = (args, opts = {}) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  const ref = cfg.remote ? `refs/remotes/${cfg.remote}/${cfg.branch}` : `refs/heads/${cfg.branch}`;
  const tip = () => run(['rev-parse', '-q', '--verify', `${ref}^{commit}`]).stdout.trim() || null;

  // Brings the local copy of the branch up to date. { ok, missing, error }.
  function fetch() {
    if (!cfg.remote) return { ok: true };
    const r = run(['fetch', '-q', '--no-tags', cfg.remote, `+refs/heads/${cfg.branch}:${ref}`], { timeout: 30000 });
    if (r.status === 0) return { ok: true };
    const err = `${r.stderr}${r.error?.message ?? ''}`.trim();
    if (/couldn't find remote ref|not found|no such ref/i.test(err)) {
      run(['update-ref', '-d', ref]);
      return { ok: true, missing: true };
    }
    return { ok: false, error: err || `git fetch exited ${r.status}` };
  }

  // Every file on the tip: { tip, claims, locks, worktrees, counters, jira }.
  function snapshot(at = tip()) {
    const snap = { tip: at, claims: {}, locks: {}, worktrees: {}, counters: {}, jira: {} };
    if (!at) return snap;
    const list = run(['ls-tree', '-r', at]).stdout.split('\n').filter(Boolean).map((l) => {
      const [meta, file] = l.split('\t');
      return { sha: meta.split(' ')[2], file };
    });
    if (!list.length) return snap;
    // Bytes, not text: the sizes git reports are in bytes.
    const out = spawnSync('git', ['-C', root, 'cat-file', '--batch'], { input: list.map((x) => x.sha).join('\n') + '\n', maxBuffer: 64 * 1024 * 1024 }).stdout;
    let pos = 0;
    for (const { file } of list) {
      const nl = out.indexOf(10, pos);
      const size = Number(out.subarray(pos, nl).toString().split(' ')[2]);
      const text = out.subarray(nl + 1, nl + 1 + size).toString('utf8');
      pos = nl + 1 + size + 1;
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        continue;
      }
      const m = file.match(/^(claims|locks|worktrees)\/(.+)\.json$/);
      if (m) snap[m[1]][m[2]] = data;
      else if (file === 'counters.json') snap.counters = data;
      else if (file === 'jira-map.json') snap.jira = data;
    }
    return snap;
  }

  // mutate(snapshot) returns { writes: { "<path>": object | null }, result }, or throws StateError to refuse.
  function transact(mutate, message, { retries = 6 } = {}) {
    for (let attempt = 0; attempt < retries; attempt++) {
      const f = fetch();
      if (!f.ok) throw new StateError(`cannot reach ${cfg.remote}/${cfg.branch}: ${f.error}. The shared board state needs the remote; try again when it is reachable.`);
      const base = tip();
      const { writes = {}, result } = mutate(snapshot(base)) ?? {};
      if (!Object.keys(writes).length) return result;
      const commit = commitOn(base, writes, message);
      if (cfg.remote) {
        const p = run(['push', '-q', cfg.remote, `${commit}:refs/heads/${cfg.branch}`], { timeout: 60000 });
        if (p.status === 0) {
          run(['update-ref', ref, commit]);
          return result;
        }
        if (/rejected|fetch first|non-fast-forward|failed to update ref|stale info/i.test(p.stderr)) continue;
        throw new StateError(`could not push ${cfg.branch}: ${(p.stderr || p.error?.message || '').trim()}`);
      }
      // Local branch: the same compare-and-swap on the ref.
      if (run(['update-ref', ref, commit, base ?? '0'.repeat(40)]).status === 0) return result;
    }
    throw new StateError(`${cfg.branch} changed ${retries} times while writing; try again.`);
  }

  function commitOn(base, writes, message) {
    const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-state-')), 'index');
    const env = { ...process.env, GIT_INDEX_FILE: index };
    try {
      const r = run(base ? ['read-tree', base] : ['read-tree', '--empty'], { env });
      if (r.status !== 0) throw new StateError(`git read-tree: ${r.stderr.trim()}`);
      for (const [file, data] of Object.entries(writes)) {
        if (data === null) {
          run(['update-index', '--force-remove', file], { env });
          continue;
        }
        const blob = run(['hash-object', '-w', '--stdin'], { input: JSON.stringify(data, null, 2) + '\n' }).stdout.trim();
        const u = run(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { env });
        if (u.status !== 0) throw new StateError(`git update-index: ${u.stderr.trim()}`);
      }
      const tree = run(['write-tree'], { env }).stdout.trim();
      // A commit needs an identity; a checkout without one still gets a usable commit.
      const who = { GIT_AUTHOR_NAME: 'scrum-kanban', GIT_AUTHOR_EMAIL: 'scrum-kanban@localhost', GIT_COMMITTER_NAME: 'scrum-kanban', GIT_COMMITTER_EMAIL: 'scrum-kanban@localhost' };
      const hasUser = !!run(['config', '--get', 'user.email']).stdout.trim();
      const c = run(['commit-tree', tree, ...(base ? ['-p', base] : []), '-m', message], { env: hasUser ? process.env : { ...process.env, ...who } });
      if (c.status !== 0) throw new StateError(`git commit-tree: ${c.stderr.trim()}`);
      return c.stdout.trim();
    } finally {
      fs.rmSync(path.dirname(index), { recursive: true, force: true });
    }
  }

  return { cfg, ref, tip, fetch, snapshot, transact };
}

// ---------- the rules on a snapshot ----------
// The next number for a prefix: one more than both the shared counter and what this checkout has seen.
export function nextNumber(snap, prefix, localTop = 0) {
  const n = Math.max(Number(snap.counters[prefix] ?? 0), Number(localTop) || 0) + 1;
  return { n, writes: { 'counters.json': { ...snap.counters, [prefix]: n } } };
}

// Whether a claim may be made: refusals as text, or null.
export function claimProblem(snap, { id, owner, assignee, files }, cfg, wipDefault, now = Date.now()) {
  const mine = snap.claims[id];
  if (live(mine, now) && !(mine.owner === owner && mine.assignee === assignee)) {
    return `${id} is claimed by ${mine.assignee} for ${mine.owner} until ${mine.lease_until} (${cfg.branch}). Pick another ticket, or ask ${mine.owner}.`;
  }
  const others = Object.values(snap.claims).filter((c) => c.ticket !== id && live(c, now));
  for (const o of others) {
    const hit = overlaps(files, o.files ?? []);
    if (hit.length) return `${id} shares files with ${o.ticket}, claimed by ${o.assignee} for ${o.owner}: ${hit.slice(0, 3).map(([a, b]) => (a === b ? a : `${a} ~ ${b}`)).join(', ')}. Wait until it is handed over, or regroom the files apart.`;
  }
  const perDev = Number(cfg.wip_per_developer ?? wipDefault) || 1;
  const own = others.filter((c) => c.owner === owner);
  if (own.length >= perDev) return `${owner} already has ${own.map((c) => c.ticket).join(', ')} in progress (${perDev} per developer). Ask the user whether to PAUSE or ABANDON one (protocol 5.2).`;
  if (cfg.wip_team && others.length >= Number(cfg.wip_team)) return `the team has ${others.length} tickets in progress (wip_team ${cfg.wip_team}): ${others.map((c) => `${c.ticket} (${c.owner})`).join(', ')}.`;
  return null;
}

// Lines for the session brief: other people's claims, expired leases, locks, worktrees.
export function teamLines(snap, me, now = Date.now()) {
  const lines = [];
  // Oldest claim first.
  const claims = Object.values(snap.claims).sort((x, y) => String(x.claimed_at).localeCompare(String(y.claimed_at)));
  const liveOnes = claims.filter((c) => live(c, now));
  const expired = claims.filter((c) => !live(c, now));
  if (liveOnes.length) lines.push(`In progress across the team (${liveOnes.length}): ${liveOnes.map((c) => `${c.ticket} by ${c.assignee} for ${c.owner === me ? 'you' : c.owner}, until ${c.lease_until}`).join('; ')}`);
  if (expired.length) lines.push(`Expired claims (their agent stopped renewing; recover them with ticket.mjs recover <ID>): ${expired.map((c) => `${c.ticket} (${c.owner}, lease ended ${c.lease_until})`).join(', ')}`);
  const locks = Object.values(snap.locks);
  if (locks.length) lines.push(`Locks: ${locks.map((l) => `${l.name} held by ${l.owner} for ${l.ticket}${live(l, now) ? ` until ${l.lease_until}` : ' (expired)'}`).join('; ')}`);
  const wts = Object.values(snap.worktrees);
  if (wts.length) lines.push(`Worktrees: ${wts.map((w) => `${w.ticket} in ${w.path} (${w.branch}, ${w.owner})`).join('; ')}`);
  return lines;
}
