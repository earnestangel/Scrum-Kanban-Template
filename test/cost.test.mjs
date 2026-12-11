// 0.13: cost controls. The context cap hook, the cost report, and the previous session's cost (protocol 13).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { OPUS, SONNET, sandbox } from './helpers.mjs';

// One model call in a transcript, with the given context (cache read) and output.
const call = (id, model, context, { output = 1000, sidechain = false, write = 0 } = {}) =>
  JSON.stringify({ type: 'assistant', isSidechain: sidechain, timestamp: '2026-12-01T10:00:00Z', message: { id, model, usage: { input_tokens: 0, cache_creation_input_tokens: write, cache_read_input_tokens: context - write, output_tokens: output } } });
const userLine = (text, sidechain = false) => JSON.stringify({ type: 'user', isSidechain: sidechain, message: { role: 'user', content: text } });
const hookRun = (sb, event, env = {}) => {
  const r = sb.run('scripts/hooks/context-cap.mjs', [], { env: { CLAUDE_PROJECT_DIR: sb.dir, ...env }, input: JSON.stringify({ cwd: sb.dir, ...event }) });
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  return { decision: out.hookSpecificOutput?.permissionDecision ?? 'allow', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '', note: out.systemMessage ?? '', context: out.hookSpecificOutput?.additionalContext ?? '' };
};

test('context cap: silent below the warning line, a note once above it, and at the cap only the wrap-up', () => {
  const sb = sandbox();
  const main = (ctx) => {
    const f = sb.file(`main-${ctx}.jsonl`);
    fs.writeFileSync(f, [userLine('hi'), call('m1', OPUS, ctx)].join('\n') + '\n');
    return f;
  };
  const at = (ctx, tool, input = {}, env) => hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, transcript_path: main(ctx) }, env);

  assert.deepEqual(at(100000, 'Read'), { decision: 'allow', reason: '', note: '', context: '' });
  const warned = at(170000, 'Read');
  assert.equal(warned.decision, 'allow');
  assert.match(warned.note, /Context 170K tokens of the 200K coordinator cap\. Finish the current step/);
  assert.equal(at(170000, 'Read').note, '', 'the warning comes once');

  const capped = at(210000, 'Read', { file_path: 'src/a.js' });
  assert.equal(capped.decision, 'deny');
  assert.match(capped.reason, /Context cap: the last model call read 210K tokens, over the coordinator cap of 200K .*STATE block .*KANBAN_CONTEXT_CAP=off/);
  for (const [tool, input] of [['Edit', {}], ['Agent', {}], ['Bash', { command: 'npm test' }], ['mcp__codegraph__codegraph_explore', {}], ['mcp__kanban__kanban_review_pack', {}]]) {
    assert.equal(at(210000, tool, input).decision, 'deny', tool);
  }
  for (const [tool, input] of [
    ['mcp__kanban__kanban_state', {}],
    ['mcp__kanban__kanban_brief', {}],
    ['Bash', { command: 'node scripts/kanban/ticket.mjs state STORY-001 --agent c --model m --text x' }],
    ['Bash', { command: 'git status && git commit -m "wrap up"' }],
    ['TodoWrite', {}],
  ]) {
    assert.equal(at(210000, tool, input).decision, 'allow', `${tool} ${input.command ?? ''}`);
  }
  assert.equal(at(210000, 'Read', {}, { KANBAN_CONTEXT_CAP: 'off' }).decision, 'allow', 'the user can lift it');

  // A new request from the user in a capped session gets the reminder.
  const prompt = hookRun(sb, { hook_event_name: 'UserPromptSubmit', prompt: 'one more thing', transcript_path: main(210000) });
  assert.match(prompt.context, /Context cap:/);

  // The board sets the cap.
  const b = sb.board();
  b.cost = { coordinator_context: 50000, worker_context: 60000, warn_at: 0.8 };
  sb.setBoard(b);
  assert.equal(at(55000, 'Grep').decision, 'deny');
});

