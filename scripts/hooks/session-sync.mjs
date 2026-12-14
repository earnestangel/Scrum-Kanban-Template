#!/usr/bin/env node
// Claude Code SessionStart hook.
// - Starts a CodeGraph sync in the background, because the index only updates live while a CodeGraph daemon
//   is running. Edits made while no session was open (git pull, branch switch, editor changes) would
//   otherwise stay unindexed. It does not wait for the sync: a large repository must not delay the session.
// - Prints the session brief: the result of render-board.mjs --check (active ticket, blocked count, what
//   waits on the user, ADRs that are not accepted, containers ready to close, changed design files), the
//   blocked tickets, the tier map, and one line per open handover flag (protocol 5.3).
// - After a compaction (source "compact"), the brief is short: the active tickets and the STATE block of the
//   stories they belong to, so the agent goes on where the summary left off (protocol 13.2). The context
//   hook's warning and reading count start again.
// Other providers get the same brief by running "node scripts/kanban/render-board.mjs --check" themselves.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isContainer, parseNote, readNote, tickets as flatten } from '../kanban/board-lib.mjs';
import { TIERS, loadTierModels } from '../kanban/tier-policy.mjs';
import { costConfig, kTok, money, scanTranscript, transcriptsDir } from '../kanban/cost-lib.mjs';
import { clearMarkers } from './hook-lib.mjs';

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const out = [];
let event = null;
try {
  let input = '';
  if (!process.stdin.isTTY) for await (const chunk of process.stdin) input += chunk;
  event = JSON.parse(input);
} catch {}
const boardFile = path.join(root, 'docs', 'kanban', 'board.json');

// ---------- After a compaction ----------
if (event?.source === 'compact') {
  if (event.transcript_path) clearMarkers(event.transcript_path);
  try {
    const board = JSON.parse(fs.readFileSync(boardFile, 'utf8'));
    const all = flatten(board);
    const leaf = (t) => !isContainer(t, all);
    const open = all.filter((t) => ['IN_PROGRESS', 'REVIEW', 'BLOCKED'].includes(t.status) && leaf(t));
    out.push('The conversation was compacted. The board holds the record: go on from the summary and these, and read a ticket again with kanban_show when you need it.');
    for (const t of open) out.push(`${t.status}: ${t.id} ${t.title ?? ''}${t.assignee ? ` (${t.assignee})` : ''}${t.status === 'BLOCKED' && t.blocked_reason ? `: ${t.blocked_reason}` : ''}`);
    // The STATE block of each story or epic that has an open ticket, newest scope first, at most 6,000 characters.
    const parents = [...new Set(open.map((t) => t.parent).filter(Boolean))];
    let room = 6000;
    for (const id of parents) {
      const state = parseNote(readNote(root, id) ?? '').state;
      if (!state || room <= 0) continue;
      const body = state.body.length > room ? `${state.body.slice(0, room)}\n(cut: ticket.mjs show ${id})` : state.body;
      room -= body.length;
      out.push(`STATE of ${id}:`, body);
    }
  } catch {}
  if (out.length) process.stdout.write(out.join('\n') + '\n');
  process.exit(0);
}

