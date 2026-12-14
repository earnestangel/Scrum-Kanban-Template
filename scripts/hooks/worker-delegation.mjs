#!/usr/bin/env node
// Claude Code PreToolUse hook: tier and role rules for the coordinator and its workers (protocol.md
// sections 1.2, 1.3, 6.3.1). Works with any model Claude Code runs, including LiteLLM, Bedrock, Vertex,
// or other gateways: docs/kanban/tiers.json (user-owned) says which model IDs count as each tier.
//
// - Agent (or legacy Task) dispatch of "ticket-worker": the prompt names a groomed, startable ticket whose
//   tier follows the standing tier rule (scripts/kanban/tier-policy.mjs), no worktree, and the model the
//   dispatch really runs on fits the ticket's tier. The Agent `model` alias is resolved through
//   CLAUDE_CODE_SUBAGENT_MODEL and ANTHROPIC_DEFAULT_<ALIAS>_MODEL before the check.
// - Dispatch of "ticket-validator-<tier>": the prompt names a REVIEW ticket, the validator's tier is the
//   ticket's, at least "medium" (a higher one may validate too), and its model fits that tier (protocol 6.3.2).
//   "ticket-scout" is read only and may be dispatched any time. Neither edits a file.
// - board.json, BOARD.md, handovers/, .script-writes.json: no agent edits them by hand, whatever its
//   model or role (Edit/Write/MultiEdit/NotebookEdit, and shell writes). Every change goes through
//   scripts/kanban/ticket.mjs, which stamps it (protocol 6.1). tiers.json: only the user edits it.
// - ticket.mjs calls: --model must be the model the calling agent really runs on; coordinator commands
//   (create, groom, edit, status, GROOMING notes, review, recover) need a main session on the large tier;
//   the coordinator claims only a 1 point chore (protocol 6.3.1).
// - While a ticket is IN_PROGRESS, project files belong to its worker. The main session may edit
//   docs/kanban/, the board.json "coordinator_paths" globs, and files outside the repository.
//
// The user's switches (agents never set them):
//   KANBAN_INLINE=TASK-001[,BUG-002]  this session may execute the listed tickets itself: claim, edit, hand
//                                     over, on any model. A tier mismatch is allowed and shown. It does not
//                                     allow grooming, review, tier_override, or tiers.json changes.
//   KANBAN_DELEGATE=off               disables this hook.

import fs from 'node:fs';
import path from 'node:path';
import { ARCHIVE_FILE, BOARD_FILE, BOARD_MD, DESIGN_FILE, HANDOVER_DIR, SCRIPT_WRITES_FILE, isContainer, loadBoard, tickets as flatten } from '../kanban/board-lib.mjs';
import { adrConfig } from '../kanban/design-lib.mjs';
import { TIERS_FILE, aliasForTier, coordinatorMayRun, loadTierModels, modelFitsTier, requiredTier, resolveClaudeAlias, tierProblem, tiersOfModel } from '../kanban/tier-policy.mjs';
import { SCOUT_TYPE, VALIDATOR_TYPE, WORKER_TYPE, agentRole, agentTranscript, allowWithNote, deny, lastModel, readEvent } from './hook-lib.mjs';

if (process.env.KANBAN_DELEGATE === 'off') process.exit(0);
const event = await readEvent();
if (!event) process.exit(0);

// The checkout the call works in, so a git worktree is checked against its own board (protocol 12.4): the
// nearest folder with docs/kanban/board.json above the file being edited, or above the folder a command first
// cds into, or above the working directory; the project directory last.
function boardRoot() {
  const ti = event.tool_input ?? {};
  const cwd = event.cwd ?? process.cwd();
  const file = ti.file_path ?? ti.notebook_path;
  const cdInto = String(ti.command ?? '').match(/^\s*(?:cd|set-location|pushd)\s+(?:\/d\s+)?["']?([^"'&;|\n]+?)["']?\s*(?:&&|;|\n)/i)?.[1];
  const starts = [file && path.dirname(path.resolve(cwd, file)), cdInto && path.resolve(cwd, cdInto), cwd, process.env.CLAUDE_PROJECT_DIR].filter(Boolean);
  for (const start of starts) {
    for (let d = path.resolve(start); ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, 'docs', 'kanban', 'board.json'))) return d;
      if (path.dirname(d) === d) break;
    }
  }
  return path.resolve(process.env.CLAUDE_PROJECT_DIR ?? cwd);
}
const root = boardRoot();
let board, tickets;
try {
  board = loadBoard(root);
  tickets = flatten(board);
} catch {
  process.exit(0); // No board, or a broken one: render-board.mjs reports that.
}
const { models: tierModels, source: tierSource } = loadTierModels(root);
const fits = (model, tier) => modelFitsTier(model, tier, tierModels);
const listed = (tier) => tierModels[tier].join(', ');
const inline = new Set((process.env.KANBAN_INLINE ?? '').split(',').map((s) => s.trim()).filter(Boolean));

