#!/usr/bin/env node
// Claude Code hook: the context budget (protocol 13.2) and the coordinator's reading limit (protocol 13.1).
// Events: PreToolUse, PostToolUse, UserPromptSubmit, PreCompact.
//
// Every model call re-reads the whole conversation, so a call's cost is its context size times the price.
// Claude Code compacts the conversation at the budget (autoCompactWindow, written by mcp-setup.mjs from
// board.json "cost"), so an agent keeps working with a small context instead of starting again. This hook:
//   - at warn_at of the budget (default 80%), says once per compaction: put what must survive on the board now
//     (the coordinator: the STATE block; a worker: a CHECKPOINT entry). After the compaction the agent goes on.
//   - at hard_at times the budget (default 1.5): compaction did not run (auto-compact off, or an older Claude
//     Code), so it denies every tool that makes the context grow, except the wrap-up, as 0.13 did at the cap.
//   - before a compaction (PreCompact), tells the summary what to keep: IDs, states, decisions, open items,
//     files, the next step; and what to drop: file contents, diffs and logs, which the board and git hold.
//   - counts the code, logs and command output the coordinator reads (PostToolUse) and, past
//     cost.coordinator_reads (default 40K tokens) since the last compaction, denies more reading: that work
//     goes to a ticket-scout (questions, grooming) or a ticket-validator (review), whose answer is short.
// Budgets: the coordinator cost.coordinator_context (default 200K tokens); a worker, validator or scout
// cost.worker_context of its tier (default small 100K, medium and large 200K).
// KANBAN_CONTEXT_CAP=off (set by the user, never by an agent) turns it off for that session.

import fs from 'node:fs';
import path from 'node:path';
import { budgetOf, costConfig, kTok, lastUsage } from '../kanban/cost-lib.mjs';
import { agentRole, agentTranscript, clearMarkers, deny, readEvent, readMarker, writeMarker } from './hook-lib.mjs';

if (process.env.KANBAN_CONTEXT_CAP === 'off') process.exit(0);
const event = await readEvent();
if (!event) process.exit(0);
const root = path.resolve(process.env.CLAUDE_PROJECT_DIR ?? event.cwd ?? process.cwd());
let board;
try {
  board = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'kanban', 'board.json'), 'utf8'));
} catch {
  process.exit(0); // Not a board project.
}
const cfg = costConfig(board);
const isSub = !!event.agent_id;
const { role, tier } = agentRole(event);
const transcript = isSub ? agentTranscript(event) : event.transcript_path;
if (!transcript) process.exit(0);
const hookEvent = String(event.hook_event_name ?? 'PreToolUse');
const tool = String(event.tool_name ?? '');
const cmd = String(event.tool_input?.command ?? '');
const budget = budgetOf(cfg, role === 'coordinator' ? 'coordinator' : 'worker', tier);
const who = role === 'coordinator' ? 'coordinator' : role === 'other' ? 'subagent' : `${tier} ${role}`;

// ---------- Before a compaction: what the summary keeps ----------
if (hookEvent === 'PreCompact') {
  clearMarkers(transcript);
  const common = [
    'Scrum Kanban: board.json, the ticket notes and git hold the record, so the summary is a working memory, not a copy.',
    'Keep: every ticket, story and decision ID in play with its status; decisions taken and why; what is done, what is open, and the next step; files changed; acceptance items met and not met; commands that failed and why; questions waiting on the user.',
    'Drop: file contents, diffs, logs, command output, and search results (read them again when needed).',
  ];
  const own =
    role === 'coordinator'
      ? 'You are the coordinator: keep which tickets are dispatched to which worker, which wait for review or validation, and what the user asked for in this session, in their words.'
      : role === 'worker'
        ? 'You are the worker of one ticket: keep its ID, the claim, the last verify result, and your CHECKPOINT. After the summary, call kanban_context with the ticket ID and go on from the checkpoint.'
        : role === 'validator'
          ? 'You are the validator of one ticket: keep its ID, the verify result, and each acceptance item with its verdict and file:line evidence so far.'
          : 'Keep the question you were asked and the answer found so far, with file:line references.';
  process.stdout.write([...common, own].join('\n'));
  process.exit(0);
}

const usage = lastUsage(transcript, { sidechain: isSub });

