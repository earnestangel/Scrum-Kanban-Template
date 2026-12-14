// 0.14: the validator and the scout, the review gate, and the worker's checkpoint (protocol 6.3.2, 6.5, 13).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { OPUS, SONNET, sandbox } from './helpers.mjs';

const HAIKU = 'claude-haiku-5-5';
const GOOD = { summary: 'Built it.', files_changed: ['src/a.js'], acceptance: [{ met: true, evidence: 'verify passes' }], choices_made: [] };
const PASS = { summary: 'Every item met.', acceptance: [{ met: true, evidence: 'src/a.js:3, test "works" passes' }], scope: 'Only src/a.js.' };
const toReview = (sb, id = 'TASK-001') => {
  assert.equal(sb.ticket(['claim', id, '--worker', 'w', '--model', SONNET]).status, 0);
  assert.equal(sb.ticket(['verify', id]).status, 0);
  const r = sb.ticket(['handover', id, '--status', 'REVIEW', '--json', '-', '--terse'], { input: JSON.stringify(GOOD) });
  assert.equal(r.status, 0, r.stderr);
};
const validation = (sb, outcome, fields, { id = 'TASK-001', model = SONNET } = {}) =>
  sb.ticket(['validation', id, '--outcome', outcome, '--agent', 'medium-validator', '--model', model, '--json', '-', '--terse'], { input: JSON.stringify(fields) });
const review = (sb, outcome, extra = [], id = 'TASK-001') => sb.ticket(['review', id, '--outcome', outcome, ...extra, '--reviewer', 'c', '--model', OPUS, '--text', 'Checked.']);

