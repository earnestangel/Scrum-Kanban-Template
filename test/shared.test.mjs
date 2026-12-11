// 0.12: many developers. The shared state branch (claims, leases, write sets, locks, IDs), worktrees, the merge
// drivers, the hooks in a worktree, and the Jira mirror (protocol 12).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openStore, overlaps } from '../scripts/kanban/state-lib.mjs';
import { OPUS, SONNET, sandbox } from './helpers.mjs';

const C = ['--agent', 'claude-large', '--model', OPUS];
const ok = (r) => assert.equal(r.status, 0, r.stderr + r.stdout);
const refused = (r, re) => {
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, re);
};
const env = (dev) => {
  const e = { ...process.env, KANBAN_DEVELOPER: dev };
  for (const k of Object.keys(e)) if (/^(KANBAN_(?!DEVELOPER)|CLAUDE_CODE_SUBAGENT_MODEL|ANTHROPIC_DEFAULT_|CLAUDE_PROJECT_DIR)/.test(k)) delete e[k];
  return e;
};
const runIn = (dir, dev) => (args, opts = {}) => spawnSync(process.execPath, [path.join(dir, 'scripts/kanban/ticket.mjs'), ...args], { cwd: dir, encoding: 'utf8', env: env(dev), ...opts });
const gitIn = (dir) => (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
const claim = (t, id, extra = []) => t(['claim', id, '--worker', 'claude-medium', '--model', SONNET, ...extra]);

// A board with three more chores, each with its own files: CHORE-001 shares src/a.js with TASK-001.
function board3(sb) {
  const b = sb.board();
  const base = b.tasks[0];
  b.chores = [['CHORE-001', 'src/a.js'], ['CHORE-002', 'src/b.js'], ['CHORE-003', 'src/c.js']].map(([id, file]) => ({ ...base, id, title: `Chore ${id}`, parent: null, points: 2, model: 'medium', context: { files: [file] }, handovers: [id] }));
  sb.setBoard(b);
  for (const [id] of b.chores.map((c) => [c.id])) sb.write(`docs/kanban/handovers/${id}.md`, `# ${id}\n\n## GROOMING · 2026-10-01T00:00:00Z · claude-large (claude-opus-5-5)\n\nApproach.\n`);
  ok(sb.render());
}
function repo(sb) {
  const git = gitIn(sb.dir);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'alice@example.com');
  git('config', 'user.name', 'Alice');
  git('config', 'core.autocrlf', 'false');
  sb.write('.gitignore', '.kanban/\ndocs/kanban/.script-writes.json\n');
  git('add', '-A');
  git('commit', '-qm', 'board', '--no-verify');
  return git;
}
// Alice's sandbox shares its state on a bare remote; Bob clones it.
function team() {
  const sb = sandbox();
  board3(sb);
  const git = repo(sb);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-remote-'));
  spawnSync('git', ['init', '-q', '--bare', remote]);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  const alice = runIn(sb.dir, 'alice');
  ok(alice(['share', 'init', '--lease-hours', '2', ...C]));
  git('commit', '-qam', 'share the board state', '--no-verify');
  git('push', '-q', 'origin', 'main');
  const bobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-bob-'));
  spawnSync('git', ['clone', '-q', '-b', 'main', remote, bobDir]);
  const bgit = gitIn(bobDir);
  bgit('config', 'user.email', 'bob@example.com');
  bgit('config', 'user.name', 'Bob');
  return { sb, git, remote, alice, bob: runIn(bobDir, 'bob'), bobDir, bgit };
}

test('write sets overlap by path, folder, or glob', () => {
  assert.deepEqual(overlaps(['src/a.js'], ['src/a.js']), [['src/a.js', 'src/a.js']]);
  assert.equal(overlaps(['src/a.js'], ['src/ab.js']).length, 0);
  assert.equal(overlaps(['src/'], ['src/x/y.ts']).length, 1);
  assert.equal(overlaps(['src/api/*'], ['src/api/user.ts']).length, 1);
  assert.equal(overlaps(['src/**/*.ts'], ['docs/a.md']).length, 0);
  assert.equal(overlaps(['./src\\a.js'], ['src/a.js']).length, 1);
});