// ---------- The coordinator's reading (PostToolUse: count; PreToolUse: limit) ----------
// Code, logs and command output count; docs, images, the board tools and subagent reports do not.
const READING = /^(Read|Grep|Glob|Bash|PowerShell|WebFetch|WebSearch)$|^mcp__codegraph__/;
const BOARD_SHELL = /^\s*(node\s+["']?(\.\/)?scripts[\\/]kanban[\\/]\S+|git\s+(status|add|commit|push|branch|stash\s+list|switch|checkout|fetch|pull)\b)/i;
function counted() {
  if (!READING.test(tool)) return false;
  if (tool === 'Read') {
    const f = String(event.tool_input?.file_path ?? '').replace(/\\/g, '/');
    const rel = path.isAbsolute(f) ? path.relative(root, f).replace(/\\/g, '/') : f;
    return !/^docs\//.test(rel) && !/\.(md|mdx|markdown|txt|png|jpe?g|gif|webp|pdf)$/i.test(rel);
  }
  if (tool === 'Bash' || tool === 'PowerShell') return !cmd.split(/&&|;|\n|\|\|/).every((seg) => !seg.trim() || BOARD_SHELL.test(seg));
  return true;
}
function responseChars(r) {
  if (r == null) return 0;
  if (typeof r === 'string') return r.length;
  if (Array.isArray(r)) return r.reduce((n, b) => n + responseChars(b), 0);
  if (typeof r === 'object') {
    if (typeof r.stdout === 'string' || typeof r.stderr === 'string') return (r.stdout ?? '').length + (r.stderr ?? '').length;
    if (typeof r.file?.content === 'string') return r.file.content.length;
    if (r.type === 'image') return 6400;
    if (typeof r.text === 'string') return r.text.length;
    if (r.content !== undefined) return responseChars(r.content);
  }
  return JSON.stringify(r).length;
}
const readLimit = Number(cfg.coordinator_reads) || 0;
// The coordinator runs a 1 point chore itself (protocol 6.3.1), or the user lets it run tickets (KANBAN_INLINE).
const coordinatorExecutes = () =>
  !!process.env.KANBAN_INLINE || ['epics', 'stories', 'tasks', 'chores', 'bugs'].some((g) => (board[g] ?? []).some((t) => t.status === 'IN_PROGRESS' && t.last_actor?.role === 'coordinator'));
// The count starts again after a compaction (session-sync.mjs clears it) or when the context shrank.
function readsSoFar() {
  const m = readMarker(transcript, 'reads');
  if (!m) return 0;
  if (usage && m.context && usage.context < m.context / 2) return 0;
  return Number(m.tokens) || 0;
}

if (hookEvent === 'PostToolUse') {
  if (role !== 'coordinator' || !readLimit || !counted()) process.exit(0);
  const tokens = readsSoFar() + Math.round(responseChars(event.tool_response) / 4);
  writeMarker(transcript, 'reads', { tokens, context: usage?.context ?? 0 });
  if (tokens >= readLimit * Number(cfg.warn_at || 0.8) && !readMarker(transcript, 'readwarn') && !coordinatorExecutes()) {
    writeMarker(transcript, 'readwarn', { tokens });
    const note = `Reading: ${kTok(tokens)} tokens of code, logs and command output since the last compaction, of ${kTok(readLimit)} (board.json cost.coordinator_reads). The coordinator coordinates (protocol 13.1): send the next question about the code to a ticket-scout, and a review to a ticket-validator, and read their short answers.`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } }));
  }
  process.exit(0);
}

if (hookEvent === 'PreToolUse' && role === 'coordinator' && readLimit && counted() && !coordinatorExecutes()) {
  const tokens = readsSoFar();
  if (tokens >= readLimit) {
    deny(
      `Reading limit: the coordinator has read ${kTok(tokens)} tokens of code, logs and command output since the last compaction (board.json cost.coordinator_reads ${kTok(readLimit)}). Every token read stays in the coordinator's context and is paid again on every later call. ` +
        'Dispatch the work instead: ticket-scout for a question about the code or for grooming ("Scout <ID>: <question>"), ticket-validator-<tier> to review a REVIEW ticket ("Validate <ID>."), a ticket-worker for a change. Docs, the board tools and subagents stay open. ' +
        'The count starts again after the next compaction; the user can lift it for one session with KANBAN_CONTEXT_CAP=off.',
    );
  }
}

// ---------- The context budget ----------
if (!usage || !(budget > 0)) process.exit(0);
const warnAt = Math.round(budget * Number(cfg.warn_at || 0.8));
const hardAt = Math.round(budget * Math.max(1, Number(cfg.hard_at || 1.5)));
if (usage.context < warnAt) {
  // Below the warning line again: the conversation was compacted, so the next warning may come.
  if (readMarker(transcript, 'warn')) clearMarkers(transcript);
  process.exit(0);
}