const tool = event.tool_name;
const ti = event.tool_input ?? {};
const byId = new Map(tickets.map((t) => [t.id, t]));
// A story or epic with children is IN_PROGRESS while its children are worked; only a leaf holds the WIP slot.
const active = tickets.filter((t) => t.status === 'IN_PROGRESS' && !isContainer(t, tickets));
const isSub = !!event.agent_id;
// Older Claude Code versions send no agent_type; trust them as workers. ticket-worker-<tier> are the MCP workers.
const { role: subRole } = agentRole(event);
const isWorker = isSub && subRole === 'worker';
const readsOnly = isSub && (subRole === 'validator' || subRole === 'scout');
const wipLimit = Number.isInteger(board.wip_limit) && board.wip_limit > 0 ? board.wip_limit : 1;
// The model the calling agent really runs on, from its transcript. Null when unknown; checks that need it pass.
const actorModel = isSub ? lastModel(agentTranscript(event), { sidechain: true }) : lastModel(event.transcript_path);
const isCoordinator = !isSub && (actorModel === null || fits(actorModel, 'large'));
const largeAlias = aliasForTier('large', tierModels) ?? 'a model listed for "large"';
// The "model:" line of a project agent file, for a dispatch that gives no model.
function agentFileModel(name) {
  try {
    return fs.readFileSync(path.join(root, '.claude', 'agents', `${name}.md`), 'utf8').match(/^model:\s*["']?([^"'\s]+)/m)?.[1] ?? null;
  } catch {
    return null;
  }
}
const whoAmI = isSub ? `the ${event.agent_type ?? 'ticket-worker'} subagent (${actorModel ?? 'model unknown'})` : `this session (${actorModel})`;
const notCoordinator = () =>
  `Coordinator work (grooming, board updates, reviews) needs the large tier: a model listed for "large" in ${tierSource} (${listed('large')}). ` +
  `${whoAmI} is not. Ask the user to switch with /model ${largeAlias}, or to add this model to "large" in ${TIERS_FILE} (protocol 1.1, 1.2).`;
// Board files no agent edits by hand: [shell pattern, repository path, the ticket.mjs commands to use].
const BOARD_PATHS = [
  ['board\\.json', BOARD_FILE, 'create, groom, and edit for fields, status and close for coordinator moves, decision for what waits on the user, design for design sources, claim and handover for workers'],
  ['board-archive\\.json', ARCHIVE_FILE, 'archive writes it'],
  ['design\\.json', DESIGN_FILE, 'element adds or changes a design element'],
  ['BOARD\\.md', BOARD_MD, 'every command renders it; render-board.mjs regenerates it'],
  // _TEMPLATE.md is template-owned text, not board data.
  ['handovers[\\\\/](?!_TEMPLATE\\.md)', `${HANDOVER_DIR}/`, 'note --type GROOMING or FLAG, handover, review, close; state for the STATE block; fix a grooming entry with note --type GROOMING --edit <n> | --delete <n> --reason <text>, or mark it with --supersedes'],
  ['\\.script-writes\\.json', SCRIPT_WRITES_FILE, 'ticket.mjs records it'],
];
// Votes, proof results, and the roster are the developers' own (protocol 11.4): no agent writes them or signs for them.
const NOT_YOURS = 'Only the developers vote, on the web board (npm run board:web), and only they edit docs/kanban/team.json (protocol 11.4). Ask them with kanban_ask (or ticket.mjs decision new) and wait for their vote.';
const handEdit = (rel) =>
  `Nobody edits ${rel} by hand (protocol 6.1). Use node scripts/kanban/ticket.mjs: ${BOARD_PATHS.find(([, r]) => r === rel)[2]}. ` +
  'It stamps every change with the time, agent, role, model, and tier. Run it without arguments for the usage.';

// ---------- validator and scout dispatch ----------
if ((tool === 'Agent' || tool === 'Task') && SCOUT_TYPE.test(String(ti.subagent_type ?? ''))) process.exit(0);
if ((tool === 'Agent' || tool === 'Task') && VALIDATOR_TYPE.test(String(ti.subagent_type ?? ''))) {
  const vTier = String(ti.subagent_type).match(VALIDATOR_TYPE)[1] ?? 'medium';
  const id = (String(ti.prompt ?? '').match(/\b[A-Z]+-\d+\b/g) ?? []).find((m) => byId.has(m));
  if (!id) deny(`Name the ticket in the ${ti.subagent_type} prompt, for example "Validate TASK-001." (protocol 6.3.2).`);
  const t = byId.get(id);
  if (t.status !== 'REVIEW' || isContainer(t, tickets)) deny(`${id} is ${isContainer(t, tickets) ? 'a container' : t.status}. A validator checks a REVIEW ticket that its worker handed over (protocol 6.3.2).`);
  if (ti.isolation === 'worktree') deny('A validator reads the worker\'s changes in the main checkout. Dispatch it without isolation: "worktree".');
  const tier = requiredTier(t);
  const order = ['small', 'medium', 'large'];
  const want = order.indexOf(tier) > order.indexOf('medium') ? tier : 'medium';
  if (order.indexOf(vTier) < order.indexOf(want)) deny(`${id} is tier "${tier}": its validator runs on "${want}" or above. Dispatch ticket-validator-${want} (protocol 6.3.2).`);
  const { model, via } = resolveClaudeAlias(ti.model ?? agentFileModel(ti.subagent_type) ?? '');
  if (model && !order.slice(order.indexOf(want)).some((k) => fits(model, k))) {
    deny(`${id} needs a validator on "${want}" or above, but model "${model}"${via ? ` (via ${via})` : ''} is not listed there in ${tierSource} ("${want}": ${listed(want)}). Dispatch ticket-validator-${want} without a model, or with one listed for "${want}" (protocol 1.2).`);
  }
  process.exit(0);
}

// ---------- worker dispatch ----------
if (tool === 'Agent' || tool === 'Task') {
  const typeMatch = String(ti.subagent_type ?? '').match(WORKER_TYPE);
  if (!typeMatch) process.exit(0);
  const id = (String(ti.prompt ?? '').match(/\b[A-Z]+-\d+\b/g) ?? []).find((m) => byId.has(m));
  if (!id) deny(`Name the ticket in the ${ti.subagent_type} prompt, for example "Ticket: TASK-001." (protocol 6.3.1).`);
  const t = byId.get(id);
  if (!tierModels[t.model]) deny(`${id} has no valid model tier, so it is not groomed. Groom it before dispatch (protocol 3.1).`);
  const problem = tierProblem(t);
  if (problem) deny(`${id}: ${problem}. Fix board.json and render it before dispatch.`);
  if (!['TODO', 'PAUSED', 'IN_PROGRESS'].includes(t.status)) deny(`${id} is ${t.status}. Only TODO or PAUSED tickets can be dispatched (protocol 1.3).`);
  const others = active.filter((x) => x.id !== id);
  if (others.length >= wipLimit) deny(`${others.map((x) => x.id).join(', ')} already IN_PROGRESS (wip_limit ${wipLimit}). Ask the user whether to PAUSE or ABANDON one first (protocol 5.2).`);
  if (ti.isolation === 'worktree') deny('Workers run in the main checkout. Dispatch the worker without isolation: "worktree" (protocol 5.1).');
  const tier = requiredTier(t);
  // A tier agent (ticket-worker-<tier>, written by mcp-setup.mjs) serves its own tier only.
  if (typeMatch[1] && typeMatch[1] !== tier && !inline.has(id)) deny(`${id} is tier "${tier}"; ${ti.subagent_type} serves "${typeMatch[1]}". Dispatch ticket-worker-${tier} (protocol 6.3.1).`);
  const suggest = aliasForTier(tier, tierModels);
  // Without a model, a tier agent runs the model in its agent file.
  const fileModel = typeMatch[1] && !ti.model ? agentFileModel(ti.subagent_type) : null;
  const { model, via } = resolveClaudeAlias(ti.model ?? fileModel ?? '');
  if (!model) deny(`Dispatch ticket-worker with an explicit model${suggest ? `: "${suggest}"` : ''}. ${id} is tier "${tier}" (protocol 6.3.1).`);
  const shown = via ? `"${ti.model ?? ''}" (runs ${model} via ${via})` : `"${model}"`;
  if (!fits(model, tier)) {
    const has = tiersOfModel(model, tierModels);
    const msg =
      `${id} is tier "${tier}", but model ${shown} is ${has.length ? `listed for ${has.join(', ')}` : 'not listed for any tier'} in ${tierSource} ` +
      `("${tier}": ${listed(tier)}). ${suggest ? `Dispatch with model: "${suggest}". ` : `No Claude Code alias resolves to a "${tier}" model here. `}` +
      `The tier rule is not negotiable; only the user may change a ticket's tier or ${TIERS_FILE} (protocol 1.2, 6.3.1).`;
    if (!inline.has(id)) deny(msg);
    allowWithNote(`${msg} Allowed because the user listed ${id} in KANBAN_INLINE; the PROGRESS entry must record it.`);
  }
  if (via) {
    const short = model.split('/').pop().split('.').pop().replace(/[^\w-]/g, '');
    allowWithNote(`${id}: the worker runs ${model} (${via}), listed for "${tier}". Use worker name "${short}-${tier}" and --model "${model}" with ticket.mjs claim.`);
  }
  process.exit(0);
}

// ---------- kanban MCP tools (scripts/kanban/mcp-server.mjs) ----------
// The coordinator server ("kanban") is for the main session on the large tier; the worker servers live in
// the ticket-worker-<tier> agents. The servers enforce the board rules; this checks who calls them.
if (/^mcp__kanban(?:-(?:worker|validator|scout)[\w-]*)?__/.test(tool)) {
  const READ_ONLY = /__(kanban_brief|kanban_show|kanban_context|kanban_protocol|kanban_stats|kanban_review_pack|kanban_verify|kanban_decision_status|kanban_team|kanban_cost)$/;
  if (tool.startsWith('mcp__kanban__')) {
    if (isSub && !READ_ONLY.test(tool)) deny(`${tool} is coordinator work; a subagent never runs it (protocol 1.1, 6.5). Workers use their kanban-worker tools.`);
    if (!isSub && !READ_ONLY.test(tool) && !isCoordinator) deny(notCoordinator());
  } else if (/^mcp__kanban-(validator|scout)/.test(tool)) {
    // The validation is the independent check of the worker's result: only a validator agent writes it.
    if (!isSub) deny(`The ${tool.match(/^mcp__(kanban-\w+)/)[1]} tools belong to the ${tool.includes('validator') ? 'ticket-validator-<tier>' : 'ticket-scout'} agent. Dispatch it ("Validate <ID>." or "Scout <ID>: <question>") instead (protocol 6.3.2, 13.1).`);
  } else if (!isSub && !inline.size) {
    deny('The kanban-worker tools belong to a ticket-worker-<tier> agent. The coordinator dispatches the worker instead of claiming the ticket itself (protocol 6.3.1).');
  }
  process.exit(0);
}

// ---------- shell: board writes and ticket.mjs calls ----------
if (tool === 'Bash' || tool === 'PowerShell') {
  const cmd = String(ti.command ?? '');
  // Heuristic: a shell command that writes into a board file or tiers.json. Reads, and copies that only
  // read them (cp board.json /tmp/x), pass. ticket.mjs and render-board.mjs pass.
  const target = (p) => `["']?[^\\s"']*docs[\\\\/]kanban[\\\\/]${p}`;
  const writesInto = (p) =>
    new RegExp(
      `>{1,2}\\s*${target(p)}` +
        `|\\b(tee|sponge|set-content|add-content|out-file|writefilesync|writefile|appendfilesync|rm|del|remove-item|truncate)\\b.*${target(p)}` +
        `|\\b(sed|perl)\\b.*\\s-[a-z]*i.*${target(p)}` +
        `|\\b(cp|mv|copy|move|copy-item|move-item|rename-item)\\b.*${target(p)}["']?\\s*$`,
      'i',
    );
  const VIA_SCRIPTS = /^\s*node\s+["']?(\.\/)?scripts[\\/]kanban[\\/](ticket|render-board|migrate)\.mjs\b/i;
  for (const seg of cmd.split(/&&|\|\|?|;|\n/)) {
    if (VIA_SCRIPTS.test(seg)) continue;
    if (writesInto('votes[\\\\/]').test(seg) || writesInto('team\\.json').test(seg) || writesInto('proof[\\\\/]').test(seg)) deny(NOT_YOURS);
    if (writesInto('tiers\\.json').test(seg)) deny(`Only the user edits ${TIERS_FILE} (protocol 1.2). Tell the user which model you propose for which tier, and why.`);
    for (const [p, rel] of BOARD_PATHS) if (writesInto(p).test(seg)) deny(handEdit(rel));
  }
  // Signing a vote, or posting one to the web board, is the developer's act.
  if (/\bssh-keygen\b[^\n]*-Y\s+sign\b/i.test(cmd) || /\b(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|fetch)\b[^\n]*\/api\/(vote|tiebreak|proof|settings)\b/i.test(cmd)) deny(NOT_YOURS);
  // Model IDs differ by prefix between tools and gateways ("bedrock/global.openai.gpt-6-luna" vs "gpt-6-luna").
  const same = (a, b) => {
    const [x, y] = [a.toLowerCase(), b.toLowerCase()];
    return x.includes(y) || y.includes(x);
  };
  // The second word is a ticket ID, or the type for "create <type>".
  for (const m of cmd.matchAll(/ticket\.mjs["']?\s+(\w+)\s+["']?([A-Za-z]+(?:-\d+)?)([^;&|\n]*)/g)) {
    const [, sub, id, args] = m;
    const given = args.match(/--model[=\s]+["']?([^"'\s]+)/)?.[1];
    if (given && actorModel && !same(given, actorModel)) {
      deny(`ticket.mjs --model must be the model you run on. The transcript shows ${actorModel}, not ${given}. Run it again with --model "${actorModel}".`);
    }
    // Anyone raises a decision card or reads one; reading a story's proof is open too.
    const reads = (sub === 'decision' && (id.toLowerCase() === 'new' || !/--(apply|blocks|resolve)\b/.test(args))) || (sub === 'proof' && !/--(submit|agent)\b/.test(args)) || (sub === 'worktree' && !/--remove\b/.test(args));
    const coordinatorOnly =
      (!reads && ['create', 'groom', 'edit', 'status', 'review', 'recover', 'state', 'close', 'archive', 'decision', 'design', 'element', 'proof', 'share', 'worktree'].includes(sub)) ||
      (sub === 'note' && (/--type[=\s]+["']?grooming/i.test(args) || /--supersedes\b/.test(args)));
    if (coordinatorOnly && (isSub || !isCoordinator)) deny(isSub ? `${sub} is coordinator work; a subagent never runs it (protocol 1.1, 6.5).` : notCoordinator());
    // Standing exception: the coordinator may run a 1 point chore itself (protocol 6.3.1).
    const ownChore = byId.has(id) && coordinatorMayRun(byId.get(id)) && isCoordinator;
    if (sub === 'claim' && !isSub && !inline.has(id) && !ownChore) {
      deny(`The coordinator never executes a ticket. Dispatch ticket-worker for ${id} (protocol 6.3.1). To run it in this session, the user sets KANBAN_INLINE=${id}.`);
    }
    if (sub === 'handover' && !isSub && !isCoordinator && !inline.has(id)) deny(notCoordinator());
    // A validation is written by a validator, never by the coordinator or a worker (protocol 6.3.2).
    if (sub === 'validation' && !(isSub && subRole === 'validator')) deny(`ticket.mjs validation is the validator's record. Dispatch ticket-validator-<tier> with "Validate ${id}." (protocol 6.3.2).`);
    if (sub === 'checkpoint' && readsOnly) deny('A checkpoint is the worker\'s record of its own ticket.');
  }
  process.exit(0);
}

// ---------- file edits ----------
if (!['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) process.exit(0);
const file = ti.file_path ?? ti.notebook_path;
if (!file) process.exit(0);
const rel = path.relative(root, path.resolve(root, file)).replace(/\\/g, '/');
if (rel.startsWith('../') || path.isAbsolute(rel)) process.exit(0);
const caseFold = process.platform === 'win32' ? 'i' : '';
const is = (re) => new RegExp(re, caseFold).test(rel);

if (is(`^${TIERS_FILE.replace(/\./g, '\\.')}$`)) {
  deny(`Only the user edits ${TIERS_FILE} (protocol 1.2). Tell the user which model you propose for which tier, and why.`);
}

if (is('^docs/kanban/(votes|proof)/') || is('^docs/kanban/team\\.json$')) deny(NOT_YOURS);

const boardFile = BOARD_PATHS.find(([, r]) => is(`^${r.replace(/\./g, '\\.')}${r.endsWith('/') ? '(?!_TEMPLATE\\.md$)' : '$'}`));
if (boardFile) deny(handEdit(boardFile[1]));

// Validators and scouts read and report; they never change a file (protocol 6.3.2, 13.1).
if (readsOnly) deny(`The ${event.agent_type} subagent reads and reports; it changes no file. ${subRole === 'validator' ? 'Findings go into the validation (kanban_validation FAIL); the worker fixes them on REWORK.' : 'Put what you found in your answer; the coordinator grooms or dispatches the change.'}`);
if (!active.length) process.exit(0);
if (isWorker) process.exit(0);
const t = active[0];
if (!isSub && inline.has(t.id)) process.exit(0);
if (!isSub && isCoordinator && coordinatorMayRun(t)) process.exit(0);

// Coordinator paths: docs/kanban/ plus the project's "coordinator_paths" globs. "**" spans directories,
// "*" and "?" stay inside one, and a pattern ending in "/" covers everything below that directory.
const SEGMENT = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' };
const globRe = (g) =>
  new RegExp(
    '^' +
      g
        .replace(/\\/g, '/')
        .replace(/^\.?\//, '')
        .replace(/[.+^${}()|[\]]/g, '\\$&')
        .replace(/\*\*\/|\*\*|\*|\?/g, (m) => SEGMENT[m]) +
      (g.endsWith('/') ? '' : '$'),
    caseFold,
  );
const extra = Array.isArray(board.coordinator_paths) ? board.coordinator_paths : [];
// Project facts and proposed ADRs are coordinator writing too: the findings folder and the ADR folder (protocol 6.7, 10.4).
const facts = [board.knowledge?.dir ?? 'docs/findings', adrConfig(board).dir].filter((d) => typeof d === 'string' && d.trim()).map((d) => `${d.replace(/\\/g, '/').replace(/\/$/, '')}/`);
const allowed = ['docs/kanban/', ...facts, ...extra].filter((g) => typeof g === 'string' && g.trim());
if (allowed.some((g) => globRe(g).test(rel))) process.exit(0);

const alias = aliasForTier(requiredTier(t), tierModels);
deny(
  `${t.id} is IN_PROGRESS (assignee ${t.assignee ?? 'none'}). Ticket work belongs to its worker on the ticket's tier, not to ${isSub ? `the ${event.agent_type} subagent` : 'the coordinator'}. ` +
    `Dispatch ticket-worker${alias ? ` with model: "${alias}"` : ''} and let it finish, or, if its worker died, recover the claim (protocol 5.3, 6.3.1). ` +
    'While a ticket is active the coordinator edits only docs/kanban/ and the "coordinator_paths" globs in board.json; ' +
    `add a path there only with the user's agreement. To work the ticket in this session, the user sets KANBAN_INLINE=${t.id}.`,
);