test('context cap: a worker at its cap may only verify and hand over', () => {
  const sb = sandbox();
  const t = sb.file('s.jsonl');
  fs.writeFileSync(t, userLine('main') + '\n');
  fs.mkdirSync(sb.file('s/subagents'), { recursive: true });
  fs.writeFileSync(sb.file('s/subagents/agent-a1.jsonl'), [userLine('Ticket: TASK-001.', true), call('w1', SONNET, 205000, { sidechain: true })].join('\n') + '\n');
  const w = (tool, input = {}) => hookRun(sb, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, transcript_path: t, session_id: 's', agent_id: 'a1', agent_type: 'ticket-worker-medium' });
  const denied = w('Edit', { file_path: 'src/a.js' });
  assert.equal(denied.decision, 'deny');
  assert.match(denied.reason, /over the worker cap of 200K.*Hand over now with kanban_handover: status PAUSED/);
  assert.equal(w('mcp__kanban-worker__kanban_handover').decision, 'allow');
  assert.equal(w('mcp__kanban-worker__kanban_verify').decision, 'allow');
  assert.equal(w('Bash', { command: 'node scripts/kanban/ticket.mjs handover TASK-001 --status PAUSED --text x' }).decision, 'allow');
  assert.equal(w('mcp__kanban-worker__kanban_context').decision, 'deny');
});

test('cost report: per session and worker, context per call, the calls above the cap, per ticket, and unpriced models', () => {
  const sb = sandbox();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-transcripts-'));
  // A coordinator session: one call at 250K (above the cap), one at 50K, and the first call repeated (streamed twice).
  fs.writeFileSync(path.join(dir, 'sess.jsonl'), [userLine('groom STORY-001'), call('a', OPUS, 50000, { write: 40000 }), call('a', OPUS, 50000, { write: 40000 }), call('b', OPUS, 250000), call('c', 'gpt-6-luna', 10000)].join('\n') + '\n');
  fs.mkdirSync(path.join(dir, 'sess', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sess', 'subagents', 'agent-x.jsonl'), [userLine('Ticket: TASK-001.', true), call('w', SONNET, 100000, { sidechain: true })].join('\n') + '\n');
  const r = sb.ticket(['cost', '--transcripts', dir, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  // Opus: a = 10K read x $0.2 + 40K write x $4 x 1.25 + 1K out x $20; b = 250K read x $0.2 + 1K out x $20. Sonnet: 100K x $0.1 + 1K x $10.
  const a = (10000 * 0.2 + 40000 * 4 * 1.25 + 1000 * 20) / 1e6;
  const b = (250000 * 0.2 + 1000 * 20) / 1e6;
  const w = (100000 * 0.1 + 1000 * 10) / 1e6;
  assert.equal(rep.coordinator.calls, 3, 'a streamed call counts once');
  assert.ok(Math.abs(rep.coordinator.cost - (a + b)) < 1e-9);
  assert.ok(Math.abs(rep.workers.cost - w) < 1e-9);
  assert.deepEqual([rep.coordinator.over_cap_calls, rep.coordinator.context_max, rep.coordinator.start_median], [1, 250000, 50000]);
  assert.ok(Math.abs(rep.coordinator.over_cap_cost - b) < 1e-9);
  assert.deepEqual(rep.tickets.map((x) => x.id), ['TASK-001']);
  assert.deepEqual(rep.unpriced, { 'gpt-6-luna': 1 });
  const text = sb.ticket(['cost', '--transcripts', dir]).stdout;
  assert.match(text, /Coordinator sessions: 1 sessions, .* Above the 200K cap: 1 calls/);
  assert.match(text, /No price for: gpt-6-luna \(1 calls\)\. Add them to board\.json cost\.prices/);
  // A price in board.json counts the gateway model.
  const bb = sb.board();
  bb.cost = { prices: [{ match: 'gpt-6-luna', input: 1, output: 8, cache_read: 0.1 }] };
  sb.setBoard(bb);
  assert.deepEqual(JSON.parse(sb.ticket(['cost', '--transcripts', dir, '--json']).stdout).unpriced, {});
});

test("session start shows the previous session's cost", () => {
  const sb = sandbox();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-claude-'));
  const dir = path.join(home, 'projects', path.resolve(sb.dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'old.jsonl'), [userLine('x'), call('a', OPUS, 250000), call('b', OPUS, 60000)].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'current.jsonl'), userLine('now') + '\n');
  const r = sb.run('scripts/hooks/session-sync.mjs', [], { env: { CLAUDE_PROJECT_DIR: sb.dir, CLAUDE_CONFIG_DIR: home }, input: JSON.stringify({ session_id: 'current' }) });
  assert.match(r.stdout, /Last session \(2026-12-01\): \$0\.10 in 2 calls, context per call 155K on average \(cap 200K; 1 calls above it cost \$0\.07\)/);
});