// JSON-RPC over stdio: initialize, then each call; returns the responses after initialize.
function mcp(sb, role, env, calls) {
  const msgs = [
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 1, ...c })),
  ];
  const r = sb.run('scripts/kanban/mcp-server.mjs', ['--role', role], { env, input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n' });
  return { lines: r.stdout.trim() ? r.stdout.trim().split('\n').map((l) => JSON.parse(l)) : [], stderr: r.stderr, status: r.status };
}
const call = (name, args = {}) => ({ method: 'tools/call', params: { name, arguments: args } });
const text = (res) => res.result.content[0].text;

test('review gate: a ticket of 2 points or more needs a VALIDATION PASS after its last handover before DONE', () => {
  const sb = sandbox({ validator: true });
  toReview(sb);
  const refused = review(sb, 'DONE');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /TASK-001 \(3 points\) needs a VALIDATION PASS after its last handover before DONE .*Dispatch ticket-validator-medium with "Validate TASK-001\."/);
  assert.match(sb.ticket(['review-pack', 'TASK-001']).stdout, /## Validation\n\nNone yet; DONE needs a PASS/);

  // A validator reruns verify after the handover, on the medium tier or above.
  const rec = JSON.parse(sb.read('.kanban/verify/TASK-001.json'));
  sb.write('.kanban/verify/TASK-001.json', JSON.stringify({ ...rec, at: '2026-01-01T00:00:00Z' }));
  assert.match(validation(sb, 'PASS', PASS).stderr, /needs verify run after the handover/);
  assert.equal(sb.ticket(['verify', 'TASK-001']).status, 0);
  assert.match(validation(sb, 'PASS', PASS, { model: HAIKU }).stderr, /tier "medium"/);
  assert.match(validation(sb, 'PASS', { ...PASS, acceptance: [{ met: false, evidence: 'missing' }] }).stderr, /item 1 is not met or have no evidence: the validation is FAIL/);
  assert.match(validation(sb, 'FAIL', PASS).stderr, /a FAIL validation needs "findings"/);
  assert.match(validation(sb, 'PASS', { ...PASS, acceptance: [] }).stderr, /the ticket has 1 acceptance item; "acceptance" has 0/);

  const failed = validation(sb, 'FAIL', { ...PASS, findings: ['src/a.js:3 does not handle an empty list'] });
  assert.equal(failed.status, 0, failed.stderr);
  const note = sb.read('docs/kanban/handovers/TASK-001.md');
  assert.match(note, /^## VALIDATION · \S+ · medium-validator \(claude-sonnet-5-5\) · FAIL$/m);
  assert.match(note, /\*\*Findings\*\*\n- src\/a\.js:3 does not handle an empty list/);
  assert.equal(sb.task('TASK-001').last_actor.role, 'validator');
  assert.match(review(sb, 'DONE').stderr, /The last validation is FAIL: send it back with --outcome REWORK/);
  assert.match(sb.ticket(['review-pack', 'TASK-001']).stdout, /## Validation: FAIL/);

  // REWORK, a new handover: the old validation no longer counts.
  assert.equal(review(sb, 'REWORK', ['--reason', 'tests']).status, 0);
  toReview(sb);
  assert.match(review(sb, 'DONE').stderr, /Dispatch ticket-validator-medium/);
  assert.equal(sb.ticket(['verify', 'TASK-001']).status, 0);
  assert.equal(validation(sb, 'PASS', PASS).status, 0);
  const pack = sb.ticket(['review-pack', 'TASK-001']).stdout;
  assert.match(pack, /## Validation: PASS/);
  assert.match(pack, /\| 1 \| works \| yes \| src\/a\.js:3, test "works" passes \|/);
  const done = review(sb, 'DONE');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(sb.task('TASK-001').status, 'DONE');

  // From validator_min_points up only; "optional" and "off" never gate.
  const b = sb.board();
  b.review = { validator: 'required', validator_min_points: 3 };
  sb.setBoard(b);
  toReview(sb, 'TASK-002');
  assert.equal(review(sb, 'DONE', [], 'TASK-002').status, 0, 'TASK-002 has 2 points');
  assert.match(validation(sb, 'PASS', PASS, { id: 'TASK-002' }).stderr, /TASK-002 is DONE; only a REVIEW ticket is validated/);
});

test("checkpoint: the worker's CHECKPOINT keeps the ticket IN_PROGRESS; the context pack shows the last one", () => {
  const sb = sandbox();
  const cp = (fields, extra = []) => sb.ticket(['checkpoint', 'TASK-001', ...extra, '--json', '-', '--terse'], { input: JSON.stringify(fields) });
  assert.match(cp({ next: 'x', left: ['y'] }).stderr, /TASK-001 is TODO; a checkpoint is for an IN_PROGRESS ticket/);
  assert.equal(sb.ticket(['claim', 'TASK-001', '--worker', 'w', '--model', SONNET]).status, 0);
  assert.match(cp({ left: ['y'] }).stderr, /needs "next"/);
  assert.match(cp({ next: 'x' }).stderr, /needs "left"/);
  assert.match(cp({ next: 'x', left: ['y'], colour: 1 }).stderr, /"colour" is not one of them/);
  assert.match(cp({ next: 'x', left: ['y'] }, ['--worker', 'other']).stderr, /claimed by w, not other/);
  assert.equal(cp({ done: ['parser'], left: ['tests'], next: 'first checkpoint step', files: ['src/a.js'] }).status, 0);
  assert.equal(sb.ticket(['verify', 'TASK-001']).status, 0);
  const second = cp({ done: ['parser', 'tests'], left: ['docs'], next: 'write the README section', files: ['src/a.js', 'test/a.test.js'] }, ['--worker', 'w']);
  assert.equal(second.status, 0, second.stderr);
  const note = sb.read('docs/kanban/handovers/TASK-001.md');
  assert.match(note, /^## CHECKPOINT · \S+ · w \(claude-sonnet-5-5\)$/m);
  assert.match(note, /\*\*Next\*\*\nwrite the README section\n\n\*\*Files\*\*\n- src\/a\.js\n- test\/a\.test\.js\n\n\*\*Last verify\*\*\nPASS at /);
  assert.equal(sb.task('TASK-001').status, 'IN_PROGRESS');
  const ctx = sb.ticket(['context', 'TASK-001', '--budget', '6000']).stdout;
  assert.match(ctx, /write the README section/);
  assert.doesNotMatch(ctx, /first checkpoint step/, 'only the last checkpoint');
});

test('mcp-server: the validator and scout roles; a medium validator serves tickets up to medium', () => {
  const sb = sandbox({ validator: true });
  const env = { KANBAN_TIER: 'medium', KANBAN_MODEL: SONNET };
  const { lines: v } = mcp(sb, 'validator', env, [{ method: 'tools/list' }]);
  assert.deepEqual(v[1].result.tools.map((t) => t.name).sort(), ['kanban_context', 'kanban_protocol', 'kanban_review_pack', 'kanban_show', 'kanban_validation', 'kanban_verify']);
  const { lines: s } = mcp(sb, 'scout', env, [{ method: 'tools/list' }]);
  assert.deepEqual(s[1].result.tools.map((t) => t.name).sort(), ['kanban_context', 'kanban_protocol', 'kanban_show']);
  const small = mcp(sb, 'validator', { KANBAN_TIER: 'small', KANBAN_MODEL: HAIKU }, []);
  assert.equal(small.status, 1);
  assert.match(small.stderr, /KANBAN_TIER must be one of medium, large for the validator role/);

  toReview(sb);
  const { lines } = mcp(sb, 'validator', env, [
    call('kanban_review_pack', { id: 'TASK-001' }),
    call('kanban_verify', { id: 'TASK-001' }),
    call('kanban_validation', { id: 'TASK-001', outcome: 'PASS', ...PASS }),
    call('kanban_handover', { id: 'TASK-001', status: 'REVIEW', ...GOOD }),
  ]);
  const [, pack, verified, validated, handover] = lines;
  assert.match(text(pack), /## Validation\n\nNone yet/);
  assert.match(text(verified), /verify PASS/);
  assert.ok(!validated.result.isError, text(validated));
  assert.match(sb.read('docs/kanban/handovers/TASK-001.md'), /^## VALIDATION · \S+ · medium-validator \(claude-sonnet-5-5\) · PASS$/m);
  assert.match(text(handover), /Unknown tool "kanban_handover" for the validator role/);
  assert.equal(review(sb, 'DONE').status, 0);
});

test('hook: validator and scout dispatch; they change no file; only a validator writes a validation', () => {
  const sb = sandbox({ validator: true });
  assert.equal(sb.run('scripts/kanban/mcp-setup.mjs').status, 0);
  const opus = sb.transcript('main', OPUS);
  const dispatch = (type, prompt, model) => sb.hook({ tool_name: 'Agent', tool_input: { subagent_type: type, prompt, ...(model ? { model } : {}) }, transcript_path: opus });

  const early = dispatch('ticket-validator-medium', 'Validate TASK-001.');
  assert.equal(early.decision, 'deny');
  assert.match(early.reason, /TASK-001 is TODO\. A validator checks a REVIEW ticket/);
  assert.equal(dispatch('ticket-scout', 'Scout TASK-002: which files does the parser touch?').decision, 'allow');
  assert.equal(dispatch('ticket-scout', 'Scout: where is the config read?').decision, 'allow');
  toReview(sb);
  assert.equal(dispatch('ticket-validator-medium', 'Validate TASK-001.').decision, 'allow');
  assert.equal(dispatch('ticket-validator-large', 'Validate TASK-001.').decision, 'allow', 'a higher tier may validate');
  assert.match(dispatch('ticket-validator-medium', 'Validate it.').reason, /Name the ticket/);
  assert.match(dispatch('ticket-validator-medium', 'Validate TASK-001.', 'haiku').reason, /needs a validator on "medium" or above/);

  const mcpCall = (tool, extra = {}) => sb.hook({ tool_name: tool, tool_input: {}, transcript_path: opus, ...extra });
  const validator = { agent_id: 'v1', agent_type: 'ticket-validator-medium' };
  const scout = { agent_id: 's1', agent_type: 'ticket-scout' };
  assert.match(mcpCall('mcp__kanban-validator__kanban_validation').reason, /belong to the ticket-validator-<tier> agent/);
  assert.equal(mcpCall('mcp__kanban-validator__kanban_validation', validator).decision, 'allow');
  assert.equal(mcpCall('mcp__kanban-scout__kanban_context', scout).decision, 'allow');
  assert.equal(mcpCall('mcp__kanban__kanban_review', validator).decision, 'deny');

  const edit = (who) => sb.hook({ tool_name: 'Edit', tool_input: { file_path: path.join(sb.dir, 'src/a.js') }, transcript_path: opus, ...who });
  assert.match(edit(validator).reason, /reads and reports; it changes no file\. Findings go into the validation/);
  assert.match(edit(scout).reason, /reads and reports; it changes no file/);
  const shell = (who, model = SONNET) => sb.hook({ tool_name: 'Bash', tool_input: { command: `node scripts/kanban/ticket.mjs validation TASK-001 --outcome PASS --agent v --model ${model} --json -` }, transcript_path: opus, ...who });
  assert.match(shell({}, OPUS).reason, /ticket\.mjs validation is the validator's record/);
  assert.match(shell({ agent_id: 'w1', agent_type: 'ticket-worker-medium' }).reason, /validator's record/);
  assert.equal(shell(validator).decision, 'allow');
});

test('mcp-setup: validator and scout agents, compaction windows per tier, and the coordinator window in settings', () => {
  const sb = sandbox({ tiers: { large: ['*opus*', '*gpt-6.1-sol'], medium: ['*sonnet*', '*gpt-6-luna'], small: ['*haiku*', '*gpt-6-luna'] } });
  fs.mkdirSync(sb.file('.claude'), { recursive: true });
  sb.write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }, null, 2));
  const b = sb.board();
  b.cost = { ...b.cost, coordinator_context: 300000, worker_context: { small: 50000, medium: 250000 } };
  sb.setBoard(b);
  const setup = (args = []) => sb.run('scripts/kanban/mcp-setup.mjs', args);
  assert.equal(setup().status, 0);
  assert.equal(setup(['--check']).status, 0);
  const settings = JSON.parse(sb.read('.claude/settings.json'));
  assert.deepEqual(settings, { permissions: { allow: ['Bash(ls)'] }, autoCompactWindow: 300000 });
  assert.match(sb.read('.claude/agents/ticket-worker-small.md'), /^autoCompactWindow: 100000$/m, 'Claude Code compacts at 100K at the least');
  assert.match(sb.read('.claude/agents/ticket-worker-medium.md'), /^autoCompactWindow: 250000$/m);
  assert.match(sb.read('.claude/agents/ticket-worker-medium.md'), /kanban_checkpoint/);
  const validator = sb.read('.claude/agents/ticket-validator-large.md');
  assert.match(validator, /^model: opus$/m);
  assert.match(validator, /^disallowedTools: Edit, Write, MultiEdit, NotebookEdit, mcp__kanban__\*$/m);
  assert.match(validator, /"--role", "validator"\]\n\s+env:\n\s+KANBAN_TIER: "large"/);
  const scout = sb.read('.claude/agents/ticket-scout.md');
  assert.match(scout, /^model: sonnet$/m);
  assert.match(scout, /"--role", "scout"\]/);
  assert.ok(!fs.existsSync(sb.file('.claude/agents/ticket-validator-small.md')));
  // The window follows the board: a change shows in --check.
  b.cost.coordinator_context = 200000;
  sb.setBoard(b);
  assert.equal(setup(['--check']).status, 1);
  assert.equal(setup().status, 0);
  assert.equal(JSON.parse(sb.read('.claude/settings.json')).autoCompactWindow, 200000);

  assert.equal(setup(['--provider', 'codex', '--large', 'gpt-6.1-sol', '--medium', 'gpt-6-luna', '--small', 'gpt-6-luna']).status, 0);
  const toml = sb.read('.codex/config.toml');
  assert.match(toml, /\[mcp_servers\.kanban-validator-medium\]\ncommand = "node"\nargs = \["scripts\/kanban\/mcp-server\.mjs", "--role", "validator"\]/);
  assert.match(toml, /\[mcp_servers\.kanban-validator-large\]/);
  assert.match(toml, /\[mcp_servers\.kanban-scout\]\ncommand = "node"\nargs = \["scripts\/kanban\/mcp-server\.mjs", "--role", "scout"\]/);
});

test('installer: the compaction hooks, the new tool permissions, and the coordinator window', () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(sandbox().dir), 'kanban-install-'));
  spawnSync('git', ['init', '-q', dir]);
  const r = spawnSync(process.execPath, [path.resolve('bin/scrum-kanban.mjs'), 'init', '--no-git-hooks'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.equal(s.autoCompactWindow, 200000);
  for (const p of ['mcp__kanban-worker__kanban_checkpoint', 'mcp__kanban-validator__kanban_validation', 'mcp__kanban-scout__kanban_context']) assert.ok(s.permissions.allow.includes(p), p);
  const cmds = (event) => (s.hooks[event] ?? []).flatMap((g) => g.hooks.map((h) => h.command)).join('\n');
  assert.match(cmds('PreCompact'), /context-cap\.mjs/);
  assert.match(cmds('PostToolUse'), /context-cap\.mjs/);
  for (const f of ['ticket-validator-medium.md', 'ticket-validator-large.md', 'ticket-scout.md']) assert.ok(fs.existsSync(path.join(dir, '.claude/agents', f)), f);
  const board = JSON.parse(fs.readFileSync(path.join(dir, 'docs/kanban/board.json'), 'utf8'));
  assert.deepEqual(board.review, { validator: 'required', validator_min_points: 2 });
});
