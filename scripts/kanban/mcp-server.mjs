#!/usr/bin/env node
// MCP server for the board: the board commands as tools, so an agent calls one tool instead of composing a
// ticket.mjs command line, and gets a one-line answer instead of a page. Works with every MCP client
// (Claude Code, Codex, Gemini CLI, opencode, Cursor, VS Code). Plain Node, no dependencies, stdio transport.
//
//   node scripts/kanban/mcp-server.mjs --role coordinator   coordinator tools: brief, create, groom, review, ...
//   node scripts/kanban/mcp-server.mjs --role worker        worker tools: context, claim, verify, checkpoint, handover, ...
//   node scripts/kanban/mcp-server.mjs --role validator     validator tools: show, context, review_pack, verify, validation
//   node scripts/kanban/mcp-server.mjs --role scout         scout tools (read only): show, context, protocol
//
// Configuration (environment of the server entry; scripts/kanban/mcp-setup.mjs writes it for each tool):
//   KANBAN_MODEL  the model ID the agent using this entry runs on. Every write is stamped with it and checked
//                 against docs/kanban/tiers.json, as ticket.mjs --model is. The entry fixes it, so the agent
//                 never passes a model and cannot claim another tier.
//   KANBAN_TIER   worker entries: the tier this entry serves (small, medium, large). claim refuses a ticket
//                 of another tier. Validator entries: medium or large; a validator validates tickets up to its tier.
//   KANBAN_AGENT  the name stamped on the board (default: "<tier>-worker", "<tier>-validator", "scout", or
//                 "coordinator").
//
// Every tool runs scripts/kanban/ticket.mjs (or render-board.mjs) with --terse, so every rule of the board
// holds exactly as on the command line: the server adds no rule and skips none. Calls are logged with their
// size in .kanban/usage.jsonl (local); ticket.mjs stats reports them.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { findTicket, loadBoard, tickets } from './board-lib.mjs';
import { TIERS, requiredTier } from './tier-policy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
// The installed template version (.scrum-kanban.json), or the template's own package.json.
const PKG_VERSION = (() => {
  for (const f of ['.scrum-kanban.json', 'package.json']) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).version;
      if (v) return v;
    } catch {}
  }
  return 'unknown';
})();
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
};
const ROLES = ['worker', 'coordinator', 'validator', 'scout'];
const role = arg('role') ?? process.env.KANBAN_ROLE ?? 'coordinator';
if (!ROLES.includes(role)) {
  console.error(`mcp-server.mjs: --role must be one of ${ROLES.join(', ')}, not "${role}".`);
  process.exit(1);
}
const tier = process.env.KANBAN_TIER ?? null;
if (['worker', 'validator'].includes(role) && tier && !(role === 'validator' ? ['medium', 'large'] : TIERS).includes(tier)) {
  console.error(`mcp-server.mjs: KANBAN_TIER must be one of ${(role === 'validator' ? ['medium', 'large'] : TIERS).join(', ')} for the ${role} role, not "${tier}".`);
  process.exit(1);
}
const model = process.env.KANBAN_MODEL ?? null;
const agent = process.env.KANBAN_AGENT || { worker: `${tier ?? 'any'}-worker`, validator: `${tier ?? 'medium'}-validator`, scout: 'scout', coordinator: 'coordinator' }[role];

// ---------- tools ----------
const S = (type, description, extra = {}) => ({ type, description, ...extra });
const str = (d) => S('string', d);
const strs = (d) => S('array', d, { items: { type: 'string' } });
const ID = str('Ticket ID, for example TASK-012.');
const TEXT = str('Markdown body of the entry.');

