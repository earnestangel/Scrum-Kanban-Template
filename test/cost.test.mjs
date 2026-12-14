// 0.13 and 0.14: cost controls. The context budget hook, compaction, the coordinator's reading limit, the cost
// report, and the previous session's cost (protocol 13).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { OPUS, SONNET, sandbox } from './helpers.mjs';

const HAIKU = 'claude-haiku-5-5';
// One model call in a transcript, with the given context (cache read) and output.
const call = (id, model, context, { output = 1000, sidechain = false, write = 0, write1h = 0, tools = [] } = {}) =>
  JSON.stringify({
    type: 'assistant',
    isSidechain: sidechain,
    timestamp: '2026-12-01T10:00:00Z',
    message: {
      id,
      model,
      content: tools.map(([tid, name, input = {}]) => ({ type: 'tool_use', id: tid, name, input })),
      usage: { input_tokens: 0, cache_creation_input_tokens: write, cache_read_input_tokens: context - write, output_tokens: output, ...(write1h ? { cache_creation: { ephemeral_1h_input_tokens: write1h } } : {}) },
    },
  });
const userLine = (text, sidechain = false) => JSON.stringify({ type: 'user', isSidechain: sidechain, message: { role: 'user', content: text } });
const resultLine = (tid, chars) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: 'x'.repeat(chars) }] } });
const hookRun = (sb, event, env = {}) => {
  const r = sb.run('scripts/hooks/context-cap.mjs', [], { env: { CLAUDE_PROJECT_DIR: sb.dir, ...env }, input: JSON.stringify({ cwd: sb.dir, ...event }) });
  const out = r.stdout.trim() && r.stdout.trim().startsWith('{') ? JSON.parse(r.stdout) : {};
  return {
    decision: out.hookSpecificOutput?.permissionDecision ?? 'allow',
    reason: out.hookSpecificOutput?.permissionDecisionReason ?? '',
    note: out.systemMessage ?? '',
    context: out.hookSpecificOutput?.additionalContext ?? '',
    stdout: r.stdout,
  };
};
// A main-session transcript whose last call read `ctx` tokens; the same file each time, as in a real session.
const session = (sb, name = 'main') => {
  const f = sb.file(`${name}.jsonl`);
  return (ctx) => {
    fs.writeFileSync(f, [userLine('hi'), call(`m${ctx}`, OPUS, ctx)].join('\n') + '\n');
    return f;
  };
};

test('context budget: a note once at the warning line, compaction instead of wrap-up, and a hard stop when it did not run', () => {
  const sb = sandbox();
  const main = session(sb);
  const at = (ctx, tool, input = {}, env) => hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, transcript_path: main(ctx) }, env);

  const quiet = at(100000, 'Read', { file_path: 'docs/a.md' });
  assert.deepEqual([quiet.decision, quiet.note, quiet.context], ['allow', '', '']);
  const warned = at(170000, 'Read', { file_path: 'docs/a.md' });
  assert.equal(warned.decision, 'allow');
  assert.match(warned.note, /Context 170K tokens of the 200K coordinator budget; Claude Code compacts the conversation there\. .*STATE block .*Do not wrap up or start a new session/);
  assert.equal(at(180000, 'Read', { file_path: 'docs/a.md' }).note, '', 'the note comes once per compaction');
  // Between the budget and the hard line the session works on: Claude Code compacts it.
  for (const [tool, input] of [['Edit', {}], ['Agent', {}], ['Bash', { command: 'npm test' }], ['mcp__kanban__kanban_review_pack', {}]]) {
    assert.equal(at(250000, tool, input).decision, 'allow', tool);
  }
  // A compaction brings the context down; the next warning may come.
  assert.equal(at(60000, 'Read', { file_path: 'docs/a.md' }).note, '');
  assert.match(at(170000, 'Read', { file_path: 'docs/a.md' }).note, /Context 170K/);

  // Past hard_at x the budget (300K) compaction did not run: only the wrap-up.
  const stopped = at(310000, 'Edit', { file_path: 'src/a.js' });
  assert.equal(stopped.decision, 'deny');
  assert.match(stopped.reason, /past 300K \(1\.5 times the coordinator budget of 200K.*was not compacted: auto-compact is off.*\/compact.*KANBAN_CONTEXT_CAP=off/);
  for (const [tool, input] of [['Agent', {}], ['Bash', { command: 'npm test' }], ['mcp__codegraph__codegraph_explore', {}], ['mcp__kanban__kanban_review_pack', {}]]) {
    assert.equal(at(310000, tool, input).decision, 'deny', tool);
  }
  for (const [tool, input] of [
    ['mcp__kanban__kanban_state', {}],
    ['mcp__kanban__kanban_brief', {}],
    ['Bash', { command: 'node scripts/kanban/ticket.mjs state STORY-001 --agent c --model m --text x' }],
    ['Bash', { command: 'git status && git commit -m "wrap up"' }],
    ['TodoWrite', {}],
  ]) {
    assert.equal(at(310000, tool, input).decision, 'allow', `${tool} ${input.command ?? ''}`);
  }
  assert.equal(at(310000, 'Edit', {}, { KANBAN_CONTEXT_CAP: 'off' }).decision, 'allow', 'the user can lift it');
  const prompt = hookRun(sb, { hook_event_name: 'UserPromptSubmit', prompt: 'one more thing', transcript_path: main(310000) });
  assert.match(prompt.context, /was not compacted/);

  // The board sets the budgets.
  const b = sb.board();
  b.cost = { coordinator_context: 50000, worker_context: 60000, warn_at: 0.8, coordinator_reads: 0 };
  sb.setBoard(b);
  assert.equal(at(80000, 'Grep').decision, 'deny');
  assert.equal(at(70000, 'Grep').decision, 'allow');
});

