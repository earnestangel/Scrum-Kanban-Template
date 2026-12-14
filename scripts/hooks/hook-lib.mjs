// Helpers shared by the Claude Code hooks: hook input, decisions, and transcript lookups.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function readEvent() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

export function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  process.exit(0);
}

// Lets the call run and shows a note to the user and the model.
export function allowWithNote(note) {
  process.stdout.write(JSON.stringify({ systemMessage: note, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: note } }));
  process.exit(0);
}

// The transcript of the agent that made the call. Sub-agents share the parent's session_id, and their
// transcript lives next to the parent's; never use the parent's transcript for a sub-agent.
export function agentTranscript(event) {
  if (!event.agent_id || /[\\/]subagents[\\/]/.test(event.transcript_path ?? '')) return event.transcript_path;
  return path.join(path.dirname(event.transcript_path ?? ''), event.session_id ?? '', 'subagents', `agent-${event.agent_id}.jsonl`);
}

// The model of the latest assistant reply in a transcript (JSONL), read from its last 512 KB. Main-session
// transcripts skip sidechain lines; a sub-agent transcript has only those. This is the model the API
// really answered with, so it shows LiteLLM routing, alias remaps, and fallbacks. Null when unknown.
export function lastModel(transcript, { sidechain = false } = {}) {
  try {
    const fd = fs.openSync(transcript, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    for (const line of buf.toString('utf8').split('\n').reverse()) {
      if (!line.includes('"assistant"')) continue;
      try {
        const e = JSON.parse(line);
        if (e.type === 'assistant' && !!e.isSidechain === sidechain && e.message?.model && e.message.model !== '<synthetic>') return e.message.model;
      } catch {}
    }
  } catch {}
  return null;
}

// The board's subagents, by agent_type (the agent's "name"), with the tier they serve:
//   ticket-worker-<tier> (or the legacy ticket-worker), ticket-validator-<tier>, ticket-scout.
// The main session (no agent_id) is the coordinator. Any other subagent is "other", on the medium tier.
export const WORKER_TYPE = /^ticket-worker(?:-(small|medium|large))?$/;
export const VALIDATOR_TYPE = /^ticket-validator(?:-(medium|large))?$/;
export const SCOUT_TYPE = /^ticket-scout$/;
export function agentRole(event) {
  if (!event?.agent_id) return { role: 'coordinator', tier: 'large' };
  // Older Claude Code versions send no agent_type; trust them as workers.
  const type = event.agent_type ?? 'ticket-worker';
  let m = type.match(WORKER_TYPE);
  if (m) return { role: 'worker', tier: m[1] ?? 'medium' };
  m = type.match(VALIDATOR_TYPE);
  if (m) return { role: 'validator', tier: m[1] ?? 'medium' };
  if (SCOUT_TYPE.test(type)) return { role: 'scout', tier: 'medium' };
  return { role: 'other', tier: 'medium' };
}

// Per-transcript state of the context hook (warning given, reading counted), in the temp folder.
export function markerPath(transcript, kind) {
  const key = crypto.createHash('sha256').update(String(transcript)).digest('hex').slice(0, 24);
  return path.join(os.tmpdir(), 'kanban-context-cap', `${key}.${kind}`);
}
export function readMarker(transcript, kind) {
  try {
    return JSON.parse(fs.readFileSync(markerPath(transcript, kind), 'utf8'));
  } catch {
    return null;
  }
}
export function writeMarker(transcript, kind, value) {
  try {
    fs.mkdirSync(path.dirname(markerPath(transcript, kind)), { recursive: true });
    fs.writeFileSync(markerPath(transcript, kind), JSON.stringify(value));
  } catch {}
}
// After a compaction the context starts again: the warning may come again, and the reading count is 0.
export function clearMarkers(transcript) {
  for (const kind of ['warn', 'reads', 'readwarn']) fs.rmSync(markerPath(transcript, kind), { force: true });
}
