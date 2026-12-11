// 0.11: decision cards the developers vote on, signed votes, the merge check, and story proof (protocol 11).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadTeam, readVotes, tally, writeVote } from '../scripts/kanban/vote-lib.mjs';
import { OPUS, SONNET, sandbox } from './helpers.mjs';

const C = ['--agent', 'claude-large', '--model', OPUS];
const ok = (r) => assert.equal(r.status, 0, r.stderr + r.stdout);
const refused = (r, re) => {
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, re);
};
const claim = (sb, id) => sb.ticket(['claim', id, '--worker', 'claude-medium', '--model', SONNET]);
const ALICE = { id: 'alice', name: 'Alice', email: 'alice@example.com' };
const BOB = { id: 'bob', name: 'Bob' };
const TWO = { developers: [ALICE, BOB], product_owner: 'alice', vote_deadline_hours: 72, signing: 'none' };
const ONE = { developers: [ALICE], product_owner: 'alice', vote_deadline_hours: 72, signing: 'none' };
function withTeam(sb, team = TWO) {
  sb.write('docs/kanban/team.json', JSON.stringify(team, null, 2) + '\n');
  return loadTeam(sb.dir);
}
const vote = (sb, card, voter, choice, extra = {}) => writeVote(sb.dir, loadTeam(sb.dir), { card, voter, choice, ...extra });
function finish(sb, id) {
  ok(claim(sb, id));
  ok(sb.ticket(['handover', id, '--status', 'REVIEW', '--text', 'Done.']));
  ok(sb.ticket(['review', id, '--outcome', 'DONE', '--reviewer', 'claude-large', '--model', OPUS, '--text', 'verify ok']));
}
const hasSsh = !spawnSync('ssh-keygen', ['-?'], { encoding: 'utf8' }).error;

test('the rule: one developer decides; consensus; majority after the deadline; the product owner breaks a tie', () => {
  const dev = (id) => ({ id });
  const T = { developers: ['alice', 'bob', 'carol'].map(dev), product_owner: 'alice', deadline_hours: 72, signing: 'none' };
  const card = { id: 'DEC-001', kind: 'question', options: [{ id: 'A', label: 'a' }, { id: 'B', label: 'b' }], raised_at: '2026-01-01T00:00:00Z', deadline: '2026-01-04T00:00:00Z' };
  const v = (voter, choice, tiebreak = false) => ({ voter, choice, tiebreak, valid: true, comment: '' });
  const early = Date.parse('2026-01-02T00:00:00Z');
  const late = Date.parse('2026-01-05T00:00:00Z');

  const one = tally(card, [v('alice', 'B')], { ...T, developers: [dev('alice')] }, early);
  assert.deepEqual([one.state, one.choice, one.how], ['passed', 'B', 'single']);
  assert.equal(tally(card, [v('alice', 'abstain')], { ...T, developers: [dev('alice')] }, early).state, 'open');

  assert.deepEqual(Object.values(pick(tally(card, [v('alice', 'A'), v('bob', 'A'), v('carol', 'A')], T, early))), ['passed', 'A', 'consensus']);
  assert.deepEqual(Object.values(pick(tally(card, [v('alice', 'A'), v('bob', 'A'), v('carol', 'abstain')], T, early))), ['passed', 'A', 'consensus']);
  const waiting = tally(card, [v('alice', 'A'), v('bob', 'A')], T, early);
  assert.deepEqual([waiting.state, waiting.missing], ['open', ['carol']]);
  const split = tally(card, [v('alice', 'A'), v('bob', 'B'), v('carol', 'A')], T, early);
  assert.deepEqual([split.state, split.split], ['open', true]);

  assert.deepEqual(Object.values(pick(tally(card, [v('alice', 'A'), v('bob', 'B'), v('carol', 'A')], T, late))), ['passed', 'A', 'majority']);
  const tie = tally(card, [v('alice', 'A'), v('bob', 'B')], T, late);
  assert.deepEqual([tie.state, tie.leading], ['tiebreak', ['A', 'B']]);
  assert.equal(tally(card, [v('alice', 'A'), v('bob', 'B'), v('bob', 'B', true)], T, late).state, 'tiebreak', 'only the product owner breaks a tie');
  assert.deepEqual(Object.values(pick(tally(card, [v('alice', 'A'), v('bob', 'B'), v('alice', 'B', true)], T, late))), ['passed', 'B', 'product_owner']);
  assert.deepEqual(tally(card, [], T, late).leading, ['A', 'B'], 'nobody voted by the deadline: the product owner chooses from every option');

  const outsider = tally({ ...card, voters: ['alice', 'bob'] }, [v('alice', 'A'), v('carol', 'B')], T, early);
  assert.deepEqual([outsider.state, outsider.missing], ['open', ['bob']]);
  assert.match(outsider.invalid[0] ?? '', /carol is not a voter/);
});
const pick = (t) => ({ state: t.state, choice: t.choice, how: t.how });