// Each tool: roles, description, properties, required, and argv(args) → { script?, args, input? }.
const TOOLS = {
  kanban_brief: {
    roles: ['coordinator'],
    description: 'Session brief: validates the board and lists what waits on the user, ADRs not accepted, stories and epics ready to close, changed design files. Run it at session start.',
    properties: {},
    argv: () => ({ script: 'render-board.mjs', args: ['--check', '--fetch'] }),
  },
  kanban_show: {
    roles: ['worker', 'coordinator', 'validator', 'scout'],
    description: 'One ticket as JSON with its tier, what blocks it, and its note entries.',
    properties: { id: ID },
    required: ['id'],
    argv: (a) => ({ args: ['show', a.id] }),
  },
  kanban_context: {
    roles: ['worker', 'coordinator', 'validator', 'scout'],
    description: 'The reading pack for a ticket within a token budget: the ticket, what blocks it, design, the findings for its files, epic and story STATE, its live notes, the summaries of the tickets it requires. Read it before claim.',
    properties: { id: ID, budget: S('integer', 'Token budget, default 6000.'), full: S('boolean', 'Everything, without the budget filter (larger).') },
    required: ['id'],
    argv: (a) => ({ args: ['context', a.id, ...(a.full ? ['--max-chars', '60000'] : ['--budget', String(a.budget ?? 6000)])] }),
  },
  kanban_claim: {
    roles: ['worker'],
    description: 'Claims the ticket for this worker (sets IN_PROGRESS). Do it before reading code or editing files. Refusals say why; stop and report them.',
    properties: { id: ID, out_of_order: str("Only with the user's reason, when a ticket with a lower order can start first.") },
    required: ['id'],
    argv: (a) => {
      tierGuard(a.id);
      return { args: ['claim', a.id, '--worker', agent, '--model', needModel(), ...(a.out_of_order ? ['--out-of-order', a.out_of_order] : [])] };
    },
  },
  kanban_verify: {
    roles: ['worker', 'coordinator', 'validator'],
    description: "Runs the ticket's verify_cmd. Returns PASS or FAIL with the failing lines; the full log stays on disk. A REVIEW handover needs a PASS since the claim; a validation, a run after the handover.",
    properties: { id: ID, timeout: S('integer', 'Seconds, default 1800.') },
    required: ['id'],
    argv: (a) => {
      if (role === 'validator') validatorGuard(a.id);
      return { args: ['verify', a.id, ...(a.timeout ? ['--timeout', String(a.timeout)] : [])] };
    },
    failIsResult: true,
  },
  kanban_checkpoint: {
    roles: ['worker'],
    description: 'Writes a CHECKPOINT entry on your IN_PROGRESS ticket: done, left, next, files. Write one when the context hook says the budget is near: Claude Code then compacts the conversation, and you go on from the checkpoint (kanban_context). The ticket stays IN_PROGRESS.',
    properties: {
      id: ID,
      done: strs('What is done, with the files.'),
      left: strs('What is still to do: the acceptance items not met yet.'),
      next: str('The next step, precise enough to continue from after a compaction.'),
      files: strs('Files changed so far.'),
      notes: str('Anything else to keep: a failing test and why, a decision taken.'),
    },
    required: ['id', 'left', 'next'],
    argv: (a) => {
      const fields = Object.fromEntries(['done', 'left', 'next', 'files', 'notes'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      return { args: ['checkpoint', a.id, '--worker', agent, '--json', '-'], input: JSON.stringify(fields) };
    },
  },
  kanban_validation: {
    roles: ['validator'],
    description: "Records your validation of a REVIEW ticket as a VALIDATION entry. Run kanban_verify first (it must run after the handover). PASS needs every acceptance item met with evidence from the diff (file:line, a test, a command result) and design_check when the board has design sources; FAIL needs findings or an item not met. The coordinator reviews from this entry.",
    properties: {
      id: ID,
      outcome: S('string', 'PASS or FAIL.', { enum: ['PASS', 'FAIL'] }),
      summary: str('The verdict and why, in a few lines.'),
      acceptance: S('array', 'One per acceptance item of the ticket, in its order.', { items: { type: 'object', properties: { met: { type: 'boolean' }, evidence: { type: 'string' } }, required: ['met', 'evidence'] } }),
      design_check: str('Each design element in design.refs compared with its source file.'),
      scope: str('Files changed outside context.files, and whether the ticket needed them.'),
      flags_checked: strs('How each open FLAG on the ticket was addressed.'),
      findings: strs('What is wrong or missing, with file:line. The worker fixes these on REWORK.'),
      notes: str('Anything else the coordinator needs.'),
    },
    required: ['id', 'outcome', 'summary', 'acceptance'],
    argv: (a) => {
      validatorGuard(a.id);
      const fields = Object.fromEntries(['summary', 'acceptance', 'design_check', 'scope', 'flags_checked', 'findings', 'notes'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      return { args: ['validation', a.id, '--outcome', a.outcome, '--agent', agent, '--model', needModel(), '--json', '-'], input: JSON.stringify(fields) };
    },
  },
  kanban_handover: {
    roles: ['worker'],
    description: 'Ends the claim. REVIEW needs every acceptance item met with evidence, a verify PASS, and choices_made ([] if none); design_check when the board has design sources. Otherwise hand over BLOCKED with a reason.',
    properties: {
      id: ID,
      status: S('string', 'REVIEW, BLOCKED, PAUSED, or ABANDONED.', { enum: ['REVIEW', 'BLOCKED', 'PAUSED', 'ABANDONED'] }),
      reason: str('Required for BLOCKED: what must change before work can go on.'),
      summary: str('What was done, in a few lines. Later tickets read this.'),
      files_changed: strs('Repository paths changed.'),
      acceptance: S('array', 'One per acceptance item of the ticket, in its order.', { items: { type: 'object', properties: { met: { type: 'boolean' }, evidence: { type: 'string' } }, required: ['met', 'evidence'] } }),
      design_check: str('How the result matches each design source in design.refs.'),
      choices_made: strs('What the ticket did not say and what you chose. A gap in look, wording, or behavior is a question, not a choice.'),
      questions: strs('Questions for the user.'),
      flags_addressed: strs('How each open FLAG on the ticket was addressed.'),
      notes: str('Anything else the reviewer needs.'),
    },
    required: ['id', 'status', 'summary'],
    argv: (a) => {
      const fields = Object.fromEntries(['summary', 'files_changed', 'acceptance', 'design_check', 'choices_made', 'questions', 'flags_addressed', 'notes'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      return { args: ['handover', a.id, '--status', a.status, '--worker', agent, ...(a.reason ? ['--reason', a.reason] : []), '--json', '-'], input: JSON.stringify(fields) };
    },
  },
  kanban_flag: {
    roles: ['worker', 'coordinator'],
    description: 'Writes a FLAG into another ticket: something its worker or the coordinator must know.',
    properties: { target: ID, from: str('The ticket you found it on.'), summary: str('One line.'), text: TEXT },
    required: ['target', 'from', 'summary', 'text'],
    argv: (a) => ({ args: ['note', a.target, '--type', 'FLAG', '--from', a.from, '--agent', agent, ...(model ? ['--model', model] : []), '--summary', a.summary, '--text', a.text] }),
  },
  kanban_finding: {
    roles: ['worker', 'coordinator'],
    description: 'Indexes a finding file you wrote in the findings folder (a verified project fact) in KNOWLEDGE.md. paths: the files it applies to, so later workers on those files get it.',
    properties: { file: str('Path of the finding .md file.'), summary: str('One line.'), paths: strs('Globs of the files it applies to.') },
    required: ['file', 'summary'],
    argv: (a) => ({ args: ['finding', a.file, '--summary', a.summary, '--agent', agent, ...(a.paths ?? []).flatMap((p) => ['--paths', p])] }),
  },
  kanban_protocol: {
    roles: ['worker', 'coordinator', 'validator', 'scout'],
    description: 'One section of docs/kanban/protocol.md, for example "6.5" (Worker Procedure) or "3.1" (Definition of Groomed). Without a section: the list of sections.',
    properties: { section: str('Section number, for example 6.5.') },
    local: (a) => protocol(a.section),
  },
  kanban_stats: {
    roles: ['coordinator'],
    description: 'Velocity per tier, rework rate and reasons, and MCP usage.',
    properties: { days: S('integer', 'Only the last n days.') },
    argv: (a) => ({ args: ['stats', ...(a.days ? ['--days', String(a.days)] : [])] }),
  },
  kanban_create: {
    roles: ['coordinator'],
    description: 'Creates a ticket in BACKLOG. type: task, story, epic, chore, bug (or a full ID). A task needs a parent story.',
    properties: { type: str('task, story, epic, chore, bug, or a full ID.'), title: str('Short imperative title.'), parent: str('Parent story or epic.'), points: S('integer', 'Fibonacci points.'), order: S('number', 'Lane order.'), description: str('Why the work is needed.') },
    required: ['type', 'title'],
    argv: (a) => ({ args: ['create', a.type, '--title', a.title, ...opt(a, ['parent', 'points', 'order', 'description']), ...actor()] }),
  },
  kanban_groom: {
    roles: ['coordinator'],
    description: 'Sets grooming fields in one call and moves a BACKLOG ticket to TODO once the Definition of Groomed passes; note adds the GROOMING entry. The answer lists what is still missing.',
    properties: {
      id: ID,
      points: S('integer', 'Fibonacci points.'),
      order: S('number', 'Lane order.'),
      files: strs('context.files'),
      symbols: strs('context.symbols'),
      entry_points: strs('context.entry_points'),
      codegraph_queries: strs('context.codegraph_queries'),
      acceptance: strs('Acceptance items: observable results.'),
      verify_cmd: str('Command the worker runs to check the work.'),
      requires: strs('Tickets that must be DONE first.'),
      handovers: strs('Notes the worker reads.'),
      design_refs: strs('Design ledger IDs it implements.'),
      design_na: str('Why it implements no design element.'),
      adrs: strs('ADR IDs it depends on.'),
      design_reviewed: str('After a design source changed: the result of checking the ticket against it.'),
      note: str('GROOMING entry: approach, what was checked against the code, traps.'),
    },
    required: ['id'],
    argv: (a) => {
      const f = {};
      for (const k of ['points', 'order', 'acceptance', 'verify_cmd', 'requires', 'handovers', 'adrs']) if (a[k] !== undefined) f[k] = a[k];
      const ctx = Object.fromEntries(['files', 'symbols', 'entry_points', 'codegraph_queries'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      if (Object.keys(ctx).length) f.context = ctx;
      if (a.design_refs) f.design = { refs: a.design_refs };
      if (a.design_na) f.design = { na: a.design_na };
      return {
        args: ['groom', a.id, ...(Object.keys(f).length ? ['--json', '-'] : []), ...(a.design_reviewed ? ['--design-reviewed', a.design_reviewed] : []), ...(a.note ? ['--text', a.note] : []), ...actor()],
        input: Object.keys(f).length ? JSON.stringify(f) : undefined,
      };
    },
  },
  kanban_edit: {
    roles: ['coordinator'],
    description: 'Changes ticket fields that are not state (title, description, parent, ...). An AMEND entry records the old values and the reason.',
    properties: { id: ID, set: S('object', 'Field → new value. Dotted keys reach nested fields.'), reason: str('Why.') },
    required: ['id', 'set', 'reason'],
    argv: (a) => ({ args: ['edit', a.id, '--json', '-', '--reason', a.reason, ...actor()], input: JSON.stringify(a.set) }),
  },
  kanban_status: {
    roles: ['coordinator'],
    description: 'Moves a ticket to BACKLOG, TODO, or ABANDONED (with a reason).',
    properties: { id: ID, to: S('string', 'Target status.', { enum: ['BACKLOG', 'TODO', 'ABANDONED'] }), reason: str('Required for ABANDONED.') },
    required: ['id', 'to'],
    argv: (a) => ({ args: ['status', a.id, '--to', a.to, ...opt(a, ['reason']), ...actor()] }),
  },
  kanban_note: {
    roles: ['coordinator'],
    description: 'Adds a GROOMING entry to a note. supersedes marks older entries that no longer hold; link lists the note in other tickets.',
    properties: { id: ID, text: TEXT, supersedes: strs('Entries it replaces: "<n>" or "<NOTE-ID>#<n>".'), link: strs('Tickets that must read it, or "children".') },
    required: ['id', 'text'],
    argv: (a) => ({ args: ['note', a.id, '--type', 'GROOMING', '--text', a.text, ...(a.supersedes ?? []).flatMap((s) => ['--supersedes', s]), ...(a.link ?? []).flatMap((s) => ['--link', s]), ...actor()] }),
  },
  kanban_state: {
    roles: ['coordinator'],
    description: 'Rewrites the STATE block of an epic or story: **Scope**, **Order**, **Decisions in force**, **Open for the user**, and **Digest** before a story is archived.',
    properties: { id: ID, text: TEXT },
    required: ['id', 'text'],
    argv: (a) => ({ args: ['state', a.id, '--text', a.text, ...actor()] }),
  },
  kanban_review_pack: {
    roles: ['coordinator', 'validator'],
    description: "Everything to review a ticket in one answer: acceptance, the worker's handover, the validation, the last verify, files changed and those outside the ticket's files, open flags, design.",
    properties: { id: ID, base: str('Also list files changed on the branch since this git ref.') },
    required: ['id'],
    argv: (a) => ({ args: ['review-pack', a.id, ...opt(a, ['base'])] }),
  },
  kanban_review: {
    roles: ['coordinator'],
    description: 'Reviews a REVIEW ticket. DONE needs verify passed after the handover and acceptance checked against the diff: from 2 points a VALIDATION PASS by a ticket-validator does both (board.json review). With design sources a **Design** line; a story a **Knowledge** line. REWORK needs a reason.',
    properties: { id: ID, outcome: S('string', 'DONE or REWORK.', { enum: ['DONE', 'REWORK'] }), reason: S('string', 'For REWORK.', { enum: ['acceptance', 'design', 'tests', 'scope', 'quality', 'other'] }), text: TEXT },
    required: ['id', 'outcome', 'text'],
    argv: (a) => ({ args: ['review', a.id, '--outcome', a.outcome, ...opt(a, ['reason']), '--reviewer', agent, '--model', needModel(), '--text', a.text] }),
  },
  kanban_close: {
    roles: ['coordinator'],
    description: 'Closes a story or epic whose children are all closed. The text needs a **Knowledge** line (findings written, or none) and a **Design** line with design sources. Ask the user before commit or PR.',
    properties: { id: ID, text: TEXT },
    required: ['id', 'text'],
    argv: (a) => ({ args: ['close', a.id, '--text', a.text, ...actor()] }),
  },
  kanban_archive: {
    roles: ['coordinator'],
    description: 'Moves closed tickets off the board to keep it small: a DONE story (its closed children), a closed ticket, or "all".',
    properties: { id: str('A story or ticket ID, or "all".') },
    required: ['id'],
    argv: (a) => ({ args: ['archive', a.id, ...actor()] }),
  },
  kanban_decision: {
    roles: ['coordinator'],
    description: "A decision card that waits on the developers. apply: make the change of a card the developers passed (the only way an ADR is accepted, a changed design source is taken, or a tier is overridden). new: raise an adr, design, or tier card (questions: kanban_ask). reblock: change which tickets it blocks. resolve: only on a board without docs/kanban/team.json, the user's answer in their words.",
    properties: {
      action: S('string', 'apply, new, reblock, or resolve.', { enum: ['apply', 'new', 'reblock', 'resolve'] }),
      id: str('DEC-ID, for apply, reblock and resolve.'),
      kind: S('string', 'For new: adr, design, or tier.', { enum: ['adr', 'design', 'tier'] }),
      adr: str('For new adr: the ADR ID.'),
      path: str('For new design: the changed design source file.'),
      ticket: str('For new tier: the ticket.'),
      tier: S('string', 'For new tier: the tier to run it on, or none to remove the override.', { enum: ['small', 'medium', 'large', 'none'] }),
      tiers: S('boolean', 'For new tier: approve the current docs/kanban/tiers.json instead of one ticket.'),
      blocks: strs('Tickets it blocks, for new and reblock.'),
      answer: str("The user's answer, for resolve."),
    },
    required: ['action'],
    argv: (a) => {
      if (a.action === 'apply') return { args: ['decision', need(a, 'id'), '--apply', ...actor()] };
      if (a.action === 'new') {
        const kind = need(a, 'kind');
        const what = kind === 'adr' ? ['--adr', need(a, 'adr')] : kind === 'design' ? ['--path', need(a, 'path')] : a.tiers ? ['--tiers'] : ['--ticket', need(a, 'ticket'), '--tier', need(a, 'tier')];
        return { args: ['decision', 'new', '--kind', kind, ...what, ...(a.blocks ?? []).flatMap((b) => ['--blocks', b]), ...actor()] };
      }
      if (a.action === 'resolve') return { args: ['decision', need(a, 'id'), '--resolve', need(a, 'answer'), ...actor()] };
      return { args: ['decision', need(a, 'id'), ...need(a, 'blocks').flatMap((b) => ['--blocks', b]), ...actor()] };
    },
  },
  kanban_cost: {
    roles: ['coordinator'],
    description: "What the AI work on this board cost, from Claude Code's transcripts: coordinator sessions and subagent runs (workers, validators, scouts), context per call, compactions, the calls above the context budget, what filled the coordinator's context, cost per done ticket, the most expensive sessions and tickets.",
    properties: { days: S('integer', 'Days back, default 14.') },
    argv: (a) => ({ args: ['cost', ...(a.days ? ['--days', String(a.days)] : [])] }),
  },
  kanban_renew: {
    roles: ['worker'],
    description: "Extends the lease of this ticket's shared claim (when the board shares its state between developers). kanban_verify renews it too; call this on a long stretch without verify, so the claim does not expire.",
    properties: { id: ID },
    required: ['id'],
    argv: (a) => ({ args: ['renew', a.id] }),
  },
  kanban_team: {
    roles: ['worker', 'coordinator'],
    description: "What the other developers' agents hold on the shared board state: live claims with their files' owners, expired claims, environment locks, worktrees.",
    properties: {},
    argv: () => ({ args: ['team'] }),
  },
  kanban_lock: {
    roles: ['worker', 'coordinator'],
    description: 'Takes an environment lock before an apply, a deploy, or anything else only one ticket may do at a time (for example an account or a shared stack). Refused while another holds it; unlock when done.',
    properties: { name: str('The lock, for example the environment name.'), ticket: ID, hours: S('number', 'Lease in hours; default: the board lease.') },
    required: ['name', 'ticket'],
    argv: (a) => ({ args: ['lock', a.name, '--for', a.ticket, ...(a.hours ? ['--hours', String(a.hours)] : []), '--agent', agent] }),
  },
  kanban_unlock: {
    roles: ['worker', 'coordinator'],
    description: 'Releases an environment lock this developer holds.',
    properties: { name: str('The lock.') },
    required: ['name'],
    argv: (a) => ({ args: ['unlock', a.name, '--agent', agent] }),
  },
  kanban_ask: {
    roles: ['worker', 'coordinator'],
    description: 'Asks the developers a question they decide by vote: a decision card on their web board. Give the options and, for each, a short analysis (cost, risk, what it changes). The tickets it blocks cannot be claimed until it passes. Use it for every gap in the design or the ticket; never choose for them.',
    properties: {
      question: str('The question, self-contained: the developers read it on the board without your context.'),
      options: S('array', 'The options, two or more. Leave out for an open question answered in the comments.', { items: { type: 'object', properties: { label: { type: 'string' }, analysis: { type: 'string' } }, required: ['label'] } }),
      blocks: strs('Tickets that wait on the answer.'),
      voters: strs('Developer IDs from docs/kanban/team.json, when only some of them decide. Default: every developer.'),
    },
    required: ['question', 'blocks'],
    argv: (a) => ({
      args: [
        'decision', 'new', '--question', a.question,
        ...(a.options ?? []).flatMap((o) => ['--option', o.analysis ? `${o.label} :: ${o.analysis}` : String(o.label)]),
        ...need(a, 'blocks').flatMap((b) => ['--blocks', b]),
        ...(a.voters ?? []).flatMap((v) => ['--voter', v]),
        '--agent', agent, ...(model ? ['--model', model] : []),
      ],
    }),
  },
  kanban_decision_status: {
    roles: ['worker', 'coordinator'],
    description: 'A decision card: its options, who voted, and whether it passed (and how: one developer, consensus, majority after the deadline, or the product owner).',
    properties: { id: str('DEC-ID.') },
    required: ['id'],
    argv: (a) => ({ args: ['decision', a.id] }),
  },
  kanban_submit_proof: {
    roles: ['coordinator'],
    description: "Runs a story's proof once every ticket of it is DONE: its proof_cmd (Playwright UAT scenarios with screenshots and video), locally or in CI. The developers approve the result on the web board; the story closes after that. Returns at once.",
    properties: { story: ID },
    required: ['story'],
    argv: (a) => ({ args: ['proof', a.story, '--submit', ...actor()] }),
  },
  kanban_proof_status: {
    roles: ['coordinator'],
    description: "A story's proof: running, failed, waiting on approval, approved, or changes requested. A request for changes becomes a task under the story (created by this call); groom it, and submit the proof again once it is DONE.",
    properties: { story: ID },
    required: ['story'],
    argv: (a) => ({ args: ['proof', a.story, ...actor()] }),
  },
};

class ToolError extends Error {}
function needModel() {
  if (!model) throw new ToolError('KANBAN_MODEL is not set for this MCP server entry. Ask the user to run: node scripts/kanban/mcp-setup.mjs');
  return model;
}
const actor = () => ['--agent', agent, '--model', needModel()];
const opt = (a, keys) => keys.flatMap((k) => (a[k] === undefined || a[k] === null || a[k] === '' ? [] : [`--${k}`, String(a[k])]));
function need(a, k) {
  if (a[k] === undefined || (Array.isArray(a[k]) && !a[k].length)) throw new ToolError(`"${k}" is required for this action.`);
  return a[k];
}
// A worker entry serves one tier: a ticket of another tier goes to that tier's worker (protocol 6.3.1).
function tierGuard(id) {
  if (!tier) return;
  let t;
  try {
    const board = loadBoard(root);
    const rec = findTicket(board, id);
    t = rec && tickets(board).find((x) => x.id === rec.id);
  } catch {
    return; // ticket.mjs reports a broken board.
  }
  if (t && !t.archived && requiredTier(t) !== tier) throw new ToolError(`${id} is tier "${requiredTier(t)}"; this worker entry serves "${tier}". The coordinator dispatches the ${requiredTier(t)} worker for it.`);
}

// A validator entry serves tickets up to its tier: a large ticket goes to the large validator (protocol 6.3.2).
function validatorGuard(id) {
  if (!tier) return;
  let t;
  try {
    const board = loadBoard(root);
    const rec = findTicket(board, id);
    t = rec && tickets(board).find((x) => x.id === rec.id);
  } catch {
    return;
  }
  if (t && !t.archived && TIERS.indexOf(requiredTier(t)) > TIERS.indexOf(tier)) throw new ToolError(`${id} is tier "${requiredTier(t)}"; this validator entry serves up to "${tier}". The coordinator dispatches the ${requiredTier(t)} validator for it.`);
}

// Protocol sections, so an agent reads one section instead of the whole file.
function protocol(section) {
  const text = fs.readFileSync(path.join(root, 'docs/kanban/protocol.md'), 'utf8');
  const lines = text.split(/\r?\n/);
  const heads = lines.flatMap((l, i) => (/^#{2,4}\s+\d/.test(l) ? [i] : []));
  if (!section) return ['Sections of docs/kanban/protocol.md (read one with kanban_protocol and its number):', ...heads.map((i) => lines[i].replace(/^(#+)\s+/, (m, h) => '  '.repeat(h.length - 2)))].join('\n');
  const want = String(section).replace(/\.$/, '');
  const at = heads.find((i) => new RegExp(`^#{2,4}\\s+${want.replace(/\./g, '\\.')}\\.?\\s`).test(lines[i]));
  if (at === undefined) throw new ToolError(`protocol.md has no section ${want}. Call kanban_protocol without a section for the list.`);
  const level = lines[at].match(/^#+/)[0].length;
  const end = heads.find((i) => i > at && lines[i].match(/^#+/)[0].length <= level) ?? lines.length;
  return lines.slice(at, end).join('\n').trim();
}

function runTool(name, args) {
  const tool = TOOLS[name];
  if (!tool || !tool.roles.includes(role)) throw new ToolError(`Unknown tool "${name}" for the ${role} role.`);
  for (const k of tool.required ?? []) if (args[k] === undefined || args[k] === null || args[k] === '') throw new ToolError(`"${k}" is required.`);
  if (tool.local) return { text: tool.local(args), isError: false };
  const { script = 'ticket.mjs', args: argv, input } = tool.argv(args);
  const r = spawnSync(process.execPath, [path.join(here, script), ...argv, ...(script === 'ticket.mjs' ? ['--terse'] : [])], {
    cwd: root, encoding: 'utf8', input, env: process.env, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  const text = [r.stdout, r.stderr].map((s) => (s ?? '').trim()).filter(Boolean).join('\n') || (r.status === 0 ? 'OK' : `exit ${r.status}`);
  return { text, isError: r.status !== 0 && !(tool.failIsResult && r.status === 1 && /\bverify FAIL\b/.test(r.stdout ?? '')) };
}

function logUsage(entry) {
  try {
    const dir = path.join(root, '.kanban');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'usage.jsonl'), JSON.stringify(entry) + '\n');
  } catch {
    // Usage logging never breaks a tool call.
  }
}

// ---------- MCP over stdio: newline-delimited JSON-RPC 2.0 ----------
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const toolList = () =>
  Object.entries(TOOLS)
    .filter(([, t]) => t.roles.includes(role))
    .map(([name, t]) => ({ name, description: t.description, inputSchema: { type: 'object', properties: t.properties, ...(t.required ? { required: t.required } : {}), additionalProperties: false } }));
const instructions = {
  worker: `Scrum Kanban worker tools${tier ? ` for tier ${tier}` : ''}. One ticket: kanban_context, kanban_claim, work, kanban_verify, kanban_handover. When the context hook says the budget is near, write kanban_checkpoint and go on; after the compaction, read kanban_context again. A gap in the ticket or the design is a question for the developers: kanban_ask, then hand over BLOCKED. Never edit docs/kanban/ board files or notes by hand. Stop and report any refusal.`,
  validator: `Scrum Kanban validator tools${tier ? ` for tickets up to tier ${tier}` : ''}. One REVIEW ticket: kanban_review_pack, kanban_verify, then read the diff and check each acceptance item, the design, scope, and flags; record the result with kanban_validation. You change no file: findings go into the validation. Return one line: PASS or FAIL and why.`,
  scout: 'Scrum Kanban scout tools (read only). Answer the question you were given about the code with file:line references, for grooming or a decision: files, symbols, CodeGraph queries, acceptance candidates, a verify command, risks. You change no file and no ticket.',
  coordinator: 'Scrum Kanban coordinator tools. Start with kanban_brief and tell the user what waits on them. Groom with kanban_groom (a ticket-scout reads the code for you), have a ticket-validator check a REVIEW ticket, then kanban_review_pack and kanban_review. The developers decide by vote: ask with kanban_ask, apply a passed card with kanban_decision apply; a story closes after its proof (kanban_submit_proof) is approved. Never edit docs/kanban/ board files or notes by hand.',
}[role];

function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ id, result });
  const error = (code, message) => id !== undefined && send({ id, error: { code, message } });
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[1],
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: `scrum-kanban-${role}`, version: PKG_VERSION },
        instructions,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: toolList() });
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments ?? {};
      const started = Date.now();
      let result;
      try {
        result = runTool(name, args);
      } catch (e) {
        result = { text: e instanceof ToolError ? e.message : `Internal error: ${e.message}`, isError: true };
      }
      logUsage({ at: new Date().toISOString(), role, tier, tool: name, id: args.id ?? args.target ?? null, in: JSON.stringify(args).length, out: result.text.length, ms: Date.now() - started, ok: !result.isError });
      return reply({ content: [{ type: 'text', text: result.text }], isError: result.isError });
    }
    case 'resources/list':
      return reply({ resources: [{ uri: 'kanban://protocol', name: 'Protocol sections', description: 'The list of sections of docs/kanban/protocol.md.', mimeType: 'text/markdown' }] });
    case 'resources/templates/list':
      return reply({ resourceTemplates: [{ uriTemplate: 'kanban://protocol/{section}', name: 'Protocol section', description: 'One section of docs/kanban/protocol.md, for example 6.5.', mimeType: 'text/markdown' }] });
    case 'resources/read': {
      const m = String(params?.uri ?? '').match(/^kanban:\/\/protocol(?:\/([\d.]+))?$/);
      if (!m) return error(-32002, `Resource not found: ${params?.uri}`);
      try {
        return reply({ contents: [{ uri: params.uri, mimeType: 'text/markdown', text: protocol(m[1]) }] });
      } catch (e) {
        return error(-32002, e.message);
      }
    }
    case 'prompts/list':
      return reply({ prompts: [] });
    default:
      if (method?.startsWith('notifications/')) return; // initialized, cancelled: nothing to do.
      return error(-32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ id: null, error: { code: -32700, message: 'Parse error' } });
  }
  for (const m of Array.isArray(msg) ? msg : [msg]) {
    try {
      handle(m);
    } catch (e) {
      if (m?.id !== undefined) send({ id: m.id, error: { code: -32603, message: e.message } });
    }
  }
});
