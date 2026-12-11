#!/usr/bin/env node
// Claude Code hook (PreToolUse and UserPromptSubmit): the context cap (protocol 13.2).
//
// Every model call re-reads the whole conversation, so a call's cost is its context size times the price.
// This hook reads the size of the agent's last call from its transcript and:
//   - at warn_at of the cap (default 80%), says so once: finish the current step, then wrap up;
//   - at the cap, denies every tool that makes the context grow (reading, searching, editing, shell commands,
//     subagents, other MCP tools). What it still allows is the wrap-up: the board tools that record what is
//     done and open, git status/log/commit, and, for a worker, verify and the handover.
// The coordinator (main session) caps at board.json cost.coordinator_context (default 200K tokens) and starts
// a new session from kanban_brief; a worker caps at cost.worker_context (default 200K) and hands over PAUSED,
// so a fresh worker continues from its note.
// KANBAN_CONTEXT_CAP=off (set by the user, never by an agent) turns it off for that session.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { costConfig, kTok, lastUsage } from '../kanban/cost-lib.mjs';
import { agentTranscript, deny, readEvent } from './hook-lib.mjs';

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
const transcript = isSub ? agentTranscript(event) : event.transcript_path;
const usage = transcript ? lastUsage(transcript, { sidechain: isSub }) : null;
if (!usage) process.exit(0);
const cap = Number(isSub ? cfg.worker_context : cfg.coordinator_context);
if (!(cap > 0)) process.exit(0);
const warnAt = Math.round(cap * Number(cfg.warn_at || 0.8));
if (usage.context < warnAt) process.exit(0);

const size = `${kTok(usage.context)} tokens`;
const wrapUp = isSub
  ? 'Hand over now with kanban_handover: status PAUSED with what is done and what is left (or REVIEW, when every acceptance item is met and verify passed). A fresh worker continues from your note with a small context.'
  : 'Wrap up: record what is open in the STATE block (kanban_state) or a note, tell the user where things stand, and end this session. The next session starts from kanban_brief with a small context; nothing is lost.';
const capped = usage.context >= cap;
const message = capped
  ? `Context cap: the last model call read ${size}, over the ${isSub ? 'worker' : 'coordinator'} cap of ${kTok(cap)} (board.json cost). Every further call re-reads all of it, so tools that grow the context are stopped. ${wrapUp}${isSub ? '' : ' The user can lift the cap for one session with KANBAN_CONTEXT_CAP=off.'}`
  : `Context ${size} of the ${kTok(cap)} ${isSub ? 'worker' : 'coordinator'} cap. Finish the current step, then: ${wrapUp}`;

// A new request from the user in a session over the warning line: remind the model (and show the user).
if (event.hook_event_name === 'UserPromptSubmit') {
  if (isSub) process.exit(0);
  process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: message } }));
  process.exit(0);
}

// Below the cap: say it once per agent, not on every call.
if (!capped) {
  const marker = path.join(os.tmpdir(), 'kanban-context-cap', crypto.createHash('sha256').update(String(transcript)).digest('hex').slice(0, 24));
  if (fs.existsSync(marker)) process.exit(0);
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, String(usage.context));
  } catch {}
  process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: message } }));
  process.exit(0);
}

// At the cap: only the wrap-up.
const tool = String(event.tool_name ?? '');
const cmd = String(event.tool_input?.command ?? '');
const BOARD_WRAP_UP = isSub
  ? /__kanban_(handover|verify|flag|finding|renew|unlock|show|decision_status|ask)$/
  : /__kanban_(brief|show|state|note|team|stats|cost|decision_status|ask|flag|finding|unlock|renew)$/;
const SHELL_WRAP_UP = isSub
  ? /^\s*node\s+["']?(\.\/)?scripts[\\/]kanban[\\/]ticket\.mjs["']?\s+(handover|verify|renew|unlock|show|note\s+\S+\s+--type\s+FLAG)\b/i
  : /^\s*(node\s+["']?(\.\/)?scripts[\\/]kanban[\\/](ticket\.mjs["']?\s+(state|note|show|team|stats|cost|renew|unlock|decision\s+(new|DEC-\d+\s*$))|render-board\.mjs)\b|git\s+(status|log|add|commit|push|branch|stash\s+list)\b)/i;
const GROWS = /^(Read|Grep|Glob|Edit|Write|MultiEdit|NotebookEdit|Agent|Task|WebFetch|WebSearch|Bash|PowerShell)$|^mcp__/;
if (/^mcp__kanban/.test(tool) && BOARD_WRAP_UP.test(tool)) process.exit(0);
if ((tool === 'Bash' || tool === 'PowerShell') && cmd.split(/&&|;|\n/).every((seg) => !seg.trim() || SHELL_WRAP_UP.test(seg))) process.exit(0);
if (GROWS.test(tool)) deny(message);
process.exit(0);