test('signed votes: a vote counts only with a signature by the voter\'s own key', { skip: !hasSsh && 'ssh-keygen not available' }, () => {
  const sb = sandbox();
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-keys-'));
  const key = (name) => {
    const f = path.join(keys, name);
    const r = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return { file: f, pub: fs.readFileSync(`${f}.pub`, 'utf8').trim() };
  };
  const [a, b] = [key('alice'), key('bob')];
  const team = withTeam(sb, { ...TWO, signing: 'ssh', developers: [{ ...ALICE, key: a.pub }, { ...BOB, key: b.pub }] });
  assert.equal(team.problem, null);
  writeVote(sb.dir, team, { card: 'DEC-001', voter: 'alice', choice: 'A', keyFile: a.file });
  writeVote(sb.dir, team, { card: 'DEC-001', voter: 'bob', choice: 'A', keyFile: a.file });
  const votes = readVotes(sb.dir, 'DEC-001', team);
  assert.deepEqual(votes.map((x) => [x.voter, x.valid]), [['alice', true], ['bob', false]]);
  assert.match(votes[1].problem, /no valid signature by bob's key/);
  // An edited vote no longer matches its signature; a vote without one does not count.
  const f = sb.file('docs/kanban/votes/DEC-001/alice.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"A"', '"B"'));
  assert.equal(readVotes(sb.dir, 'DEC-001', team)[0].valid, false);
  fs.rmSync(`${f}.sig`);
  assert.equal(readVotes(sb.dir, 'DEC-001', team)[0].valid, false);
  // Line endings do not break a signature (git autocrlf).
  writeVote(sb.dir, team, { card: 'DEC-002', voter: 'bob', choice: 'B', keyFile: b.file });
  const g = sb.file('docs/kanban/votes/DEC-002/bob.json');
  fs.writeFileSync(g, fs.readFileSync(g, 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(readVotes(sb.dir, 'DEC-002', team)[0].valid, true);
  assert.equal(loadTeam(sb.dir).problem, null);
  sb.write('docs/kanban/team.json', JSON.stringify({ ...TWO, signing: 'ssh' }));
  assert.match(loadTeam(sb.dir).problem, /"alice" has no SSH public "key"/);
});

test('a question card: an agent asks, the developers vote, the coordinator applies; nobody answers for them', () => {
  const sb = sandbox();
  withTeam(sb);
  ok(sb.ticket(['decision', 'new', '--question', 'Which queue?', '--option', 'SQS :: managed, cheap', '--option', 'SNS :: fan-out', '--blocks', 'TASK-001', '--agent', 'medium-worker', '--model', SONNET]));
  const card = sb.board().decisions_pending[0];
  assert.equal(card.kind, 'question');
  assert.deepEqual(card.options, [{ id: 'A', label: 'SQS', analysis: 'managed, cheap' }, { id: 'B', label: 'SNS', analysis: 'fan-out' }]);
  assert.match(card.deadline, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  refused(claim(sb, 'TASK-001'), /DEC-001 waits on the developers' vote.*open, 0\/2 voted/);
  refused(sb.ticket(['decision', 'DEC-001', '--apply', ...C]), /has not passed: open, 0\/2 voted \(waiting on alice, bob\)/);
  refused(sb.ticket(['decision', 'DEC-001', '--resolve', 'SQS, says the user.', ...C]), /this board votes/);
  vote(sb, 'DEC-001', 'alice', 'A', { comment: 'cheaper to run' });
  assert.match(sb.ticket(['decision', 'DEC-001']).stdout, /open, 1\/2 voted \(waiting on bob\)/);
  vote(sb, 'DEC-001', 'bob', 'A');
  const status = sb.ticket(['decision', 'DEC-001']);
  assert.match(status.stdout, /passed: A \(SQS\) by consensus/);
  assert.match(status.stdout, /alice \(A\): cheaper to run/);
  const brief = sb.render(['--check']);
  assert.match(brief.stdout, /Passed, to apply \(ticket\.mjs decision <DEC-ID> --apply\): DEC-001/);
  ok(sb.ticket(['decision', 'DEC-001', '--apply', ...C]));
  const b = sb.board();
  assert.deepEqual(b.decisions_pending, []);
  assert.deepEqual([b.decisions_closed[0].id, b.decisions_closed[0].outcome.choice, b.decisions_closed[0].outcome.how], ['DEC-001', 'A', 'consensus']);
  const note = sb.read('docs/kanban/handovers/TASK-001.md');
  assert.match(note, /## DECISION .* RESOLVED/);
  assert.match(note, /\*\*Decided\*\*\nA: SQS \(managed, cheap\)/);
  assert.match(note, /Votes: alice: A, bob: A\./);
  ok(claim(sb, 'TASK-001'));
  assert.match(sb.ticket(['decision', 'DEC-001']).stdout, /DEC-001 closed .*: A by consensus/);
  ok(sb.render(['--check']));
});

test('adr, tier, and design cards: a passed card is the only way to accept an ADR, override a tier, or take a changed design', () => {
  const sb = sandbox();
  withTeam(sb, ONE);
  // ADR
  fs.mkdirSync(sb.file('docs/adr'), { recursive: true });
  sb.write('docs/adr/0007-queues.md', '# Queues\n\n| | |\n| --- | --- |\n| Status | Proposed |\n\nText.\n');
  ok(sb.ticket(['groom', 'TASK-001', '--adr', 'ADR-0007', ...C]));
  refused(claim(sb, 'TASK-001'), /0007-queues\.md is "Proposed"/);
  ok(sb.ticket(['decision', 'new', '--kind', 'adr', '--adr', 'ADR-0007', ...C]));
  const adrCard = sb.board().decisions_pending[0];
  assert.deepEqual([adrCard.kind, adrCard.blocks, adrCard.change], ['adr', ['TASK-001'], { adr: 'ADR-0007' }]);
  refused(sb.ticket(['decision', 'new', '--kind', 'adr', '--adr', 'ADR-0007', ...C]), /DEC-001 already votes on this/);
  vote(sb, 'DEC-001', 'alice', 'accept');
  ok(sb.ticket(['decision', 'DEC-001', '--apply', ...C]));
  assert.match(sb.read('docs/adr/0007-queues.md'), /\| Status \| Accepted \|/);
  ok(claim(sb, 'TASK-001'));

  // Tier: accept writes the override, reject leaves the ticket as it is.
  ok(sb.ticket(['decision', 'new', '--kind', 'tier', '--ticket', 'TASK-002', '--tier', 'large', '--agent', 'claude-large']));
  vote(sb, 'DEC-002', 'alice', 'accept');
  ok(sb.ticket(['decision', 'DEC-002', '--apply', ...C]));
  assert.deepEqual([sb.task('TASK-002').tier_override.tier, sb.task('TASK-002').model], ['large', 'large']);
  assert.match(sb.task('TASK-002').tier_override.reason, /DEC-002, passed by the one developer/);
  ok(sb.ticket(['decision', 'new', '--kind', 'tier', '--ticket', 'TASK-002', '--tier', 'none', '--agent', 'claude-large']));
  vote(sb, 'DEC-003', 'alice', 'reject', { comment: 'keep it large' });
  ok(sb.ticket(['decision', 'DEC-003', '--apply', ...C]));
  assert.equal(sb.task('TASK-002').tier_override.tier, 'large');
  assert.equal(sb.board().decisions_closed.at(-1).outcome.choice, 'reject');

  // Design: a changed source opens a card instead of being re-recorded; the board stays usable meanwhile.
  fs.mkdirSync(sb.file('docs/design'), { recursive: true });
  sb.write('docs/design/flow.md', '# Flow\n\nA -> B\n');
  ok(sb.ticket(['design', 'docs/design/flow.md', ...C]));
  const was = sb.board().design_sources[0].sha256;
  sb.write('docs/design/flow.md', '# Flow\n\nA -> C\n');
  const opened = sb.ticket(['design', 'docs/design/flow.md', ...C]);
  ok(opened);
  assert.match(opened.stdout, /DEC-004 is open for the developers' vote/);
  assert.equal(sb.board().design_sources[0].sha256, was);
  const check = sb.render(['--check']);
  ok(check);
  assert.match(check.stdout, /design source docs\/design\/flow\.md changed; DEC-004 open, 0\/1 voted/);
  vote(sb, 'DEC-004', 'alice', 'accept');
  ok(sb.ticket(['decision', 'DEC-004', '--apply', ...C]));
  assert.notEqual(sb.board().design_sources[0].sha256, was);
  ok(sb.render(['--check']));
});

test('merge check: a tier change needs a passed card in CI; at commit time it is only a warning', () => {
  const sb = sandbox();
  withTeam(sb, ONE);
  const git = (...a) => spawnSync('git', ['-C', sb.dir, ...a], { encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'core.autocrlf', 'false');
  sb.write('.gitignore', 'docs/kanban/.script-writes.json\n.kanban/\n');
  git('add', '-A');
  git('commit', '-qm', 'base', '--no-verify');
  git('branch', '-M', 'base');
  git('checkout', '-qb', 'feature');
  const ci = () => sb.run('scripts/kanban/precommit-check.mjs', ['--ci', 'base']);

  // By hand, without a card.
  const b = sb.board();
  b.tasks[1].tier_override = { tier: 'large', reason: 'I said so' };
  b.tasks[1].model = 'large';
  sb.setBoard(b);
  ok(sb.render());
  git('add', '-A');
  const pre = sb.run('scripts/kanban/precommit-check.mjs', [], { env: { KANBAN_ALLOW_MANUAL_EDIT: '1' } });
  assert.equal(pre.status, 0, pre.stderr);
  assert.match(pre.stderr, /warning, the developers' decisions.*\n.*TASK-002: tier_override none -> large has no passed tier card/);
  git('commit', '-qm', 'by hand', '--no-verify');
  const failed = ci();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /merge check: the developers' decisions/);

  // With a passed card.
  git('reset', '-q', '--hard', 'base');
  ok(sb.ticket(['decision', 'new', '--kind', 'tier', '--ticket', 'TASK-002', '--tier', 'large', ...C]));
  vote(sb, 'DEC-001', 'alice', 'accept');
  ok(sb.ticket(['decision', 'DEC-001', '--apply', ...C]));
  git('add', '-A');
  git('commit', '-qm', 'by vote', '--no-verify');
  const passed = ci();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /merge check: OK/);

  // A card recorded as passed that its votes do not pass.
  fs.writeFileSync(sb.file('docs/kanban/votes/DEC-001/alice.json'), fs.readFileSync(sb.file('docs/kanban/votes/DEC-001/alice.json'), 'utf8').replace('"accept"', '"reject"'));
  git('commit', '-qam', 'changed vote', '--no-verify');
  const forged = ci();
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /DEC-001 is recorded as passed \(accept by the one developer\), but its votes .* say: passed reject/);
});

test('story proof: runs once the tickets are done; the developers approve; changes become a task; close waits on approval', async () => {
  const sb = sandbox();
  withTeam(sb);
  sb.write('proof.cjs', "const fs=require('fs'),p=require('path');fs.writeFileSync(p.join(process.env.KANBAN_PROOF_DIR,'home.png'),'png');console.log('ok');\n");
  ok(sb.ticket(['groom', 'STORY-001', '--proof-cmd', 'node proof.cjs', ...C]));
  refused(sb.ticket(['groom', 'TASK-001', '--proof-cmd', 'x', ...C]), /proof_cmd is for a story/);
  refused(sb.ticket(['proof', 'STORY-001', '--submit', ...C]), /tickets that are not closed: TASK-001 \(TODO\)/);
  finish(sb, 'TASK-001');
  finish(sb, 'TASK-002');
  assert.match(sb.ticket(['proof', 'STORY-001']).stdout, /no proof run yet/);

  const submit = async () => {
    const r = sb.ticket(['proof', 'STORY-001', '--submit', ...C]);
    ok(r);
    assert.match(r.stdout, /PROOF-STORY-001 run \S+ running/);
    for (let i = 0; i < 100 && JSON.parse(sb.read('docs/kanban/proof/STORY-001.json')).status === 'running'; i++) await new Promise((res) => setTimeout(res, 200));
    return JSON.parse(sb.read('docs/kanban/proof/STORY-001.json'));
  };
  const m = await submit();
  assert.equal(m.status, 'passed');
  assert.deepEqual(m.scenarios.map((s) => [s.status, s.media.map((x) => [x.file, x.kind])]), [['passed', [['home.png', 'screenshot']]]]);
  assert.ok(fs.existsSync(sb.file(`.kanban/proof/STORY-001/${m.run}/home.png`)));
  refused(sb.ticket(['close', 'STORY-001', '--text', 'Knowledge: none', ...C]), /closes once the developers approved its proof.*waits on approval by alice, bob/);

  // A request for changes becomes a task under the story, once.
  vote(sb, 'PROOF-STORY-001', 'alice', 'changes', { run: m.run, comment: 'The header is cut off.' });
  assert.match(sb.ticket(['proof', 'STORY-001']).stdout, /changes requested by alice: "The header is cut off\."/);
  const recorded = sb.ticket(['proof', 'STORY-001', ...C]);
  ok(recorded);
  assert.match(recorded.stdout, /Created TASK-003 in BACKLOG under STORY-001/);
  assert.equal(sb.task('TASK-003').parent, 'STORY-001');
  assert.match(sb.task('TASK-003').description, /The header is cut off\./);
  ok(sb.ticket(['proof', 'STORY-001', ...C]));
  assert.equal(sb.board().tasks.length, 3, 'the same request makes one task');
  ok(sb.ticket(['groom', 'TASK-003', '--points', '1', ...C]));
  ok(sb.ticket(['status', 'TASK-003', '--to', 'ABANDONED', '--reason', 'test', ...C]));

  // A new run; votes on the old run no longer count. Bob approves everything that passes.
  const m2 = await submit();
  assert.notEqual(m2.run, m.run);
  vote(sb, '_settings', 'bob', null, { auto_approve: true });
  assert.match(sb.ticket(['proof', 'STORY-001']).stdout, /waits on approval by alice \(approved: bob \(auto-approved\)\)/);
  vote(sb, 'PROOF-STORY-001', 'alice', 'approve', { run: m2.run });
  assert.match(sb.ticket(['proof', 'STORY-001']).stdout, /approved by alice, bob \(auto-approved\)/);
  ok(sb.ticket(['close', 'STORY-001', '--text', 'Knowledge: none', ...C]));
});

test('a failing proof run is never approved, also not by auto-approve', () => {
  const sb = sandbox();
  withTeam(sb, ONE);
  sb.write('proof.cjs', 'process.exit(3)\n');
  ok(sb.ticket(['groom', 'STORY-001', '--proof-cmd', 'node proof.cjs', ...C]));
  const r = sb.run('scripts/kanban/proof.mjs', ['run', 'STORY-001']);
  assert.equal(r.status, 1);
  vote(sb, '_settings', 'alice', null, { auto_approve: true });
  assert.match(sb.ticket(['proof', 'STORY-001']).stdout, /PROOF-STORY-001 run \S+ failed/);
});

test('delegation hook: agents never write votes, the roster, or proof results, and never sign or post a vote', () => {
  const sb = sandbox();
  withTeam(sb);
  const opus = sb.transcript('main', OPUS);
  for (const rel of ['docs/kanban/votes/DEC-001/alice.json', 'docs/kanban/team.json', 'docs/kanban/proof/STORY-001.json']) {
    const r = sb.hook({ tool_name: 'Write', tool_input: { file_path: sb.file(rel), content: '{}' }, transcript_path: opus });
    assert.equal(r.decision, 'deny', rel);
    assert.match(r.reason, /Only the developers vote/);
  }
  for (const command of [
    'echo {} > docs/kanban/votes/DEC-001/alice.json',
    'ssh-keygen -Y sign -n scrum-kanban-vote -f ~/.ssh/id_ed25519 vote.json',
    'curl -X POST -H "X-Kanban-Token: x" http://127.0.0.1:4477/api/vote -d "{}"',
  ]) {
    assert.equal(sb.hook({ tool_name: 'Bash', tool_input: { command }, transcript_path: opus }).decision, 'deny', command);
  }
});

test('web board: the votes API needs the token from the printed address; a vote is written for the developer', async () => {
  const sb = sandbox();
  withTeam(sb);
  ok(sb.ticket(['decision', 'new', '--question', 'Which queue?', '--option', 'SQS', '--option', 'SNS', '--blocks', 'TASK-001', ...C]));
  const server = spawn(process.execPath, [sb.file('scripts/kanban/board-server.mjs'), '--port=0', '--as=bob'], { cwd: sb.dir });
  try {
    const url = await new Promise((resolve, reject) => {
      let out = '';
      server.stdout.on('data', (d) => {
        out += d;
        const m = out.match(/(http:\/\/127\.0\.0\.1:\d+\/)#token=([0-9a-f]+)/);
        if (m) resolve({ base: m[1], token: m[2] });
      });
      server.on('exit', () => reject(new Error(out)));
      setTimeout(() => reject(new Error(`no address: ${out}`)), 10000);
    });
    const cards = await (await fetch(`${url.base}api/cards`)).json();
    assert.equal(cards.me, 'bob');
    assert.deepEqual([cards.decisions[0].id, cards.decisions[0].summary], ['DEC-001', 'open, 0/2 voted (waiting on alice, bob), deadline ' + cards.decisions[0].deadline]);
    const post = (token, body) => fetch(`${url.base}api/vote`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kanban-Token': token }, body: JSON.stringify(body) });
    assert.equal((await post('wrong', { card: 'DEC-001', choice: 'A' })).status, 403);
    assert.equal((await post(url.token, { card: 'DEC-001', choice: 'Z' })).status, 400);
    const r = await post(url.token, { card: 'DEC-001', choice: 'B', comment: 'fan-out' });
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(JSON.parse(sb.read('docs/kanban/votes/DEC-001/bob.json')), { card: 'DEC-001', voter: 'bob', choice: 'B', comment: 'fan-out', at: (await r.json()).at });
    assert.equal((await fetch(`${url.base}api/tiebreak`, { method: 'POST', headers: { 'X-Kanban-Token': url.token }, body: JSON.stringify({ card: 'DEC-001', choice: 'B' }) })).status, 403, 'bob is not the product owner');
  } finally {
    server.kill();
  }
});

test('mcp: a worker asks the developers with kanban_ask and reads the card with kanban_decision_status', () => {
  const sb = sandbox();
  withTeam(sb);
  const msgs = [
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kanban_ask', arguments: { question: 'Retry or fail?', options: [{ label: 'Retry', analysis: 'slower, safer' }, { label: 'Fail' }], blocks: ['TASK-001'] } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'kanban_decision_status', arguments: { id: 'DEC-001' } } },
  ];
  const r = sb.run('scripts/kanban/mcp-server.mjs', ['--role', 'worker'], { env: { KANBAN_TIER: 'medium', KANBAN_MODEL: SONNET }, input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n' });
  const [, asked, status] = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.match(asked.result.content[0].text, /DEC-001 is open for the developers' vote .* 2 voters, blocks TASK-001/);
  assert.match(status.result.content[0].text, /DEC-001 \(question\) open, 0\/2 voted[\s\S]*A: Retry \(slower, safer\)\n {2}B: Fail/);
  assert.equal(sb.board().decisions_pending[0].raised_by, 'medium-worker');
});

test('a board without team.json keeps the user-answered decisions of 0.10', () => {
  const sb = sandbox();
  ok(sb.ticket(['decision', 'new', '--question', 'Which queue?', '--blocks', 'TASK-001', ...C]));
  assert.equal(sb.board().decisions_pending[0].kind, undefined);
  refused(sb.ticket(['decision', 'new', '--kind', 'adr', '--adr', 'ADR-1', ...C]), /an adr card needs docs\/kanban\/team\.json/);
  refused(sb.ticket(['decision', 'DEC-001', '--apply', ...C]), /--apply needs docs\/kanban\/team\.json/);
  ok(sb.ticket(['decision', 'DEC-001', '--resolve', 'SQS.', ...C]));
});