test('context budget: a worker writes a checkpoint and goes on; the small tier compacts at 100K', () => {
  const sb = sandbox();
  const t = sb.file('s.jsonl');
  fs.writeFileSync(t, userLine('main') + '\n');
  fs.mkdirSync(sb.file('s/subagents'), { recursive: true });
  const worker = (agent, model, ctx) => fs.writeFileSync(sb.file(`s/subagents/agent-${agent}.jsonl`), [userLine('Ticket: TASK-001.', true), call(`w${ctx}`, model, ctx, { sidechain: true })].join('\n') + '\n');
  const w = (agent, type, tool, input = {}) => hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, transcript_path: t, session_id: 's', agent_id: agent, agent_type: type });

  worker('a1', SONNET, 165000);
  const warned = w('a1', 'ticket-worker-medium', 'Edit', { file_path: 'src/a.js' });
  assert.equal(warned.decision, 'allow');
  assert.match(warned.note, /Context 165K tokens of the 200K medium worker budget.*kanban_checkpoint.*Do not hand over PAUSED for the budget/);
  worker('a1', SONNET, 250000);
  assert.equal(w('a1', 'ticket-worker-medium', 'Edit', { file_path: 'src/a.js' }).decision, 'allow', 'between the budget and the hard line the worker goes on');

  worker('a2', HAIKU, 85000);
  assert.match(w('a2', 'ticket-worker-small', 'Read', { file_path: 'src/a.js' }).note, /of the 100K small worker budget/);

  worker('a1', SONNET, 305000);
  const denied = w('a1', 'ticket-worker-medium', 'Edit', { file_path: 'src/a.js' });
  assert.equal(denied.decision, 'deny');
  assert.match(denied.reason, /was not compacted.*Hand over now with kanban_handover: status PAUSED/);
  for (const tool of ['mcp__kanban-worker__kanban_handover', 'mcp__kanban-worker__kanban_checkpoint', 'mcp__kanban-worker__kanban_verify']) assert.equal(w('a1', 'ticket-worker-medium', tool).decision, 'allow', tool);
  assert.equal(w('a1', 'ticket-worker-medium', 'Bash', { command: 'node scripts/kanban/ticket.mjs handover TASK-001 --status PAUSED --text x' }).decision, 'allow');
  assert.equal(w('a1', 'ticket-worker-medium', 'mcp__kanban-worker__kanban_context').decision, 'deny');
});

test('compaction: PreCompact tells the summary what to keep; the session start after it lists the open tickets', () => {
  const sb = sandbox();
  const main = session(sb);
  const f = main(170000);
  assert.match(hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'docs/a.md' }, transcript_path: f }).note, /Context 170K/);
  const pre = hookRun(sb, { hook_event_name: 'PreCompact', trigger: 'auto', transcript_path: f });
  assert.match(pre.stdout, /Keep: every ticket, story and decision ID.*\nDrop: file contents, diffs, logs/);
  assert.match(pre.stdout, /You are the coordinator/);
  // PreCompact cleared the note's marker: the next warning comes even before the context falls.
  assert.match(hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'docs/a.md' }, transcript_path: f }).note, /Context 170K/);
  const sub = hookRun(sb, { hook_event_name: 'PreCompact', trigger: 'auto', transcript_path: sb.file('s.jsonl'), session_id: 's', agent_id: 'a1', agent_type: 'ticket-worker-medium' });
  assert.match(sub.stdout, /worker of one ticket.*call kanban_context with the ticket ID and go on from the checkpoint/);

  assert.equal(sb.ticket(['claim', 'TASK-001', '--worker', 'w', '--model', SONNET]).status, 0);
  const r = sb.run('scripts/hooks/session-sync.mjs', [], { env: { CLAUDE_PROJECT_DIR: sb.dir }, input: JSON.stringify({ source: 'compact', transcript_path: f }) });
  assert.match(r.stdout, /The conversation was compacted/);
  assert.match(r.stdout, /IN_PROGRESS: TASK-001 Medium task \(w\)/);
  assert.match(r.stdout, /STATE of STORY-001:\n\*\*Scope\*\*/);
});