if (fs.existsSync(path.join(root, '.codegraph', 'codegraph.db'))) {
  // shell: true so Windows resolves codegraph.cmd; one quoted string avoids Node's DEP0190 warning.
  try {
    spawn(`codegraph sync -q "${root}"`, { shell: true, detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    out.push('CodeGraph index sync started in the background.');
  } catch {
    out.push('CodeGraph sync could not start. Run "codegraph sync" manually.');
  }
}

if (fs.existsSync(boardFile)) {
  try {
    const board = JSON.parse(fs.readFileSync(boardFile, 'utf8'));
    const tickets = flatten(board);
    const leaf = (t) => !isContainer(t, tickets);
    // Active and blocked tickets, so the coordinator can reconcile an orphaned claim (protocol 5.3).
    for (const t of tickets.filter((t) => t.status === 'IN_PROGRESS' && leaf(t))) {
      out.push(`In progress: ${t.id} by ${t.assignee ?? '(none)'} since ${t.claimed_at ?? '(unknown)'}. If this session did not claim it, ask the user whether that agent is still running (protocol 5.3).`);
    }
    const blocked = tickets.filter((t) => t.status === 'BLOCKED' && leaf(t));
    if (blocked.length) out.push(`Blocked tickets (${blocked.length}):`, ...blocked.map((t) => `  ${t.id}: ${t.blocked_reason ?? '(no reason)'}`));
    // The board check and its brief. Errors first: a board that does not validate stops every ticket.mjs command.
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'kanban', 'render-board.mjs'), '--check'], { encoding: 'utf8', timeout: 60_000 });
    const errors = (r.stderr ?? '').split(/\r?\n/).filter((l) => /^error: |BOARD\.md is out of date/.test(l));
    if (errors.length) out.push(`Board check failed (${errors.length}):`, ...errors.slice(0, 12).map((l) => `  ${l}`), ...(errors.length > 12 ? [`  and ${errors.length - 12} more: node scripts/kanban/render-board.mjs --check`] : []));
    const brief = (r.stdout ?? '').split(/\r?\n/).filter((l) => l.trim() && !/^board OK/.test(l));
    if (brief.length) out.push(...brief);
    // The tier map, so the coordinator knows which models it and its workers may run on (protocol 1.2).
    const { models, source, problem } = loadTierModels(root);
    out.push(`Model tiers (${source}${problem ? `, invalid: ${problem}; using defaults` : ''}): ${TIERS.map((k) => `${k} = ${models[k].join(' | ')}`).join('; ')}.`);
    if (process.env.KANBAN_INLINE) out.push(`KANBAN_INLINE=${process.env.KANBAN_INLINE}: the user lets this session execute those tickets itself (protocol 6.3.1).`);
  } catch {
    out.push('docs/kanban/board.json is not valid JSON. Run: node scripts/kanban/render-board.mjs');
  }
}

// What the previous session cost (protocol 13): its own calls and its workers', with the calls above the budget.
try {
  const current = event?.session_id ?? null;
  const dir = transcriptsDir(root);
  const board = fs.existsSync(boardFile) ? JSON.parse(fs.readFileSync(boardFile, 'utf8')) : null;
  if (board && fs.existsSync(dir)) {
    const last = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl') && f.slice(0, -6) !== current)
      .map((f) => ({ f: path.join(dir, f), id: f.slice(0, -6), t: fs.statSync(path.join(dir, f)).mtimeMs, size: fs.statSync(path.join(dir, f)).size }))
      .sort((a, b) => b.t - a.t)[0];
    if (last && last.size < 200 * 1024 * 1024) {
      const cfg = costConfig(board);
      const s = await scanTranscript(last.f, cfg);
      const subDir = path.join(dir, last.id, 'subagents');
      const subs = fs.existsSync(subDir) ? await Promise.all(fs.readdirSync(subDir).filter((f) => f.endsWith('.jsonl')).map((f) => scanTranscript(path.join(subDir, f), cfg))) : [];
      const w = subs.filter((x) => x.calls);
      if (s.calls) {
        out.push(
          `Last session (${String(s.first).slice(0, 10)}): ${money(s.cost)} in ${s.calls} calls, context per call ${kTok(s.contextSum / s.calls)} on average (budget ${kTok(s.cap)}${s.compactions ? `, ${s.compactions} compaction${s.compactions === 1 ? '' : 's'}` : ''}${s.overCap ? `; ${s.overCap} calls above it cost ${money(s.overCapCost)}` : ''})` +
            `${w.length ? `; its ${w.length} subagent run${w.length === 1 ? '' : 's'} ${money(w.reduce((n, x) => n + x.cost, 0))}` : ''}. Details: ticket.mjs cost (kanban_cost).`,
        );
      }
    }
  }
} catch {}

const flags = path.join(root, 'docs', 'kanban', 'handovers', 'HANDOVERS.md');
if (fs.existsSync(flags)) {
  const rows = fs
    .readFileSync(flags, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\|\s*`?[A-Z]+-\d+/.test(l));
  if (rows.length) out.push(`Open handover flags (${rows.length}):`, ...rows);
}

if (out.length) process.stdout.write(out.join('\n') + '\n');