test('two developers: one claim per ticket, no shared files, WIP per developer, leases, recover', () => {
  const { sb, alice, bob } = team();
  ok(claim(alice, 'TASK-001'));
  // Bob's checkout never saw Alice's claim; the state branch did.
  assert.equal(JSON.parse(fs.readFileSync(path.join(sb.dir, 'docs/kanban/board.json'), 'utf8')).tasks[0].status, 'IN_PROGRESS');
  refused(claim(bob, 'TASK-001'), /TASK-001 is claimed by claude-medium for alice until/);
  refused(claim(bob, 'CHORE-001'), /CHORE-001 shares files with TASK-001, claimed by claude-medium for alice: src\/a\.js/);
  ok(claim(bob, 'CHORE-002'));
  refused(claim(alice, 'CHORE-003'), /alice already has TASK-001 in progress \(1 per developer\)/);

  const team1 = bob(['team']);
  ok(team1);
  // Oldest claim first; two claims in the same second can come in either order.
  assert.match(team1.stdout, /In progress across the team \(2\): .*TASK-001 by claude-medium for alice/);
  assert.match(team1.stdout, /In progress across the team \(2\): .*CHORE-002 by claude-medium for you/);
  assert.match(sb.run('scripts/kanban/render-board.mjs', ['--check', '--fetch'], { env: { KANBAN_DEVELOPER: 'alice' } }).stdout, /In progress across the team \(2\)/);

  // Renew: only the owner. Recover: only once the lease ended.
  ok(alice(['renew', 'TASK-001']));
  refused(bob(['renew', 'TASK-001']), /claimed for alice, not bob/);
  refused(bob(['recover', 'TASK-001', '--coordinator', 'c', '--model', OPUS]), /claimed by claude-medium for alice until .*their agent may still be working/);
  const store = openStore(sb.dir, { branch: 'kanban/state', remote: 'origin' });
  store.transact((s) => ({ writes: { 'claims/TASK-001.json': { ...s.claims['TASK-001'], lease_until: '2026-01-01T00:00:00Z' } } }), 'expire');
  assert.match(bob(['team']).stdout, /Expired claims .*TASK-001 \(alice, lease ended 2026-01-01T00:00:00Z\)/);
  const freed = bob(['recover', 'TASK-001', '--coordinator', 'c', '--model', OPUS]);
  ok(freed);
  assert.match(freed.stdout, /the expired claim of claude-medium for alice .* is released/);
  assert.doesNotMatch(bob(['team']).stdout, /TASK-001/);

  // A handover releases the claim.
  ok(bob(['handover', 'CHORE-002', '--status', 'BLOCKED', '--reason', 'waiting', '--text', 'Stopped.']));
  assert.equal(store.fetch().ok, true);
  assert.deepEqual(Object.keys(store.snapshot().claims), []);
});

test('two developers get different IDs, and a lock is held by one at a time', () => {
  const { alice, bob, sb, bobDir } = team();
  const a = alice(['create', 'chore', '--title', 'From Alice', ...C]);
  const b = bob(['create', 'chore', '--title', 'From Bob', ...C]);
  ok(a);
  ok(b);
  assert.match(a.stdout, /CHORE-004 created/);
  assert.match(b.stdout, /CHORE-005 created/, 'Bob never saw CHORE-004 in his board, but the counter did');
  ok(alice(['decision', 'new', '--question', 'Q1?', '--blocks', 'TASK-001', ...C]));
  ok(bob(['decision', 'new', '--question', 'Q2?', '--blocks', 'TASK-001', ...C]));
  assert.equal(sb.board().decisions_pending[0].id, 'DEC-001');
  assert.equal(JSON.parse(fs.readFileSync(path.join(bobDir, 'docs/kanban/board.json'), 'utf8')).decisions_pending[0].id, 'DEC-002');

  ok(alice(['lock', 'staging', '--for', 'TASK-001', '--agent', 'w']));
  refused(bob(['lock', 'staging', '--for', 'CHORE-001', '--agent', 'w']), /staging is locked by alice for TASK-001/);
  refused(bob(['unlock', 'staging', '--agent', 'w']), /Only they unlock it/);
  assert.match(bob(['team']).stdout, /Locks: staging held by alice for TASK-001 until/);
  ok(alice(['unlock', 'staging', '--agent', 'w']));
  ok(bob(['lock', 'staging', '--for', 'CHORE-001', '--agent', 'w']));
});