test("reading limit: the coordinator's code, logs and command output count; past the limit a scout or validator reads", () => {
  const sb = sandbox();
  const f = session(sb)(90000);
  const post = (tool, input, response) => hookRun(sb, { hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input, tool_response: response, transcript_path: f });
  const pre = (tool, input = {}, env) => hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, transcript_path: f }, env);

  // Docs and the board tools do not count.
  post('Read', { file_path: 'docs/kanban/protocol.md' }, { file: { content: 'x'.repeat(400000) } });
  post('Bash', { command: 'node scripts/kanban/ticket.mjs show TASK-001' }, { stdout: 'x'.repeat(400000), stderr: '' });
  assert.equal(pre('Read', { file_path: 'src/a.js' }).decision, 'allow');
  // 140K characters of code: 35K tokens, past the warning line (32K of 40K).
  const noted = post('Read', { file_path: 'src/a.js' }, { file: { content: 'x'.repeat(140000) } });
  assert.match(noted.context, /Reading: 35K tokens of code, logs and command output .*ticket-scout/);
  assert.equal(pre('Read', { file_path: 'src/b.js' }).decision, 'allow');
  post('Bash', { command: 'npm test' }, { stdout: 'y'.repeat(30000), stderr: '' });
  const denied = pre('Grep', { pattern: 'x' });
  assert.equal(denied.decision, 'deny');
  assert.match(denied.reason, /Reading limit: the coordinator has read 43K tokens.*"Scout <ID>: <question>".*"Validate <ID>\."/);
  for (const [tool, input] of [['Read', { file_path: 'docs/x.md' }], ['Agent', {}], ['Bash', { command: 'node scripts/kanban/ticket.mjs show TASK-001' }], ['mcp__kanban__kanban_review_pack', {}]]) {
    assert.equal(pre(tool, input).decision, 'allow', tool);
  }
  assert.equal(pre('Read', { file_path: 'src/a.js' }, { KANBAN_INLINE: 'TASK-001' }).decision, 'allow', 'a ticket the user lets this session run');
  // A worker's reading is its own.
  const w = hookRun(sb, { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'src/a.js' }, tool_response: 'x'.repeat(400000), transcript_path: f, agent_id: 'a1', agent_type: 'ticket-worker-medium' });
  assert.equal(w.context, '');
  // A compaction starts the count again.
  hookRun(sb, { hook_event_name: 'PreCompact', trigger: 'auto', transcript_path: f });
  assert.equal(pre('Grep', { pattern: 'x' }).decision, 'allow');
});