const size = `${kTok(usage.context)} tokens`;
const hard = usage.context >= hardAt;
const checkpoint = {
  coordinator:
    'Before the compaction, put on the board what must survive it: bring the STATE block of each open story up to date (kanban_state) and record decisions in their notes. Finish the current step. Do not wrap up or start a new session: after the compaction the session goes on.',
  worker:
    'Write a checkpoint now (kanban_checkpoint: done, left, next, files). Then go on: after the compaction, call kanban_context with the ticket ID and continue from your checkpoint. Do not hand over PAUSED for the budget.',
  validator: 'Record your validation soon (kanban_validation), with the items checked so far.',
  scout: 'Return your answer soon: what you found, with file:line references.',
  other: 'Return your answer soon.',
}[role];
const stop = {
  coordinator:
    'Record what is open in the STATE block (kanban_state), then ask the user to run /compact (or to start a new session from kanban_brief). The user can lift this for one session with KANBAN_CONTEXT_CAP=off.',
  worker:
    'Hand over now with kanban_handover: status PAUSED with what is done and what is left (or REVIEW, when every acceptance item is met and verify passed). A fresh worker continues from your note and checkpoint.',
  validator: 'Record your validation now with kanban_validation: FAIL, with the items you could not check yet.',
  scout: 'Return your answer now with what you have, with file:line references.',
  other: 'Return your answer now with what you have.',
}[role];
const message = hard
  ? `Context budget: the last model call read ${size}, past ${kTok(hardAt)} (${cfg.hard_at ?? 1.5} times the ${who} budget of ${kTok(budget)}, board.json cost), so the conversation was not compacted: auto-compact is off, or Claude Code is older than 2.1.296 and ignores autoCompactWindow. Every call re-reads all of it, so tools that grow the context are stopped. ${stop}`
  : `Context ${size} of the ${kTok(budget)} ${who} budget; Claude Code compacts the conversation there. ${checkpoint}`;

// A new request from the user: remind the model (and show the user), once per compaction below the hard line.
if (hookEvent === 'UserPromptSubmit') {
  if (isSub) process.exit(0);
  if (!hard && readMarker(transcript, 'warn')) process.exit(0);
  if (!hard) writeMarker(transcript, 'warn', { context: usage.context });
  process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: message } }));
  process.exit(0);
}
if (hookEvent !== 'PreToolUse') process.exit(0);

// Below the hard line: say it once per compaction, not on every call.
if (!hard) {
  if (readMarker(transcript, 'warn')) process.exit(0);
  writeMarker(transcript, 'warn', { context: usage.context });
  process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: message } }));
  process.exit(0);
}

// Past the hard line: only the wrap-up.
const BOARD_WRAP_UP = {
  coordinator: /__kanban_(brief|show|state|note|team|stats|cost|decision_status|ask|flag|finding|unlock|renew)$/,
  worker: /__kanban_(handover|checkpoint|verify|flag|finding|renew|unlock|show|decision_status|ask)$/,
  validator: /__kanban_(validation|show)$/,
}[role];
const SHELL_WRAP_UP = {
  coordinator: /^\s*(node\s+["']?(\.\/)?scripts[\\/]kanban[\\/](ticket\.mjs["']?\s+(state|note|show|team|stats|cost|renew|unlock|decision\s+(new|DEC-\d+\s*$))|render-board\.mjs)\b|git\s+(status|log|add|commit|push|branch|stash\s+list)\b)/i,
  worker: /^\s*node\s+["']?(\.\/)?scripts[\\/]kanban[\\/]ticket\.mjs["']?\s+(handover|checkpoint|verify|renew|unlock|show|note\s+\S+\s+--type\s+FLAG)\b/i,
  validator: /^\s*node\s+["']?(\.\/)?scripts[\\/]kanban[\\/]ticket\.mjs["']?\s+(validation|show)\b/i,
}[role];
const GROWS = /^(Read|Grep|Glob|Edit|Write|MultiEdit|NotebookEdit|Agent|Task|WebFetch|WebSearch|Bash|PowerShell)$|^mcp__/;
if (BOARD_WRAP_UP && /^mcp__kanban/.test(tool) && BOARD_WRAP_UP.test(tool)) process.exit(0);
if (SHELL_WRAP_UP && (tool === 'Bash' || tool === 'PowerShell') && cmd.split(/&&|;|\n/).every((seg) => !seg.trim() || SHELL_WRAP_UP.test(seg))) process.exit(0);
if (GROWS.test(tool)) deny(message);
process.exit(0);