test('compare-and-swap: a write that loses the race starts again from the new tip', () => {
  const { sb, bobDir } = team();
  const cfg = { branch: 'kanban/state', remote: 'origin' };
  const a = openStore(sb.dir, cfg);
  const b = openStore(bobDir, cfg);
  let tries = 0;
  const n = b.transact((s) => {
    tries++;
    // Alice writes between Bob's fetch and Bob's push.
    if (tries === 1) a.transact((x) => ({ writes: { 'counters.json': { ...x.counters, TASK: Number(x.counters.TASK) + 1 } } }), 'alice');
    return { writes: { 'counters.json': { ...s.counters, TASK: Number(s.counters.TASK) + 1 } }, result: Number(s.counters.TASK) + 1 };
  }, 'bob');
  assert.equal(tries, 2);
  assert.equal(n, 4, 'TASK was 2; Alice took 3, Bob 4');
});

test('worktrees: a claim gets its own checkout; commands on the ticket run there; the hook checks its board', () => {
  const sb = sandbox();
  const git = repo(sb);
  const t = runIn(sb.dir, 'alice');
  ok(t(['share', 'init', '--local', '--worktrees', ...C]));
  const r = claim(t, 'TASK-001');
  ok(r);
  const wt = path.join(`${sb.dir}.worktrees`, 'TASK-001');
  assert.match(r.stdout, /Work in .*TASK-001 \(branch feature\/TASK-001-medium-task\)/);
  assert.equal(gitIn(wt)('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'feature/TASK-001-medium-task');
  assert.equal(sb.task('TASK-001').status, 'TODO', 'the main checkout is unchanged');
  assert.equal(JSON.parse(fs.readFileSync(path.join(wt, 'docs/kanban/board.json'), 'utf8')).tasks[0].status, 'IN_PROGRESS');
  assert.match(t(['show', 'TASK-001']).stdout, /"status": "IN_PROGRESS"/, 'show runs in the worktree');

  // The hook reads the worktree's board for a file in the worktree (it used to read the project folder's).
  const opus = sb.transcript('main', OPUS);
  const hook = (file) => sb.hook({ tool_name: 'Edit', tool_input: { file_path: file, old_string: 'a', new_string: 'b' }, transcript_path: opus });
  assert.equal(hook(path.join(wt, 'docs/kanban/board.json')).decision, 'deny');
  assert.equal(hook(path.join(wt, 'src/other.js')).decision, 'deny', "the coordinator stays out of the worker's files while its ticket is in progress");

  ok(t(['handover', 'TASK-001', '--status', 'REVIEW', '--text', 'Done.']));
  assert.match(fs.readFileSync(path.join(wt, 'docs/kanban/handovers/TASK-001.md'), 'utf8'), /## PROGRESS .* REVIEW/);
  refused(t(['worktree', 'TASK-001', '--remove', ...C]), /git worktree remove refused/);
  gitIn(wt)('add', '-A');
  gitIn(wt)('commit', '-qm', 'TASK-001', '--no-verify');
  ok(t(['worktree', 'TASK-001', '--remove', ...C]));
  assert.equal(fs.existsSync(wt), false);
  assert.equal(git('rev-parse', '-q', '--verify', 'refs/heads/feature/TASK-001-medium-task').status, 0, 'the branch stays for the merge');
});

test('merge drivers: two branches that changed different tickets and the same note merge without a conflict', () => {
  const sb = sandbox();
  const git = repo(sb);
  sb.write('.gitattributes', ['docs/kanban/board.json merge=kanban-board', 'docs/kanban/handovers/*.md merge=kanban-note', 'docs/kanban/BOARD.md merge=kanban-ours', 'scripts/git-hooks/* text eol=lf'].join('\n') + '\n');
  git('add', '-A');
  git('commit', '-qm', 'attributes', '--no-verify');
  const setup = spawnSync(process.execPath, [sb.file('scripts/kanban/git-setup.mjs')], { cwd: sb.dir, encoding: 'utf8' });
  ok(setup);
  ok(spawnSync(process.execPath, [sb.file('scripts/kanban/git-setup.mjs'), '--check'], { cwd: sb.dir, encoding: 'utf8' }));
  const t = runIn(sb.dir, 'alice');
  git('checkout', '-qb', 'one');
  ok(t(['edit', 'TASK-001', '--set', 'title=Renamed by one', '--reason', 'r', ...C]));
  git('commit', '-qam', 'one', '--no-verify');
  git('checkout', '-q', 'main');
  git('checkout', '-qb', 'two');
  ok(t(['edit', 'TASK-002', '--set', 'title=Renamed by two', '--reason', 'r', ...C]));
  ok(t(['note', 'TASK-001', '--type', 'FLAG', '--from', 'TASK-002', '--agent', 'w', '--summary', 'Heads up', '--text', 'From two.']));
  git('add', '-A');
  git('commit', '-qm', 'two', '--no-verify');
  const m = git('merge', '--no-edit', 'one');
  assert.equal(m.status, 0, m.stdout + m.stderr);
  const b = sb.board();
  assert.deepEqual([b.tasks[0].title, b.tasks[1].title], ['Renamed by one', 'Renamed by two']);
  const note = sb.read('docs/kanban/handovers/TASK-001.md');
  // Both sides' entries, after the entries they shared (in time order; the same second keeps the branches' order).
  assert.match(note, /## GROOMING [\s\S]*## AMEND /);
  assert.match(note, /## GROOMING [\s\S]*## FLAG .*from TASK-002/);
  assert.equal(note.match(/^## /gm).length, 3);
  ok(sb.render(['--check']));
});

test('jira mirror: creates issues once, moves their status, updates only what changed', async () => {
  const sb = sandbox();
  const b = sb.board();
  b.jira = { site: 'http://127.0.0.1:0', project: 'KAN', points_field: 'customfield_10016', link: 'https://git.example/{id}' };
  sb.setBoard(b);
  ok(sb.render());
  const issues = new Map();
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = body ? JSON.parse(body) : null;
      calls.push(`${req.method} ${req.url.split('?')[0]}`);
      const send = (o) => res.end(JSON.stringify(o));
      const key = req.url.match(/\/issue\/(KAN-\d+)/)?.[1];
      if (req.url === '/rest/api/3/search/jql') return send({ issues: [...issues.values()].map((i) => ({ key: i.key, fields: { labels: i.fields.labels, status: { name: i.status } } })), isLast: true });
      if (req.method === 'POST' && req.url === '/rest/api/3/issue') {
        const k = `KAN-${issues.size + 1}`;
        issues.set(k, { key: k, fields: j.fields, status: 'Backlog' });
        return send({ key: k });
      }
      if (req.method === 'GET' && /transitions/.test(req.url)) return send({ transitions: ['Backlog', 'To Do', 'In Progress', 'Done'].map((n, i) => ({ id: String(i), to: { name: n } })) });
      if (req.method === 'POST' && /transitions/.test(req.url)) {
        issues.get(key).status = ['Backlog', 'To Do', 'In Progress', 'Done'][Number(j.transition.id)];
        return send({});
      }
      if (req.method === 'GET') return send({ key, fields: { status: { name: issues.get(key).status } } });
      if (req.method === 'PUT') {
        Object.assign(issues.get(key).fields, j.fields);
        return send({});
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}`;
  const mirror = (args = []) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [sb.file('scripts/kanban/jira-mirror.mjs'), ...args], { cwd: sb.dir, env: { ...process.env, JIRA_SITE: site, JIRA_EMAIL: 'bot@example.com', JIRA_API_TOKEN: 'x' } });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('exit', (code) => resolve({ code, out }));
    });
  try {
    const first = await mirror();
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /3 created \(STORY-001, TASK-001, TASK-002\), 0 updated, 3 moved/);
    const story = [...issues.values()].find((i) => i.fields.labels.includes('kanban-STORY-001'));
    const task = [...issues.values()].find((i) => i.fields.labels.includes('kanban-TASK-001'));
    assert.deepEqual([story.status, task.status, task.fields.parent, task.fields.customfield_10016], ['To Do', 'To Do', { key: story.key }, 3]);
    assert.match(JSON.stringify(task.fields.description), /Edit it in git, not here.*Handover note: https:\/\/git\.example\/TASK-001/);
    assert.match((await mirror()).out, /0 created, 0 updated, 0 moved, 3 unchanged/);
    ok(sb.ticket(['edit', 'TASK-001', '--set', 'title=Renamed', '--reason', 'r', ...C]));
    calls.length = 0;
    const third = await mirror();
    assert.match(third.out, /0 created, 1 updated \(TASK-001\), 0 moved, 2 unchanged/);
    assert.equal(task.fields.summary, 'TASK-001 Renamed');
    assert.deepEqual(calls.filter((c) => !c.endsWith('/search/jql')), [`PUT /rest/api/3/issue/${task.key}`]);
    const dry = await mirror(['--dry-run']);
    assert.match(dry.out, /\[dry run\] .*3 unchanged/);
  } finally {
    server.close();
  }
});