test('cost report: coordinator, workers, validators and scouts; compactions; budgets per tier; what filled the context', () => {
  const sb = sandbox();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-transcripts-'));
  // A coordinator session: one call at 250K (above the budget), one at 50K with 1-hour cache writes, the first call
  // repeated (streamed twice), a compaction, an unpriced model, and a Read whose 40,000 characters filled the context.
  fs.writeFileSync(
    path.join(dir, 'sess.jsonl'),
    [
      userLine('groom STORY-001'),
      call('a', OPUS, 50000, { write: 40000, write1h: 40000, tools: [['t1', 'Read', { file_path: 'src/a.js' }]] }),
      call('a', OPUS, 50000, { write: 40000, write1h: 40000, tools: [['t1', 'Read', { file_path: 'src/a.js' }]] }),
      resultLine('t1', 40000),
      call('b', OPUS, 250000),
      JSON.stringify({ type: 'system', subtype: 'compact_boundary' }),
      call('c', 'gpt-6-luna', 10000),
    ].join('\n') + '\n',
  );
  const sub = path.join(dir, 'sess', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-x.jsonl'), [userLine('Ticket: TASK-001.', true), call('w', SONNET, 100000, { sidechain: true })].join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'agent-y.jsonl'), [userLine('Ticket: TASK-001, again.', true), call('w2', HAIKU, 150000, { sidechain: true })].join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'agent-v.jsonl'), [userLine('Validate TASK-001.', true), call('v', SONNET, 60000, { sidechain: true })].join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'agent-s.jsonl'), [userLine('Scout TASK-002: where is the parser?', true), call('s', SONNET, 40000, { sidechain: true })].join('\n') + '\n');
  const r = sb.ticket(['cost', '--transcripts', dir, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  // Opus: a = 10K read x $0.2 + 40K 1-hour write x $4 x 2 + 1K out x $20; b = 250K read x $0.2 + 1K out x $20.
  const a = (10000 * 0.2 + 40000 * 4 * 2 + 1000 * 20) / 1e6;
  const b = (250000 * 0.2 + 1000 * 20) / 1e6;
  // Sonnet: 100K x $0.1 + 1K x $10. Haiku above 100K: the long price, 150K x $0.05 + 1K x $2.5.
  const w = (100000 * 0.1 + 1000 * 10) / 1e6 + (150000 * 0.05 + 1000 * 2.5) / 1e6;
  assert.equal(rep.coordinator.calls, 3, 'a streamed call counts once');
  assert.ok(Math.abs(rep.coordinator.cost - (a + b)) < 1e-9);
  assert.ok(Math.abs(rep.workers.cost - w) < 1e-9);
  assert.deepEqual([rep.workers.runs, rep.validators.runs, rep.scouts.runs, rep.other_subagents.runs], [2, 1, 1, 0]);
  assert.deepEqual([rep.coordinator.over_budget_calls, rep.coordinator.context_max, rep.coordinator.start_median, rep.coordinator.compactions], [1, 250000, 50000, 1]);
  assert.ok(Math.abs(rep.coordinator.over_budget_cost - b) < 1e-9);
  // The Haiku run is measured against the small tier's 100K budget.
  assert.deepEqual([rep.workers.budgets, rep.workers.over_budget_calls], [[100000, 200000], 1]);
  assert.deepEqual(rep.coordinator_tool_output, { Read: 10000 });
  assert.deepEqual(rep.tickets.map((x) => x.id), ['TASK-001', 'TASK-002']);
  assert.equal(rep.restarted_tickets, 1);
  assert.deepEqual(rep.unpriced, { 'gpt-6-luna': 1 });
  const text = sb.ticket(['cost', '--transcripts', dir]).stdout;
  assert.match(text, /Coordinator sessions: 1 sessions, .* 1 compaction\. Above the 200K budget: 1 calls/);
  assert.match(text, /Validators: 1 runs/);
  assert.match(text, /Scouts: 1 runs/);
  assert.match(text, /What tools put into the coordinator's context: 10K tokens; Read 100%/);
  assert.match(text, /1 ticket took more than one worker run/);
  assert.match(text, /No price for: gpt-6-luna \(1 calls\)\. Add them to board\.json cost\.prices/);
  // 17% of the cost above the budget: under the 25% that asks whether auto-compact is on.
  assert.doesNotMatch(text, /Is auto-compact on/);
  // A price in board.json counts the gateway model.
  const bb = sb.board();
  bb.cost = { prices: [{ match: 'gpt-6-luna', input: 1, output: 8, cache_read: 0.1 }] };
  sb.setBoard(bb);
  assert.deepEqual(JSON.parse(sb.ticket(['cost', '--transcripts', dir, '--json']).stdout).unpriced, {});
});

test("session start shows the previous session's cost and compactions", () => {
  const sb = sandbox();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-claude-'));
  const dir = path.join(home, 'projects', path.resolve(sb.dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'old.jsonl'), [userLine('x'), call('a', OPUS, 250000), JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), call('b', OPUS, 60000)].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'current.jsonl'), userLine('now') + '\n');
  const r = sb.run('scripts/hooks/session-sync.mjs', [], { env: { CLAUDE_PROJECT_DIR: sb.dir, CLAUDE_CONFIG_DIR: home }, input: JSON.stringify({ session_id: 'current' }) });
  assert.match(r.stdout, /Last session \(2026-12-01\): \$0\.10 in 2 calls, context per call 155K on average \(budget 200K, 1 compaction; 1 calls above it cost \$0\.07\)/);
});

test('migrate: the 0.13 cost block gets per-tier worker budgets, hard_at, the reading limit, and the review gate', () => {
  const sb = sandbox();
  const b = sb.board();
  delete b.review;
  b.cost = { coordinator_context: 150000, worker_context: 200000, warn_at: 0.8 };
  sb.setBoard(b);
  const r = sb.run('scripts/kanban/migrate.mjs');
  assert.equal(r.status, 0, r.stderr);
  const after = sb.board();
  assert.deepEqual(after.cost, { coordinator_context: 150000, worker_context: { small: 100000, medium: 200000, large: 200000 }, warn_at: 0.8, hard_at: 1.5, coordinator_reads: 40000 });
  assert.deepEqual(after.review, { validator: 'required', validator_min_points: 2 });
  // A worker budget the user chose stays.
  after.cost.worker_context = 300000;
  sb.setBoard(after);
  sb.run('scripts/kanban/migrate.mjs');
  assert.equal(sb.board().cost.worker_context, 300000);
});
