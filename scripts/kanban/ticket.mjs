#!/usr/bin/env node
// Every board change, the same way for every agent, provider, and model. Agents call this instead of
// editing board.json, BOARD.md, design.json, or handover notes by hand (protocol 6.1).
//
// Worker:
//   node scripts/kanban/ticket.mjs context  <ID> [--max-chars <n> | --budget <tokens>]
//   node scripts/kanban/ticket.mjs claim    <ID> --worker <name> --model <model-id> [--out-of-order <reason>] [--worktree]
//   node scripts/kanban/ticket.mjs renew    <ID>                                  extends the claim's lease (shared state)
//   node scripts/kanban/ticket.mjs verify   <ID> [--timeout <seconds>] [--tail <lines>]
//   node scripts/kanban/ticket.mjs checkpoint <ID> [--worker <name>] --json <file|-> | --body <file|-> | --text <md>   before a compaction
//   node scripts/kanban/ticket.mjs handover <ID> --status REVIEW|PAUSED|BLOCKED|ABANDONED [--reason <text>] --body <file|-> | --text <md> | --json <file|->
// Validator (--model listed for the ticket's tier, at least "medium"):
//   node scripts/kanban/ticket.mjs validation <ID> --outcome PASS|FAIL --agent <name> --model <model-id> --json <file|-> | --body <file|-> | --text <md>
// Coordinator (--model must be listed for "large"):
//   node scripts/kanban/ticket.mjs create   <TYPE|ID> --title <text> [--parent <ID>] [--points <n>] [--order <n>] [--description <text>] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs groom    <ID> [--points <n>] [--order <n>] [--file <path>]... [--symbol <name>]... [--entry-point <path>]... [--query <q>]...
//                                           [--acceptance <text>]... [--verify-cmd <cmd>] [--requires <ID>]... [--handover <ID>]...
//                                           [--design-ref <D-ID>]... | [--design-na <reason>] [--adr <ADR-ID>]... [--design-reviewed <text>]
//                                           [--json <file|->] [--body <file|-> | --text <md>] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs edit     <ID> --set <field>=<value>... | --json <file|->  --reason <text> --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs status   <ID> --to BACKLOG|TODO|ABANDONED [--reason <text>] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs note     <ID> --type GROOMING [--supersedes [<NOTE-ID>#]<n>]... [--link <ID>|children]... --agent <name> --model <model-id> --body <file|-> | --text <md>
//   node scripts/kanban/ticket.mjs note     <ID> --type GROOMING --edit <n> --body <file|-> | --text <md> [--reason <text>] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs note     <ID> --type GROOMING --delete <n> --reason <text> --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs state    <EPIC|STORY> --agent <name> --model <model-id> --body <file|-> | --text <md>
//   node scripts/kanban/ticket.mjs review-pack <ID> [--base <git-ref>]
//   node scripts/kanban/ticket.mjs review   <ID> --outcome DONE|REWORK [--reason acceptance|design|tests|scope|quality|other] --reviewer <name> --model <model-id> --body <file|-> | --text <md>
//   node scripts/kanban/ticket.mjs close    <EPIC|STORY> --agent <name> --model <model-id> --body <file|-> | --text <md>
//   node scripts/kanban/ticket.mjs archive  <STORY|ID|all> --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs recover  <ID> --coordinator <name> --model <model-id>
//   node scripts/kanban/ticket.mjs decision <DEC-ID> --apply --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs decision <DEC-ID> --blocks <ID>... --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs decision <DEC-ID> --resolve <the user's answer> ...   (only a board without docs/kanban/team.json)
//   node scripts/kanban/ticket.mjs proof    <STORY> --submit --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs design   <path|all> [--remove] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs element  new|<D-ID> [--title <text>] [--source <path>] [--state planned|built|deferred|deviated] [--adr <ADR-ID>]
//                                           [--note <text>] [--ticket <ID>]... [--json <file|->] --agent <name> --model <model-id>
// Anyone:
//   node scripts/kanban/ticket.mjs note     <TARGET-ID> --type FLAG --from <SOURCE-ID> --agent <name> [--model <model-id>] --summary <text> [--link <ID>|children]... --body <file|-> | --text <md>
//   node scripts/kanban/ticket.mjs finding  <file> --summary <one line> [--paths <glob>]... --agent <name>
//   node scripts/kanban/ticket.mjs decision new --question <text> [--option "<label> :: <analysis>"]... --blocks <ID>... [--voter <developer>]... --agent <name> [--model <model-id>]
//   node scripts/kanban/ticket.mjs decision new --kind adr --adr <ADR-ID> | --kind design --path <file> | --kind tier --ticket <ID> --tier small|medium|large|none | --kind tier --tiers
//                                           [--blocks <ID>...] --agent <name> [--model <model-id>]
//   node scripts/kanban/ticket.mjs decision <DEC-ID>          the card: options, votes, and whether it passed
//   node scripts/kanban/ticket.mjs proof    <STORY>           the story's proof run and its approvals (with --agent and --model, the
//                                                             coordinator also records requested changes as tasks)
//   node scripts/kanban/ticket.mjs show     <ID>
//   node scripts/kanban/ticket.mjs team                                           everyone's claims, locks, worktrees (shared state)
//   node scripts/kanban/ticket.mjs lock     <name> --for <ID> [--hours <n>] --agent <name>   an environment lock (shared state)
//   node scripts/kanban/ticket.mjs unlock   <name> [--force] --agent <name>
// Coordinator, once per board:
//   node scripts/kanban/ticket.mjs share    init [--remote <name> | --local] [--lease-hours <n>] [--worktrees] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs worktree <ID> [--remove] --agent <name> --model <model-id>
//   node scripts/kanban/ticket.mjs stats    [--days <n>] [--json]
//   node scripts/kanban/ticket.mjs cost     [--days <n>] [--top <n>] [--transcripts <dir>] [--json]   what the AI work cost
//
// --body - and --json - read from stdin. Flags shown with "..." repeat; a repeated list replaces the old one.
// --terse (any command) prints only the result line and what needs attention: the output agents and the
// MCP server (scripts/kanban/mcp-server.mjs) use, so a board command costs a few tokens, not a page.
//
// verify runs the ticket's verify_cmd, keeps the full log in .kanban/logs/, and prints PASS or FAIL with the
// failing lines; handover --json REVIEW needs a PASS recorded after the claim. review-pack prints what a
// reviewer needs in one output: acceptance, the worker's handover, the last verify, the files changed (and
// those outside the ticket's context.files), open flags, the validation. handover --json takes the handover as
// fields and writes the canonical PROGRESS entry (see docs/kanban/handovers/_TEMPLATE.md for the fields).
// checkpoint appends a CHECKPOINT entry (done, left, next, files) to an IN_PROGRESS ticket without changing it:
// what a worker keeps on the board before its conversation is compacted (protocol 13.2). validation appends a
// VALIDATION entry to a REVIEW ticket: a validator reran verify after the handover and checked each acceptance
// item, the design, scope, and flags (protocol 6.3.2). review --outcome DONE needs a VALIDATION PASS after the
// last handover when board.json "review" requires one (default: from 2 points).
// create picks the next free number for TYPE (task, story, epic, chore, bug) in the width the board uses,
// or takes a full ID and refuses one that is used, on the board or in the archive. groom sets the grooming
// fields and the tier the standing rule requires, and moves a BACKLOG ticket to TODO once the Definition of
// Groomed passes. edit changes any field that is not state; --set values are JSON when they parse, else text.
// GROOMING entries are numbered 1..n in file order for --edit/--delete; every entry is numbered 1..n for
// --supersedes (show lists both). An edit or delete appends an AMEND entry that keeps the old text; a
// superseded entry stays in the note, marked (SUPERSEDED).
//
// context prints everything a worker must read for a ticket in one bounded output: the record, what waits on
// the user, its design elements, the knowledge index, the epic and story STATE blocks, the live entries of its
// notes, and the last PROGRESS entry of each "requires" ticket. state rewrites the STATE block of an epic or
// story note, the one part of a note that is not append-only. close closes an epic or a story that has
// children, once every child is closed; their status and points are derived from the children. archive moves
// the closed children of a DONE story to docs/kanban/board-archive.json and their notes to handovers/archive/.
//
// Every write stamps the ticket: updated_at, last_actor { name, role, model, tier }, and created_at on
// create. claim, handover, review, and recover keep the claims history and the velocity fields (started_at,
// done_at, done_by, done_by_model, rework_count). Times come from the machine clock in ISO 8601 UTC. Every
// write runs render-board.mjs afterwards; if the board does not validate, every file this command changed is
// restored and the command fails. It records a hash of each file it wrote in docs/kanban/.script-writes.json,
// which the git pre-commit check compares with the staged files.
//
// Decision cards (protocol 11): what waits on the developers. Anyone raises a card (agents with kanban_ask);
// only developers vote, on the web board, and a vote is a file signed with their key (docs/kanban/votes/).
// A card passes by the one developer's vote, by consensus, by majority after the deadline, or by the product
// owner's tie-break (scripts/kanban/vote-lib.mjs). decision --apply makes a passed card's change, and is the
// only way the board accepts an ADR, takes a changed design source, or sets a tier_override: adr, design and
// tier cards. proof --submit runs a story's proof_cmd (scripts/kanban/proof.mjs); the developers approve the
// result on the web board, and close refuses the story until they did.
//
// Shared state (protocol 12): after share init, claims, leases, environment locks, and new IDs are agreed on
// the kanban/state branch (scripts/kanban/state-lib.mjs) before the local board changes, so two developers
// never claim the same ticket, overlapping files, or the same number. A claim's lease renews with each verify;
// an expired one shows in the brief and recover frees it. With "worktrees" (or claim --worktree) a claim makes a
// git worktree on feature/<ID>-<slug> and claims there; later commands on that ticket run in the worktree.
//
// Tier checks (protocol 1.2, 6.3.1). --model is the model ID the agent runs on, as its tool reports it.
// - claim: the model must be listed for the ticket's tier in docs/kanban/tiers.json, unless the user listed
//   the ticket in KANBAN_INLINE (comma-separated IDs), or the ticket is a 1 point chore and the model is
//   listed for "large" (the coordinator may run it itself).
// - Coordinator commands: the model must be listed for the "large" tier.
// KANBAN_DELEGATE=off (set by the user) skips the tier checks. This command writes "tier_override" only from
// a tier card the developers passed, and never writes tiers.json.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARCHIVE_FILE, ARCHIVE_NOTE_DIR, BOARD_FILE, CLOSED, DESIGN_FILE, DIGEST_MAX_LINES, FIB, GROUPS, HANDOVER_DIR, KNOWLEDGE_FILE, STUB_FIELDS, deriveContainers, digestLines,
  contentHash, findTicket, formatHeader, groomingProblems, hasLabel, isContainer, labelValue, liveTickets, loadArchive, loadBoard, nowIso, parseNote, readNote, recordScriptWrites, reviewConfig, stamp,
  stateProblems, tickets, toIso, velocity, withState,
} from './board-lib.mjs';
import { DESIGN_STATES, adrConfig, adrInfo, adrsOf, anchorOn, fileHash, isBuilt, loadLedger, refsOf, sourceDrift, ticketsByElement } from './design-lib.mjs';
import { TIERS, TIERS_FILE, coordinatorMayRun, loadTierModels, modelFitsTier, requiredTier, tiersOfModel } from './tier-policy.mjs';
import { costConfig, kTok, money, recentTranscripts, scanAll, transcriptsDir } from './cost-lib.mjs';
import { STATE_DEFAULTS, StateError, claimProblem, developerId, leaseUntil, live, nextNumber, openStore, sharedConfig, teamLines } from './state-lib.mjs';
import { HOW, KINDS, TEAM_FILE, loadProof, loadTeam, optionsOf, proofCard, proofFile, proofSummary, proofTally, readVotes, settings, summary, tally } from './vote-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
// --terse is accepted by every command, anywhere on the line.
const terse = process.argv.includes('--terse');
const argv = process.argv.slice(2).filter((a) => a !== '--terse');
const cmd = argv[0];
// Commands that take no ID.
const NO_ID = ['stats', 'team', 'cost'];
const id = NO_ID.includes(cmd) ? cmd : argv[1];
const rest = argv.slice(NO_ID.includes(cmd) ? 1 : 2);

// Undo steps for a refused command, such as a shared claim already pushed (run before the process exits).
const onFail = [];
const fail = (msg) => {
  for (const undo of onFail.splice(0).reverse()) {
    try {
      undo();
    } catch {}
  }
  console.error(`ticket.mjs: ${msg}`);
  process.exit(1);
};

const ACTOR = ['agent', 'model'];
const ENTRY = ['body', 'text'];
const FLAGS = {
  claim: ['worker', 'model', 'out-of-order', 'worktree'],
  renew: [],
  team: [],
  lock: ['for', 'hours', 'agent', 'model'],
  unlock: ['force', 'agent', 'model'],
  share: ['remote', 'local', 'lease-hours', 'worktrees', ...ACTOR],
  worktree: ['remove', ...ACTOR],
  handover: ['status', 'reason', 'worker', 'json', ...ENTRY],
  checkpoint: ['worker', 'json', ...ENTRY],
  validation: ['outcome', 'json', ...ENTRY, ...ACTOR],
  note: ['type', 'agent', 'model', 'from', 'summary', 'edit', 'delete', 'reason', 'supersedes', 'link', ...ENTRY],
  review: ['outcome', 'reason', 'reviewer', 'model', ...ENTRY],
  'review-pack': ['base'],
  verify: ['timeout', 'tail'],
  recover: ['coordinator', 'model'],
  create: ['title', 'parent', 'points', 'order', 'description', ...ACTOR],
  groom: ['points', 'order', 'file', 'symbol', 'entry-point', 'query', 'acceptance', 'verify-cmd', 'proof-cmd', 'requires', 'handover', 'design-ref', 'design-na', 'adr', 'design-reviewed', 'json', ...ENTRY, ...ACTOR],
  edit: ['set', 'json', 'reason', ...ACTOR],
  status: ['to', 'reason', ...ACTOR],
  state: [...ENTRY, ...ACTOR],
  close: [...ENTRY, ...ACTOR],
  archive: [...ACTOR],
  decision: ['question', 'blocks', 'adr', 'resolve', 'kind', 'option', 'voter', 'ticket', 'tier', 'path', 'tiers', 'apply', ...ACTOR],
  proof: ['submit', ...ACTOR],
  design: ['remove', ...ACTOR],
  element: ['title', 'source', 'state', 'adr', 'note', 'ticket', 'json', ...ACTOR],
  finding: ['summary', 'paths', 'agent', 'model'],
  context: ['max-chars', 'budget'],
  stats: ['days', 'json'],
  cost: ['days', 'top', 'transcripts', 'json'],
  show: [],
};
const LISTS = new Set(['file', 'symbol', 'entry-point', 'query', 'acceptance', 'requires', 'handover', 'set', 'supersedes', 'link', 'design-ref', 'adr', 'blocks', 'ticket', 'paths', 'option', 'voter']);
// Why a ticket went back to TODO (review --outcome REWORK --reason). ticket.mjs stats counts them.
const REWORK_REASONS = ['acceptance', 'design', 'tests', 'scope', 'quality', 'other'];
// Local, never committed: verify logs and results, MCP usage (installer adds it to .gitignore).
const LOCAL_DIR = '.kanban';
// Flags without a value, per command.
const BOOLS = { design: ['remove'], stats: ['json'], cost: ['json'], decision: ['apply', 'tiers'], proof: ['submit'], claim: ['worktree'], unlock: ['force'], share: ['local', 'worktrees'], worktree: ['remove'] };
// "decision ... --adr" names one ADR and "--ticket" one ticket; "groom ... --adr" a list.
const isList = (flag) => LISTS.has(flag) && !(cmd === 'decision' && ['adr', 'ticket'].includes(flag)) && !(cmd === 'element' && flag === 'adr');
if (!FLAGS[cmd] || !id || id.startsWith('--')) {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
  console.log(lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(cmd === undefined || cmd === 'help' || cmd === '--help' ? 0 : 1);
}

// --key value or --key=value. List flags collect every value.
const opts = {};
for (let i = 0; i < rest.length; i++) {
  const m = rest[i].match(/^--([a-z-]+)(?:=(.*))?$/s);
  if (!m) fail(`unexpected argument "${rest[i]}"`);
  if (!FLAGS[cmd].includes(m[1])) fail(`${cmd} does not take --${m[1]}`);
  if (BOOLS[cmd]?.includes(m[1])) {
    opts[m[1]] = true;
    continue;
  }
  const value = m[2] ?? rest[++i];
  if (value === undefined) fail(`--${m[1]} needs a value`);
  if (isList(m[1])) (opts[m[1]] ??= []).push(value);
  else opts[m[1]] = value;
}
const need = (...keys) => keys.forEach((k) => opts[k] || fail(`${cmd} needs --${k}`));

const rel = (f) => path.relative(root, f).replace(/\\/g, '/');
const boardPath = path.join(root, BOARD_FILE);
const archivePath = path.join(root, ARCHIVE_FILE);
const ledgerPath = path.join(root, DESIGN_FILE);
const knowledgePath = path.join(root, KNOWLEDGE_FILE);
const noteDir = path.join(root, HANDOVER_DIR);
const notePath = (tid) => path.join(noteDir, `${tid}.md`);
const archivedNotePath = (tid) => path.join(root, ARCHIVE_NOTE_DIR, `${tid}.md`);
const flagIndex = path.join(noteDir, 'HANDOVERS.md');
// codegraph_queries are required only when the repository has a CodeGraph index (as in render-board.mjs).
const hasIndex = fs.existsSync(path.join(root, '.codegraph', 'codegraph.db'));

let board;
let archive;
try {
  board = loadBoard(root);
  archive = loadArchive(root);
} catch (e) {
  fail(`cannot read ${BOARD_FILE} or ${ARCHIVE_FILE}: ${e.message}`);
}
const tierModels = loadTierModels(root);
if (tierModels.problem) fail(`${TIERS_FILE}: ${tierModels.problem}. Ask the user to fix it.`);
// The developers who vote (protocol 11.1). Without team.json the board has no votes: decisions are resolved
// with --resolve, as before 0.11.
const team = loadTeam(root);
if (team.problem && ['decision', 'proof', 'close'].includes(cmd)) fail(`${TEAM_FILE}: ${team.problem}. Ask the developers to fix it.`);
// The shared board state (protocol 12), when board.json "shared" is set (ticket.mjs share init).
const shared = sharedConfig(board);
const store = shared ? openStore(root, shared) : null;
const me = shared ? developerId(root, team) : null;
const inWorktree = process.env.KANBAN_IN_WORKTREE === '1';
// A store write; a refusal or an unreachable remote ends the command.
function tx(mutate, message) {
  try {
    return store.transact(mutate, message);
  } catch (e) {
    if (e instanceof StateError) fail(e.message);
    throw e;
  }
}
const samePath = (a, b) => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
// A ticket worked in a git worktree: its commands run there, on that checkout's board and notes.
if (store && !inWorktree && ['context', 'show', 'verify', 'checkpoint', 'handover', 'validation', 'review-pack', 'review', 'renew', 'claim', 'recover'].includes(cmd)) {
  const w = store.snapshot().worktrees[String(id).toUpperCase()];
  if (w && !samePath(w.path, root)) {
    if (!fs.existsSync(path.join(w.path, 'scripts', 'kanban', 'ticket.mjs'))) fail(`${w.ticket} is worked in ${w.path} (${w.branch}), which is gone. Remove the record with: ticket.mjs worktree ${w.ticket} --remove ...`);
    const r = spawnSync(process.execPath, [path.join(w.path, 'scripts', 'kanban', 'ticket.mjs'), ...process.argv.slice(2)], { cwd: w.path, stdio: 'inherit', env: { ...process.env, KANBAN_IN_WORKTREE: '1' } });
    process.exit(r.status ?? 1);
  }
}
const checksOff = process.env.KANBAN_DELEGATE === 'off';
const inline = (process.env.KANBAN_INLINE ?? '').split(',').map((s) => s.trim()).includes(id);
const listed = (want) => tierModels.models[want].join(', ');
const fitsTier = (model, want) => modelFitsTier(model, want, tierModels.models);
// The tier an actor works on: the one it acts for when its model is listed there, else the first it is listed for.
const actorTier = (model, want) => (fitsTier(model, want) ? want : (tiersOfModel(model, tierModels.models)[0] ?? null));
const typedOf = (x) => tickets(board).find((y) => y.id === x.id);
const containerNow = (x) => isContainer(typedOf(x), tickets(board));
const kidsOf = (tid) => tickets(board).filter((x) => x.parent === tid);

// Design anchor and ADRs (protocol 10).
const ledger = loadLedger(root);
const elementsById = new Map(ledger.elements.filter((e) => e?.id).map((e) => [e.id, e]));
const adr = adrConfig(board);
const knowledgeDir = String(board.knowledge?.dir ?? 'docs/findings').replace(/\\/g, '/').replace(/\/$/, '');

function requireTier(model, want, role) {
  if (checksOff || fitsTier(model, want)) return;
  const has = tiersOfModel(model, tierModels.models);
  fail(
    `${role} needs a model listed for tier "${want}" in ${tierModels.source} (${listed(want)}); "${model}" is ${has.length ? `listed for ${has.join(', ')}` : 'not listed'}. ` +
      'Only the user changes tiers.json, a ticket tier, or approves a mismatch (protocol 1.2, 6.3.1).',
  );
}
// Coordinator commands: --agent and --model, on a model listed for "large". Returns the actor for stamp().
function coordinator(what, name = opts.agent) {
  need('model');
  if (!name) fail(`${cmd} needs --agent`);
  requireTier(opts.model, 'large', what);
  return { name, role: 'coordinator', model: opts.model, tier: actorTier(opts.model, 'large') };
}

const hasBody = () => opts.text !== undefined || opts.body !== undefined;
const readInput = (src) => (src === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(src), 'utf8'));
let bodyText;
const body = () => {
  if (bodyText !== undefined) return bodyText;
  if (opts.text !== undefined) return (bodyText = opts.text);
  need('body');
  return (bodyText = readInput(opts.body));
};
function readJson(src, { array = false } = {}) {
  if (src === '-' && opts.body === '-') fail('--json - and --body - cannot both read stdin.');
  try {
    const obj = JSON.parse(readInput(src));
    if (!obj || typeof obj !== 'object' || (Array.isArray(obj) && !array)) throw new Error(array ? 'needs a JSON object or a list of objects' : 'needs a JSON object of fields');
    return obj;
  } catch (e) {
    fail(`--json ${src}: ${e.message}`);
  }
}
const points = (v) => {
  const n = Number(v);
  if (!FIB.includes(n)) fail(`points must be one of ${FIB.join(', ')}, not "${v}".`);
  return n;
};

// Writes are collected, applied together, then validated by render-board.mjs; on failure they are undone.
// A null text removes the file.
const writes = new Map();
const original = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const current = (f) => (writes.has(f) ? writes.get(f) : original(f));
const eol = (text) => (/\r\n/.test(text ?? '') ? '\r\n' : '\n');
const put = (f, text) => writes.set(f, text);
const json = (obj, before) => (JSON.stringify(obj, null, 2) + '\n').replace(/\n/g, eol(before));
const saveBoard = () => {
  // A container's points and status follow its children (protocol 4.1).
  deriveContainers(board);
  put(boardPath, json(board, original(boardPath)));
};
const saveLedger = () => put(ledgerPath, json({ elements: ledger.elements }, original(ledgerPath)));

const skeleton = (tid) => `# Handover Notes: ${tid} ${findTicket(board, tid)?.title ?? ''}`.trimEnd() + '\n\n<!-- Written only by scripts/kanban/ticket.mjs. STATE is rewritable; entries are append-only. See docs/kanban/protocol.md section 6. -->\n';

function appendEntry(tid, header, text) {
  const f = notePath(tid);
  const rec = findTicket(board, tid);
  const before = current(f) ?? skeleton(tid);
  const nl = eol(before);
  const entry = `${header}\n\n${text.trim()}\n`.replace(/\r?\n/g, nl);
  put(f, before.replace(/\s*$/, '') + `${nl}${nl}---${nl}${nl}` + entry);
  if (rec && !(rec.handovers ?? []).includes(tid)) rec.handovers = [...(rec.handovers ?? []), tid];
}

function dropFlagRows(tid) {
  if (current(flagIndex) === null) return;
  const rowRe = new RegExp(`^\\|\\s*\`?${tid}\`?\\s*\\|`);
  const text = current(flagIndex);
  const next = text.split(/(?<=\n)/).filter((l) => !rowRe.test(l)).join('');
  if (next !== text) put(flagIndex, next);
}

function commit(summary) {
  const backups = new Map([...writes.keys()].map((f) => [f, original(f)]));
  for (const [f, text] of writes) {
    if (text === null) {
      fs.rmSync(f, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  const r = spawnSync(process.execPath, [path.join(here, 'render-board.mjs'), '--from-ticket'], { encoding: 'utf8' });
  if (r.status !== 0) {
    for (const [f, text] of backups) text === null ? fs.rmSync(f, { force: true }) : fs.writeFileSync(f, text);
    process.stderr.write(r.stderr || r.stdout);
    fail('the board did not validate, so nothing was changed.');
  }
  recordScriptWrites(root, Object.fromEntries([...writes].map(([f, text]) => [rel(f), text])));
  if (terse) {
    // The result line, then only what needs attention: the brief lines, and how many warnings there are.
    console.log(summary);
    const brief = r.stdout.split(/\r?\n/).filter((l) => l.trim() && !/^BOARD\.md written:/.test(l));
    if (brief.length) console.log(brief.join('\n'));
    const warns = r.stderr.split(/\r?\n/).filter((l) => /^warning:/.test(l)).length;
    if (warns) console.log(`${warns} board warning${warns === 1 ? '' : 's'}; see: node scripts/kanban/render-board.mjs --check`);
    return;
  }
  process.stderr.write(r.stderr);
  console.log(summary);
  console.log(r.stdout.trim());
}

// ---------- local results: verify logs (never committed) ----------
const verifyRecord = (tid) => path.join(root, LOCAL_DIR, 'verify', `${tid}.json`);
function readVerify(tid) {
  try {
    return JSON.parse(fs.readFileSync(verifyRecord(tid), 'utf8'));
  } catch {
    return null;
  }
}
// The worker's last REVIEW handover of a ticket, and the last VALIDATION entry written after it (protocol 6.3.2).
function reviewRound(tid) {
  const entries = parseNote(current(notePath(tid)) ?? readNote(root, tid) ?? '').entries.filter((e) => !e.mark && e.date);
  const handover = entries.filter((e) => e.type === 'PROGRESS' && e.status === 'REVIEW').at(-1) ?? null;
  const validation = handover ? entries.filter((e) => e.n > handover.n && e.type === 'VALIDATION').at(-1) ?? null : null;
  return { handover, validation };
}
// The text under "**<label>**" (or "### <label>") up to the next section label, or null.
function sectionText(text, label) {
  const lines = String(text ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^\\s*(?:#{3,6}\\s*|\\*\\*)${label}\\b`, 'i').test(l));
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && /^\s*(?:#{3,6}\s*|\*\*)[A-Z][^*]*\*\*\s*$|^\s*#{3,6}\s/.test(l));
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n').trim() || null;
}
// Repository paths and globs: "src/a.js", "src/" or "src" (everything below), "src/**/*.ts".
const pathRe = (g) =>
  new RegExp(
    '^' +
      g.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/$/, '').replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m]) +
      '(?:/.*)?$',
    process.platform === 'win32' ? 'i' : '',
  );
const cap = (text, n) => (text.length > n ? `${text.slice(0, n)}\n\n*Cut at ${n} characters.*` : text);

// ---------- design gates (protocol 10) ----------
const designOn = () => anchorOn(board);
// Why a ticket cannot start or close because of an ADR, a pending decision, or a changed design file.
function userGates(t) {
  const out = [];
  // A decision that blocks a story or an epic blocks every ticket under it.
  const line = [t.id];
  for (let p = findTicket(board, t.parent ?? ''); p && !line.includes(p.id); p = findTicket(board, p.parent ?? '')) line.push(p.id);
  for (const d of board.decisions_pending ?? []) {
    const hit = line.find((x) => (d.blocks ?? []).includes(x));
    if (!hit) continue;
    const via = hit === t.id ? '' : ` (it blocks ${hit})`;
    if (!team.exists) out.push(`decision ${d.id} waits on the user${via}: ${d.question}`);
    else out.push(`decision ${d.id} waits on the developers' vote${via}: ${d.question}. It is ${summary(d, tally(d, readVotes(root, d.id, team, { verify: false }), team))}; once it passed, the coordinator runs: ticket.mjs decision ${d.id} --apply`);
  }
  if (!adr.problem) {
    for (const a of adrsOf(t, elementsById).map((x) => adrInfo(root, adr, x))) {
      if (!a.file) out.push(`ADR ${a.id} has no file in ${adr.dir}/`);
      else if (!a.accepted) out.push(`${a.file} is "${a.status ?? 'no status'}", not accepted. Only the user accepts an ADR (protocol 10.4)`);
    }
  }
  if (t.design?.pending) out.push(`it has no design link yet (the design anchor was turned on after it was groomed); the coordinator runs groom ${t.id} --design-ref <D-ID> or --design-na "<reason>"`);
  if (t.design?.stale) out.push(`design source ${t.design.stale.source} changed at ${t.design.stale.at}; the coordinator regrooms the ticket, then runs groom ${t.id} --design-reviewed "<text>"`);
  const changed = new Set(sourceDrift(root, board).map((d) => d.path));
  for (const r of refsOf(t)) if (changed.has(elementsById.get(r)?.source)) out.push(`design source ${elementsById.get(r).source} (element ${r}) changed since its hash was recorded; the coordinator runs: ticket.mjs design ${elementsById.get(r).source}`);
  return out;
}
// A review or close body needs a "Knowledge" line: the findings written, or "none" (protocol 6.7).
function knowledgeLine(text, what) {
  const value = labelValue(text, 'Knowledge');
  if (!value) fail(`${what} needs a "Knowledge:" line: the findings files written for it, or "Knowledge: none" (protocol 6.7).`);
  if (/^none\b/i.test(value.replace(/[*_`]/g, ''))) return;
  const names = value.match(/[\w./-]+\.md\b/g) ?? [];
  if (!names.length) fail(`"Knowledge: ${value}" names no finding. Name the .md files in ${knowledgeDir}/, or write "Knowledge: none".`);
  const index = current(knowledgePath) ?? '';
  for (const n of names) if (!index.includes(path.posix.basename(n))) fail(`"Knowledge" names ${n}, which is not in ${KNOWLEDGE_FILE}. Index it with: ticket.mjs finding <file> --summary "<one line>" --agent <name>`);
}
// Closing a story needs its epic's STATE block refreshed since the story before it closed (protocol 6.2.1).
function epicStateGate(t, typed) {
  const epic = typed.type === 'story' && t.parent ? typedOf(findTicket(board, t.parent) ?? {}) : null;
  if (!epic || epic.type !== 'epic') return;
  const at = toIso(parseNote(current(notePath(epic.id)) ?? '').state?.date);
  const prev = tickets(board).filter((x) => x.type === 'story' && x.parent === epic.id && x.id !== t.id && x.status === 'DONE' && x.done_at).map((x) => x.done_at).sort().at(-1);
  const how = `Rewrite it with: ticket.mjs state ${epic.id} --agent <name> --model <model-id> --body <file|->`;
  if (!at) fail(`${epic.id} has no STATE block. A story closes only after its epic's STATE says what is true now (protocol 6.2.1). ${how}`);
  if (prev && at <= prev) fail(`${epic.id} STATE is from ${at}, before the last story under it closed (${prev}). Refresh it before ${t.id} closes (protocol 6.2.1). ${how}`);
}
// Elements whose every ticket is now closed become "built".
function markBuilt() {
  if (!ledger.elements.length) return;
  const byElement = ticketsByElement(tickets(board));
  let changed = false;
  for (const e of ledger.elements) {
    if (e.state === 'planned' && isBuilt((byElement.get(e.id) ?? []).filter((x) => x.status !== 'ABANDONED'))) {
      e.state = 'built';
      changed = true;
    }
  }
  if (changed) saveLedger();
}
// Marks an entry "(SUPERSEDED)" and says what replaced it. ref: "[<NOTE-ID>#]<n>", n as show lists it.
function supersede(ref, byHeader, ownId) {
  const m = String(ref).match(/^(?:([A-Za-z]+-\d+)#)?(\d+)$/);
  if (!m) fail(`--supersedes takes <n> or <NOTE-ID>#<n>, not "${ref}". Run show <ID> to list the entries.`);
  const target = (m[1] ?? ownId).toUpperCase();
  const text = current(notePath(target));
  const e = text === null ? null : parseNote(text).entries[Number(m[2]) - 1];
  if (!e) fail(`handovers/${target}.md has no entry ${m[2]}. Run show ${target} to list the entries.`);
  if (e.mark) fail(`entry ${m[2]} of ${target} is already ${e.mark.toLowerCase()}.`);
  if (!['GROOMING', 'FLAG'].includes(e.type)) fail(`entry ${m[2]} of ${target} is a ${e.type} entry. Only GROOMING and FLAG entries are superseded; PROGRESS, REVIEW, and AMEND entries are history.`);
  const nl = eol(text);
  const header = e.header.replace(/^##\s*([A-Za-z]+)/, '## $1 (SUPERSEDED)');
  const lines = parseNote(text).lines;
  const marked = `${header}${nl}${nl}> Superseded by the entry \`${byHeader.replace(/^##\s*/, '')}\` in handovers/${ownId}.md. Kept for the record; do not act on it.${nl}`;
  put(notePath(target), [...lines.slice(0, e.start), marked, ...lines.slice(e.start + 1)].join(''));
  return `${target}#${m[2]}`;
}
// --link: lists this note in the "handovers" of other tickets, so their workers read it.
function linkNote(noteId) {
  const linked = [];
  for (const target of opts.link ?? []) {
    const list = target.toLowerCase() === 'children' ? tickets(board).filter((x) => x.parent === noteId || findTicket(board, x.parent ?? '')?.parent === noteId).map((x) => x.id) : [target];
    for (const tid of list) {
      const rec = findTicket(board, tid);
      if (!rec) fail(`--link ${tid} is not on the board.`);
      if (rec.archived || CLOSED.includes(rec.status) || (rec.handovers ?? []).includes(noteId)) continue;
      rec.handovers = [...(rec.handovers ?? []), noteId];
      linked.push(tid);
    }
  }
  return linked.length ? ` Listed in the handovers of ${linked.join(', ')}.` : '';
}

// Moves closed tickets off the board: the record to the archive file, a stub stays; the note to handovers/archive/.
function moveToArchive(targets) {
  for (const x of targets) {
    const group = Object.keys(GROUPS).find((g) => (board[g] ?? []).some((r) => r.id === x.id));
    const at = board[group].findIndex((r) => r.id === x.id);
    const rec = board[group][at];
    (archive[group] ??= []).push({ ...rec, archived_at: nowIso() });
    board[group][at] = { ...Object.fromEntries(STUB_FIELDS.filter((k) => rec[k] !== undefined).map((k) => [k, rec[k]])), archived: true };
    const note = current(notePath(x.id));
    if (note !== null) {
      put(archivedNotePath(x.id), note);
      put(notePath(x.id), null);
    }
    dropFlagRows(x.id);
  }
  put(archivePath, json(archive, original(archivePath)));
}

// ---------- commands without a ticket ----------
// archive all: every closed ticket that can leave the board. A DONE story's closed children go when its STATE
// has a Digest; closed tickets without a story parent go as they are. Stories without a Digest are listed.
if (cmd === 'archive' && id.toLowerCase() === 'all') {
  coordinator('Archiving');
  const all = tickets(board);
  const targets = [];
  const noDigest = [];
  for (const s of all.filter((x) => x.type === 'story' && x.status === 'DONE' && !x.archived && isContainer(x, all))) {
    const kids = all.filter((x) => x.parent === s.id && CLOSED.includes(x.status) && !x.archived && !isContainer(x, all));
    if (!kids.length) continue;
    const digest = digestLines(parseNote(current(notePath(s.id)) ?? '').state?.body ?? '');
    if (!digest?.length || digest.length > DIGEST_MAX_LINES) noDigest.push(s.id);
    else targets.push(...kids);
  }
  const storyParent = (x) => all.find((p) => p.id === x.parent)?.type === 'story';
  targets.push(...all.filter((x) => CLOSED.includes(x.status) && !x.archived && !isContainer(x, all) && x.type !== 'epic' && !storyParent(x)));
  const why = noDigest.length ? ` Not archived, no Digest in the STATE block (write one with ticket.mjs state <ID>): ${noDigest.slice(0, 8).join(', ')}${noDigest.length > 8 ? `, and ${noDigest.length - 8} more` : ''}.` : '';
  if (!targets.length) fail(`nothing to archive.${why}`);
  moveToArchive(targets);
  saveBoard();
  commit(`${targets.length} ticket${targets.length === 1 ? '' : 's'} archived. Records: ${ARCHIVE_FILE}. Notes: ${ARCHIVE_NOTE_DIR}/.${why}`);
  process.exit(0);
}

// What the AI work cost (protocol 13), from Claude Code's transcripts of this project: coordinator sessions
// and subagent runs (workers, validators, scouts), context per call, compactions, the calls above the budget,
// what filled the coordinator's context, cost per done ticket, the most expensive sessions and tickets.
if (cmd === 'cost') {
  const cfg = costConfig(board);
  const days = Number(opts.days ?? 14);
  const top = Number(opts.top ?? 5);
  if (!(days > 0) || !(top >= 0)) fail('--days and --top need numbers above 0.');
  const dir = opts.transcripts ? path.resolve(opts.transcripts) : transcriptsDir(root);
  const runs = await scanAll(recentTranscripts(dir, days), cfg);
  const of = (kind) => runs.filter((r) => r.kind === kind);
  const main = of('coordinator');
  const sum = (l, k) => l.reduce((n, r) => n + r[k], 0);
  const total = sum(runs, 'cost');
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const done = tickets(board).filter((t) => t.status === 'DONE' && t.done_at >= since && !isContainer(t, tickets(board))).length;
  const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)] : 0);
  const byTicket = {};
  for (const w of runs.filter((r) => r.kind !== 'coordinator' && r.ticket)) {
    const x = (byTicket[w.ticket] ??= { cost: 0, runs: 0, worker_runs: 0 });
    x.cost += w.cost;
    x.runs++;
    if (w.kind === 'worker') x.worker_runs++;
  }
  const unpriced = {};
  for (const r of runs) for (const [m, n] of Object.entries(r.unpriced)) unpriced[m] = (unpriced[m] ?? 0) + n;
  const group = (l) => ({
    runs: l.length,
    cost: sum(l, 'cost'),
    calls: sum(l, 'calls'),
    context_avg: sum(l, 'calls') ? Math.round(sum(l, 'contextSum') / sum(l, 'calls')) : 0,
    context_max: Math.max(0, ...l.map((r) => r.maxContext)),
    budgets: [...new Set(l.map((r) => r.cap))].sort((x, y) => x - y),
    compactions: sum(l, 'compactions'),
    over_budget_calls: sum(l, 'overCap'),
    over_budget_cost: sum(l, 'overCapCost'),
    run_median: median(l.map((r) => r.cost)),
    start_median: median(l.map((r) => r.start ?? 0)),
  });
  // What the tools put into the coordinator's context, in tokens (about 4 characters each), by kind of tool.
  const filled = {};
  for (const r of main) for (const [k, n] of Object.entries(r.toolOut)) filled[k] = (filled[k] ?? 0) + n;
  const report = {
    days,
    transcripts: dir,
    total,
    coordinator: group(main),
    workers: group(of('worker')),
    validators: group(of('validator')),
    scouts: group(of('scout')),
    other_subagents: group(of('other')),
    coordinator_tool_output: filled,
    done_tickets: done,
    per_done_ticket: done ? total / done : null,
    sessions: main.sort((a, b) => b.cost - a.cost).slice(0, top).map((r) => ({ at: r.first, cost: r.cost, calls: r.calls, context_avg: Math.round(r.contextSum / r.calls), context_max: r.maxContext, compactions: r.compactions })),
    tickets: Object.entries(byTicket).sort((a, b) => b[1].cost - a[1].cost).slice(0, top).map(([id, x]) => ({ id, ...x })),
    restarted_tickets: Object.entries(byTicket).filter(([, x]) => x.worker_runs > 1).length,
    unpriced,
  };
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  }
  if (!runs.length) {
    console.log(`No Claude Code transcripts in the last ${days} days in ${dir}. Other tools: the board tools' output is in .kanban/usage.jsonl (ticket.mjs stats).`);
    process.exit(0);
  }
  const pct = (n, of = total) => (of ? `${Math.round((n / of) * 100)}%` : '0%');
  const line = (name, g, unit) =>
    `${name}: ${g.runs} ${unit}, ${money(g.cost)} (${pct(g.cost)}), ${g.calls} calls. Context per call: average ${kTok(g.context_avg)}, largest ${kTok(g.context_max)}. ` +
    `${g.compactions} compaction${g.compactions === 1 ? '' : 's'}. Above the ${g.budgets.map(kTok).join('/')} budget: ${g.over_budget_calls} calls, ${money(g.over_budget_cost)}.`;
  console.log(`AI cost, last ${days} days: ${money(total)} (list prices, board.json cost.prices; transcripts in ${dir})`);
  console.log(`  ${line('Coordinator sessions', report.coordinator, 'sessions')}`);
  console.log(`  ${line('Workers', report.workers, 'runs')} Median run ${money(report.workers.run_median)}.`);
  for (const [name, g] of [['Validators', report.validators], ['Scouts', report.scouts], ['Other subagents', report.other_subagents]]) if (g.runs) console.log(`  ${line(name, g, 'runs')}`);
  console.log(`  Before any work, a session reads ${kTok(report.coordinator.start_median)} and a worker ${kTok(report.workers.start_median)} (median first call): system prompt, tool definitions, instructions. Every call carries it; fewer MCP servers and shorter instructions lower it.`);
  const filledTotal = Object.values(filled).reduce((n, x) => n + x, 0);
  if (filledTotal) {
    const parts = Object.entries(filled).sort((a, b) => b[1] - a[1]).filter(([, n]) => n / filledTotal >= 0.03);
    console.log(`  What tools put into the coordinator's context: ${kTok(filledTotal)} tokens; ${parts.map(([k, n]) => `${k} ${pct(n, filledTotal)}`).join(', ')}. Code, logs and command output belong in a scout's or a validator's context (protocol 13.1).`);
  }
  if (done) console.log(`  ${done} tickets DONE in these days: ${money(total / done)} per ticket (${money(report.coordinator.cost / done)} coordinator, ${money((total - report.coordinator.cost) / done)} subagents).`);
  if (report.restarted_tickets) console.log(`  ${report.restarted_tickets} ticket${report.restarted_tickets === 1 ? '' : 's'} took more than one worker run (PAUSED, BLOCKED, or REWORK): each new run reads the ticket again.`);
  if (report.sessions.length) console.log(`  Most expensive sessions: ${report.sessions.map((r) => `${String(r.at).slice(0, 10)} ${money(r.cost)} (${r.calls} calls, average ${kTok(r.context_avg)}${r.compactions ? `, ${r.compactions} compaction${r.compactions === 1 ? '' : 's'}` : ''})`).join('; ')}`);
  if (report.tickets.length) console.log(`  Most expensive tickets: ${report.tickets.map((x) => `${x.id} ${money(x.cost)}${x.runs > 1 ? ` (${x.runs} runs)` : ''}`).join('; ')}`);
  if (Object.keys(unpriced).length) console.log(`  No price for: ${Object.entries(unpriced).map(([m, n]) => `${m} (${n} calls)`).join(', ')}. Add them to board.json cost.prices.`);
  const over = sum([report.coordinator, report.workers, report.validators, report.scouts, report.other_subagents], 'over_budget_cost');
  if (over > total * 0.25) console.log(`  ${pct(over)} of the cost came from calls above the budget. Is auto-compact on (autoCompactWindow, written by mcp-setup.mjs; Claude Code 2.1.296 or later)? (protocol 13.2)`);
  process.exit(0);
}

if (cmd === 'stats') {
  const all = tickets(board);
  const since = opts.days ? new Date(Date.now() - Number(opts.days) * 86_400_000).toISOString() : undefined;
  if (opts.days && !(Number(opts.days) > 0)) fail('--days needs a positive number.');
  const v = velocity(all, { since });
  // MCP usage (scripts/kanban/mcp-server.mjs logs every call locally): what the board tools cost in context.
  let usage = null;
  try {
    const calls = fs.readFileSync(path.join(root, LOCAL_DIR, 'usage.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((c) => !since || c.at >= since);
    const byTool = {};
    for (const c of calls) {
      const g = (byTool[c.tool] ??= { calls: 0, out_chars: 0, errors: 0 });
      g.calls++;
      g.out_chars += c.out ?? 0;
      if (!c.ok) g.errors++;
    }
    const out = calls.reduce((n, c) => n + (c.out ?? 0), 0);
    usage = { calls: calls.length, out_chars: out, approx_tokens: Math.round(out / 4), by_tool: byTool };
  } catch {}
  if (opts.json) console.log(JSON.stringify({ ...v, ...(usage ? { mcp_usage: usage } : {}) }, null, 2));
  else {
    const row = (name, g) => `${name.padEnd(8)}${String(g.tickets).padStart(8)}${String(g.points).padStart(8)}${String(g.points_per_day ?? '-').padStart(12)}${String(g.cycle_hours_median ?? '-').padStart(18)}${(g.rework_rate === null ? '-' : `${g.rework_rate}% (${g.reworks})`).padStart(16)}`;
    console.log(`Velocity${opts.days ? `, last ${opts.days} days` : ''} (leaf tickets that are DONE)`);
    console.log(`${'tier'.padEnd(8)}${'tickets'.padStart(8)}${'points'.padStart(8)}${'points/day'.padStart(12)}${'median cycle (h)'.padStart(18)}${'rework rate'.padStart(16)}`);
    console.log(row('all', v.all));
    for (const k of TIERS) console.log(row(k, v.by_tier[k]));
    console.log(`\nPoints per day: points done over the ${v.all.days} calendar day(s) from the first start to the last close.`);
    console.log(`Cycle time: started_at (first claim) to done_at, median, over ${v.all.cycle_measured} ticket(s) with a recorded claim. Tickets backfilled from notes have no claim time and are left out.`);
    console.log(`Rework rate: tickets sent back by review at least once; the number of REWORK reviews is in brackets.`);
    const reasons = Object.entries(v.all.rework_reasons).sort((a, b) => b[1] - a[1]);
    console.log(`Rework reasons: ${reasons.length ? reasons.map(([r, n]) => `${r} ${n}`).join(', ') : 'none recorded'}${v.all.reworks > reasons.reduce((n, [, c]) => n + c, 0) ? ' (older reworks have no reason)' : ''}.`);
    if (usage?.calls) {
      const top = Object.entries(usage.by_tool).sort((a, b) => b[1].out_chars - a[1].out_chars).slice(0, 6);
      console.log(`\nMCP board tools on this machine: ${usage.calls} calls returned ${usage.out_chars} characters (about ${usage.approx_tokens} tokens). Largest: ${top.map(([n, g]) => `${n} ${g.calls}× ${g.out_chars}`).join(', ')}.`);
    }
  }
  process.exit(0);
}

if (cmd === 'create') {
  const actor = coordinator('Creating a ticket');
  need('title');
  const { rec, parent } = newTicket(id, opts, actor);
  saveBoard();
  commit(`${rec.id} created in BACKLOG${parent ? ` under ${parent.id}` : ''}. Groom it with: node scripts/kanban/ticket.mjs groom ${rec.id} ...`);
  process.exit(0);
}

// A new BACKLOG ticket. spec: a type (task, story, ...) or a full unused ID. f: title, parent, points, order, description.
function newTicket(spec, f, actor) {
  const PREFIX = { epic: 'EPIC', story: 'STORY', task: 'TASK', chore: 'CHORE', bug: 'BUG' };
  // IDs are unique over the board, the archive, and both note folders (protocol 9.1).
  const ids = new Set([...tickets(board).map((x) => x.id), ...Object.keys(GROUPS).flatMap((g) => (archive[g] ?? []).map((x) => x.id))]);
  const free = (tid) => !ids.has(tid) && !fs.existsSync(notePath(tid)) && !fs.existsSync(archivedNotePath(tid));
  let type = Object.keys(PREFIX).find((k) => spec.toUpperCase().startsWith(`${PREFIX[k]}-`));
  let newId = spec.toUpperCase();
  if (/^[A-Z]+-\d+$/.test(newId)) {
    if (!type) fail(`unknown ID prefix in "${spec}"; use ${Object.values(PREFIX).join(', ')}.`);
    if (!free(newId)) fail(`${newId} is already used${ids.has(newId) ? ' on the board or in the archive' : ` by handovers/${newId}.md`}. IDs are never reused (protocol 9.1).`);
  } else {
    type = spec.toLowerCase();
    if (!PREFIX[type]) fail(`unknown type "${spec}"; use ${Object.keys(PREFIX).join(', ')}, or a full ID such as TASK-007.`);
    const used = [...ids].map((x) => x.match(new RegExp(`^${PREFIX[type]}-(\\d+)$`))?.[1]).filter(Boolean);
    const top = used.sort((a, b) => Number(a) - Number(b)).at(-1);
    let n = top ? Number(top) + 1 : 1;
    const width = top ? top.length : 3;
    const pad = (x) => `${PREFIX[type]}-${String(x).padStart(width, '0')}`;
    if (store) {
      // The number is won on the shared counter first, so two developers never get the same one (protocol 12.2).
      n = tx((snap) => {
        let { n: next } = nextNumber(snap, PREFIX[type], top ? Number(top) : 0);
        while (!free(pad(next))) next++;
        return { writes: { 'counters.json': { ...snap.counters, [PREFIX[type]]: next } }, result: next };
      }, `id ${PREFIX[type]}`);
    }
    while (!free(pad(n))) n++;
    newId = pad(n);
  }
  if (store && /^[A-Z]+-\d+$/.test(spec.toUpperCase()) && type) {
    const num = Number(newId.split('-')[1]);
    tx((snap) => (Number(snap.counters[PREFIX[type]] ?? 0) >= num ? {} : { writes: { 'counters.json': { ...snap.counters, [PREFIX[type]]: num } } }), `id ${newId}`);
  }
  const parent = f.parent ? findTicket(board, f.parent) : null;
  if (f.parent && !parent) fail(`--parent ${f.parent} is not on the board.`);
  if (parent?.archived) fail(`--parent ${f.parent} is archived.`);
  if (type === 'task' && !parent) fail('a task needs --parent <STORY-ID>.');
  const rec = {
    id: newId,
    title: f.title,
    description: f.description ?? null,
    status: 'BACKLOG',
    points: f.points === undefined ? null : points(f.points),
    order: f.order === undefined ? null : Number.isFinite(Number(f.order)) ? Number(f.order) : fail(`--order must be a number, not "${f.order}".`),
    parent: parent?.id ?? null,
    children: [],
    requires: [],
    blocks: [],
    model: null,
    tier_override: null,
    assignee: null,
    claimed_at: null,
    worker_model: null,
    blocked_reason: null,
    context: { files: [], symbols: [], entry_points: [], codegraph_queries: [] },
    design: null,
    adrs: [],
    acceptance: [],
    verify_cmd: null,
    handovers: [],
    created_at: null,
    updated_at: null,
    last_actor: null,
    claims: [],
    started_at: null,
    done_at: null,
    done_by: null,
    done_by_model: null,
    rework_count: 0,
    rework_reasons: [],
  };
  (board[Object.keys(GROUPS).find((g) => GROUPS[g] === type)] ??= []).push(rec);
  if (rec.points !== null) rec.model = requiredTier(typedOf(rec));
  stamp(rec, actor);
  rec.created_at = rec.updated_at;
  if (parent) {
    parent.children = [...new Set([...(parent.children ?? []), newId])];
    stamp(parent, actor);
  }
  return { rec, parent };
}

// ---------- decision cards (protocol 11; without team.json, protocol 5.4 as before 0.11) ----------
const DEC_ID = /^DEC-\d+$/i;
const pendingCard = (cid) => (board.decisions_pending ?? []).find((d) => d.id === String(cid).toUpperCase());
const closedCard = (cid) => (board.decisions_closed ?? []).find((d) => d.id === String(cid).toUpperCase());
const cardTally = (card, verify = true) => tally(card, readVotes(root, card.id, team, { verify }), team);
const sameChange = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Open tickets that build an element of a design source, or depend on an ADR.
const openTickets = (pred) => liveTickets(board).filter(({ rec, type }) => !rec.archived && type !== 'epic' && !CLOSED.includes(rec.status) && pred(rec)).map(({ rec }) => rec.id);
// The actor who raises a card: any agent (workers ask with kanban_ask), stamped with its role by model.
function raiser() {
  if (!opts.agent) fail('decision new needs --agent');
  const large = opts.model && fitsTier(opts.model, 'large');
  return { name: opts.agent, role: large ? 'coordinator' : 'worker', model: opts.model ?? null, tier: opts.model ? actorTier(opts.model, large ? 'large' : 'medium') : null };
}
// "Label :: analysis" → { id: A, label, analysis }.
const parseOptions = (list) =>
  list.map((o, i) => {
    const [label, ...rest] = String(o).split('::');
    if (!label.trim()) fail(`--option "${o}" needs a label: "<label> :: <analysis>".`);
    return { id: String.fromCharCode(65 + i), label: label.trim(), ...(rest.length && rest.join('::').trim() ? { analysis: rest.join('::').trim() } : {}) };
  });
// Opens a card. fields: kind, question, options, blocks, adr, change, voters.
function raiseCard(fields, actor) {
  board.decisions_pending ??= [];
  board.decisions_seq = (board.decisions_seq ?? 0) + 1;
  if (store) board.decisions_seq = tx((snap) => { const { n, writes } = nextNumber(snap, 'DEC', board.decisions_seq - 1); return { writes, result: n }; }, 'id DEC');
  const raised = nowIso();
  const card = {
    id: `DEC-${String(board.decisions_seq).padStart(3, '0')}`,
    ...(team.exists ? { kind: fields.kind ?? 'question' } : {}),
    question: fields.question.trim().replace(/\s+/g, ' '),
    ...(fields.options?.length ? { options: fields.options } : {}),
    blocks: fields.blocks ?? [],
    adr: fields.adr ?? null,
    ...(fields.change ? { change: fields.change } : {}),
    ...(fields.voters?.length ? { voters: fields.voters } : {}),
    raised_at: raised,
    raised_by: actor.name,
    ...(team.exists ? { deadline: new Date(Date.parse(raised) + team.deadline_hours * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z') } : {}),
  };
  board.decisions_pending.push(card);
  return card;
}
const voteHint = (card) => `${card.id} is open for the developers' vote on the web board (npm run board:web), until ${card.deadline}`;

// A changed design source (protocol 10.5): every open ticket that implements one of its elements is stale.
function rerecord(have, sha256, actor) {
  const at = nowIso();
  const mine = new Set(ledger.elements.filter((e) => e.source === have.path).map((e) => e.id));
  const stale = [];
  for (const g of Object.keys(GROUPS)) {
    for (const rec of board[g] ?? []) {
      if (rec.archived || CLOSED.includes(rec.status) || !refsOf(rec).some((r) => mine.has(r))) continue;
      rec.design = { ...rec.design, stale: { source: have.path, at } };
      stamp(rec, actor);
      stale.push(rec.id);
    }
  }
  Object.assign(have, { sha256, recorded_at: at, recorded_by: actor.name });
  return `${have.path} changed and was re-recorded (${sha256.slice(0, 12)}). ${stale.length ? `Regroom, then clear with groom <ID> --design-reviewed "<text>": ${stale.join(', ')}.` : 'No open ticket references it.'}`;
}
// With a team, a changed design source is taken only by a passed design card (protocol 11.2).
function designCard(p, sha256, actor) {
  const open = (board.decisions_pending ?? []).find((d) => d.kind === 'design' && d.change?.path === p && d.change?.sha256 === sha256);
  if (open) return `${p} changed (${sha256.slice(0, 12)}); ${open.id} votes on it: ${summary(open, cardTally(open, false))}. Once it passed: ticket.mjs decision ${open.id} --apply`;
  const mine = new Set(ledger.elements.filter((e) => e.source === p).map((e) => e.id));
  const card = raiseCard({ kind: 'design', question: `Accept the changed design source ${p} (${sha256.slice(0, 12)})? Open tickets that build its elements are regroomed against it.`, blocks: openTickets((rec) => refsOf(rec).some((r) => mine.has(r))), change: { path: p, sha256 } }, actor);
  return `${p} changed (${sha256.slice(0, 12)}). ${voteHint(card)}. Once it passed: ticket.mjs decision ${card.id} --apply`;
}

// Makes the change of a passed card, records the outcome in the notes of what it blocked, and closes it.
function applyCard(card, t, actor) {
  const out = [];
  const opt = optionsOf(card).find((o) => o.id === t.choice);
  const accepted = card.kind === 'question' || !card.kind || t.choice === 'accept';
  const how = HOW[t.how];
  if (accepted && card.kind === 'adr') {
    const info = adrInfo(root, adr, card.change?.adr ?? card.adr);
    if (!info.file) fail(`${card.id}: no ADR file for ${card.change?.adr ?? card.adr} in ${adr.dir}/.`);
    const f = path.join(root, info.file);
    const text = current(f);
    const m = adr.re?.exec(text);
    if (!m) fail(`${info.file} has no status line the board can read (adr.status_pattern). Fix the file, then apply ${card.id} again.`);
    const word = board.adr?.accepted?.[0] ?? 'Accepted';
    const at = m.index + m[0].lastIndexOf(m[1]);
    if (!info.accepted) put(f, text.slice(0, at) + word + text.slice(at + m[1].length));
    out.push(`${info.file} is ${word}.`);
  }
  if (accepted && card.kind === 'design') {
    const have = (board.design_sources ?? []).find((s) => s.path === card.change.path);
    if (!have) fail(`${card.change.path} is no longer a design source.`);
    const abs = path.join(root, card.change.path);
    const now = fs.existsSync(abs) ? fileHash(abs) : null;
    if (now !== card.change.sha256) fail(`${card.change.path} changed again since ${card.id} was raised (${String(now).slice(0, 12)}, the card is for ${card.change.sha256.slice(0, 12)}). Raise a new card with: ticket.mjs design ${card.change.path}`);
    out.push(rerecord(have, card.change.sha256, actor));
  }
  if (accepted && card.kind === 'tier') {
    if (card.change?.ticket) {
      const rec = findTicket(board, card.change.ticket);
      if (!rec || rec.archived) fail(`${card.change.ticket} is not on the board.`);
      rec.tier_override = card.change.tier ? { tier: card.change.tier, reason: `${card.id}, passed ${how}` } : null;
      if (rec.points !== null || isContainer(typedOf(rec), tickets(board))) rec.model = requiredTier(typedOf(rec));
      stamp(rec, actor);
      out.push(`${rec.id} runs on the ${requiredTier(typedOf(rec))} tier.`);
    } else {
      const abs = path.join(root, TIERS_FILE);
      const now = fs.existsSync(abs) ? contentHash(fs.readFileSync(abs, 'utf8')) : null;
      if (now !== card.change?.sha256) fail(`${TIERS_FILE} changed again since ${card.id} was raised. Raise a new card with: ticket.mjs decision new --kind tier --tiers ...`);
      out.push(`${TIERS_FILE} (${now.slice(0, 12)}) is approved; commit it.`);
    }
  }
  if (!accepted) out.push(card.kind === 'design' ? `Rejected: restore ${card.change.path} to the recorded design (${(board.design_sources ?? []).find((s) => s.path === card.change.path)?.sha256.slice(0, 12)}).` : 'Rejected: nothing changes.');
  const answer =
    card.kind === 'question' && t.choice === 'answer'
      ? t.comments.filter((c) => c.choice === 'answer').map((c) => `- ${c.voter}: ${c.comment}`).join('\n') || '(no comment)'
      : `${t.choice}: ${opt?.label ?? t.choice}${opt?.analysis ? ` (${opt.analysis})` : ''}`;
  const votes = Object.entries(t.cast).map(([v, c]) => `${v}: ${c}`).join(', ');
  const comments = t.comments.filter((c) => !(card.kind === 'question' && t.choice === 'answer' && c.choice === 'answer')).map((c) => `- ${c.voter} (${c.choice}): ${c.comment}`);
  const text = [
    `**Question** (${card.id}, ${card.kind ?? 'question'}, raised ${card.raised_at} by ${card.raised_by ?? 'unknown'})`,
    card.question,
    '',
    '**Decided**',
    answer,
    '',
    `Passed ${how}. Votes: ${votes || 'none'}.${t.tiebreak ? ` Tie broken by ${t.tiebreak.by}${t.tiebreak.comment ? `: ${t.tiebreak.comment}` : ''}.` : ''}`,
    ...(comments.length ? ['', '**Comments**', ...comments] : []),
    ...(card.adr ? ['', `**ADR:** ${card.adr}`] : []),
    ...(out.length ? ['', `**Result:** ${out.join(' ')}`] : []),
  ].join('\n');
  for (const b of card.blocks ?? []) {
    const rec = findTicket(board, b);
    if (!rec || rec.archived) continue;
    appendEntry(b, formatHeader('DECISION', `${actor.name} (${opts.model})`, 'RESOLVED'), text);
    stamp(rec, actor);
  }
  board.decisions_pending = board.decisions_pending.filter((d) => d !== card);
  (board.decisions_closed ??= []).push({ ...card, outcome: { choice: t.choice, how: t.how, votes: t.cast, ...(t.tiebreak ? { tiebreak_by: t.tiebreak.by } : {}), closed_at: nowIso(), applied_by: actor.name } });
  return out;
}

if (cmd === 'decision') {
  board.decisions_pending ??= [];
  // Raise a card. Anyone may: an agent asks, the developers decide.
  if (id.toLowerCase() === 'new') {
    const actor = raiser();
    const kind = opts.kind ?? 'question';
    if (!KINDS.includes(kind)) fail(`--kind is one of ${KINDS.join(', ')}, not "${kind}".`);
    if (kind !== 'question' && !team.exists) fail(`${kind === 'adr' ? 'an' : 'a'} ${kind} card needs ${TEAM_FILE}, the developers who vote (protocol 11.1). Without it, the user makes this change by hand.`);
    if (kind !== 'question' && opts.option) fail(`a ${kind} card has the options accept and reject; --option is for a question.`);
    for (const b of opts.blocks ?? []) if (!findTicket(board, b)) fail(`--blocks ${b} is not on the board.`);
    for (const v of opts.voter ?? []) if (!team.developers.some((d) => d.id === v)) fail(`--voter ${v} is not a developer in ${TEAM_FILE}.`);
    const f = { kind, question: opts.question, blocks: opts.blocks, adr: opts.adr ?? null, options: opts.option ? parseOptions(opts.option) : null, voters: opts.voter };
    if (kind === 'question') {
      need('question', 'blocks');
    } else if (kind === 'adr') {
      need('adr');
      if (adr.problem) fail(`board.json adr: ${adr.problem}`);
      const info = adrInfo(root, adr, opts.adr);
      if (!info.file) fail(`no ADR file for ${opts.adr} in ${adr.dir}/.`);
      if (info.accepted) fail(`${info.file} is already ${info.status}.`);
      f.question ??= `Accept ${info.file} (now "${info.status ?? 'no status'}")?`;
      f.change = { adr: opts.adr };
      f.blocks ??= openTickets((rec) => adrsOf(rec, elementsById).some((a) => adrInfo(root, adr, a).file === info.file));
    } else if (kind === 'design') {
      need('path');
      const p = path.relative(root, path.resolve(root, opts.path)).replace(/\\/g, '/');
      const have = (board.design_sources ?? []).find((s) => s.path === p);
      if (!have) fail(`${p} is not a design source. Record a new one with: ticket.mjs design ${p}`);
      const sha256 = fs.existsSync(path.join(root, p)) ? fileHash(path.join(root, p)) : fail(`${p} does not exist.`);
      if (sha256 === have.sha256) fail(`${p} is unchanged since it was recorded.`);
      saveBoard();
      commit(designCard(p, sha256, actor));
      process.exit(0);
    } else if (opts.tiers) {
      const abs = path.join(root, TIERS_FILE);
      if (!fs.existsSync(abs)) fail(`${TIERS_FILE} does not exist.`);
      const sha256 = contentHash(fs.readFileSync(abs, 'utf8'));
      f.question ??= `Use the changed ${TIERS_FILE} (${sha256.slice(0, 12)}), which decides which models count as each tier? git diff ${TIERS_FILE} shows the change.`;
      f.change = { file: TIERS_FILE, sha256 };
    } else {
      need('ticket', 'tier');
      const rec = findTicket(board, opts.ticket);
      if (!rec || rec.archived) fail(`--ticket ${opts.ticket} is not on the board.`);
      const tierWant = opts.tier === 'none' ? null : TIERS.includes(opts.tier) ? opts.tier : fail(`--tier is one of ${TIERS.join(', ')}, or none to remove the override.`);
      f.question ??= tierWant ? `Run ${rec.id} on the ${tierWant} tier instead of ${requiredTier(typedOf(rec))}?` : `Remove the tier override of ${rec.id} (now ${requiredTier(typedOf(rec))}), so the standing rule decides?`;
      f.change = { ticket: rec.id, tier: tierWant };
      f.blocks ??= [];
    }
    const dup = board.decisions_pending.find((d) => (d.kind ?? 'question') === kind && f.change && sameChange(d.change, f.change));
    if (dup) fail(`${dup.id} already votes on this: ${dup.question}`);
    const card = raiseCard(f, actor);
    saveBoard();
    if (!team.exists) commit(`${card.id} waits on the user and blocks ${card.blocks.join(', ')}. Resolve it with: ticket.mjs decision ${card.id} --resolve "<the user's answer>" ...`);
    else commit(`${voteHint(card)}, ${card.voters?.length ?? team.developers.length} voter${(card.voters?.length ?? team.developers.length) === 1 ? '' : 's'}${card.blocks.length ? `, blocks ${card.blocks.join(', ')}` : ''}. Check it with: ticket.mjs decision ${card.id}`);
    process.exit(0);
  }
  if (!DEC_ID.test(id)) fail(`decision takes "new" or a DEC-ID, not "${id}".`);
  const card = pendingCard(id);
  // The card and its votes. Anyone may read it.
  if (!opts.apply && !opts.blocks && opts.resolve === undefined) {
    const done = closedCard(id);
    if (done) {
      console.log(`${done.id} closed ${done.outcome.closed_at}: ${done.outcome.choice} ${HOW[done.outcome.how] ?? ''}. ${done.question}`);
      process.exit(0);
    }
    if (!card) fail(`${id} is not a decision on this board.`);
    if (!team.exists) {
      console.log(`${card.id} waits on the user: ${card.question} (blocks ${(card.blocks ?? []).join(', ')})`);
      process.exit(0);
    }
    const t = cardTally(card);
    console.log(`${card.id} (${card.kind ?? 'question'}) ${summary(card, t)}${t.state === 'passed' ? `; apply it with: ticket.mjs decision ${card.id} --apply` : ''}`);
    console.log(`  ${card.question}`);
    for (const o of optionsOf(card)) console.log(`  ${o.id}: ${o.label}${o.analysis ? ` (${o.analysis})` : ''}${t.counts[o.id] ? `, ${t.counts[o.id]} vote${t.counts[o.id] === 1 ? '' : 's'}` : ''}`);
    if (!terse) {
      for (const c of t.comments) console.log(`  ${c.voter} (${c.choice}): ${c.comment}`);
      if (card.blocks?.length) console.log(`  Blocks ${card.blocks.join(', ')}.`);
    }
    for (const p of t.invalid) console.log(`  Not counted: ${p}`);
    process.exit(0);
  }
  const actor = coordinator('Recording a decision');
  if (!card) fail(`${id} is not in decisions_pending.`);
  if (opts.blocks && !opts.apply && opts.resolve === undefined) {
    // A ticket split or regroomed: the decision now blocks other tickets.
    for (const b of opts.blocks) if (!findTicket(board, b)) fail(`--blocks ${b} is not on the board.`);
    const was = card.blocks ?? [];
    card.blocks = opts.blocks;
    saveBoard();
    commit(`${card.id} now blocks ${card.blocks.join(', ')} (was ${was.join(', ') || 'nothing'}).`);
  } else if (opts.apply) {
    if (!team.exists) fail(`--apply needs ${TEAM_FILE}: without it, the user's answer is recorded with --resolve.`);
    const t = cardTally(card);
    if (t.state !== 'passed') fail(`${card.id} has not passed: ${summary(card, t)}.${t.invalid.length ? ` Not counted: ${t.invalid.join('; ')}.` : ''} Only the developers vote, on the web board (protocol 11.3).`);
    const out = applyCard(card, t, actor);
    saveBoard();
    commit(`${card.id} passed ${HOW[t.how]}: ${t.choice}. ${out.join(' ')}${card.blocks?.length ? ` The outcome is in the notes of ${card.blocks.join(', ')}.` : ''}`);
  } else {
    if (team.exists) fail(`this board votes (${TEAM_FILE}): the developers decide ${card.id} on the web board, then the coordinator runs: ticket.mjs decision ${card.id} --apply. Nobody writes the answer for them.`);
    need('resolve');
    board.decisions_pending = board.decisions_pending.filter((d) => d !== card);
    const text = [`**Question** (${card.id}, raised ${card.raised_at} by ${card.raised_by ?? 'unknown'})`, card.question, '', "**The user's answer**", opts.resolve.trim(), ...(card.adr ? ['', `**ADR:** ${card.adr}`] : [])].join('\n');
    for (const b of card.blocks ?? []) {
      const rec = findTicket(board, b);
      if (!rec || rec.archived) continue;
      appendEntry(b, formatHeader('DECISION', `${actor.name} (${opts.model})`, 'RESOLVED'), text);
      stamp(rec, actor);
    }
    saveBoard();
    commit(`${card.id} resolved; the answer is in the notes of ${(card.blocks ?? []).join(', ')}.`);
  }
  process.exit(0);
}

// Design sources: files in the repository with a recorded hash (protocol 10.1).
if (cmd === 'design') {
  const actor = coordinator('Recording a design source');
  board.design_sources ??= [];
  const norm = (p) => path.relative(root, path.resolve(root, p)).replace(/\\/g, '/');
  const targets = id.toLowerCase() === 'all' ? board.design_sources.map((s) => s.path) : [norm(id)];
  if (!targets.length) fail('board.json lists no design sources. Add one with: ticket.mjs design <path>');
  const out = [];
  const wasOn = designOn();
  for (const p of targets) {
    const have = board.design_sources.find((s) => s.path === p);
    if (opts.remove) {
      if (!have) fail(`${p} is not a design source.`);
      const used = ledger.elements.filter((e) => e.source === p).map((e) => e.id);
      if (used.length) fail(`${p} is the source of ${used.join(', ')}. Move those elements to another source first.`);
      board.design_sources = board.design_sources.filter((s) => s !== have);
      out.push(`${p} removed.`);
      continue;
    }
    if (p.startsWith('..') || path.isAbsolute(p)) fail(`${id} is outside the repository. A design source is a file in the repository (protocol 10.1).`);
    const abs = path.join(root, p);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) fail(`${p} does not exist. Export the design into the repository first (protocol 10.1).`);
    const sha256 = fileHash(abs);
    if (!have) {
      board.design_sources.push({ path: p, sha256, recorded_at: nowIso(), recorded_by: actor.name });
      out.push(`${p} recorded (${sha256.slice(0, 12)}).`);
    } else if (have.sha256 !== sha256) {
      // Source change alarm (protocol 10.5). With a team the developers accept the change first (protocol 11.2).
      out.push(team.exists ? designCard(p, sha256, actor) : rerecord(have, sha256, actor));
    } else out.push(`${p} is unchanged.`);
  }
  if (!wasOn && designOn()) {
    // The anchor turns on. Tickets groomed before it have no design link: they are marked, and cannot be
    // claimed or closed until the coordinator gives each one its link (protocol 10.3).
    const marked = [];
    for (const { rec, type } of liveTickets(board)) {
      if (rec.archived || type === 'epic' || !['TODO', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REVIEW'].includes(rec.status)) continue;
      if (refsOf(rec).length || rec.design?.na) continue;
      rec.design = { ...rec.design, pending: true };
      marked.push(rec.id);
    }
    out.push(`The design anchor is on (protocol 10).${marked.length ? ` These groomed tickets need a design link before they can be claimed or closed (groom <ID> --design-ref <D-ID> | --design-na "<reason>"): ${marked.join(', ')}.` : ''}`);
  }
  saveBoard();
  commit(out.join('\n'));
  process.exit(0);
}

// Design ledger: one row per design element (protocol 10.2).
if (cmd === 'element') {
  const actor = coordinator('Editing the design ledger');
  const rows = opts.json ? [readJson(opts.json, { array: true })].flat() : [{}];
  if (!opts.json) {
    for (const k of ['title', 'source', 'state', 'adr', 'note']) if (opts[k] !== undefined) rows[0][k] = opts[k];
    if (opts.ticket) rows[0].tickets = opts.ticket;
    rows[0].id = id;
  } else if (id.toLowerCase() !== 'new') fail('with --json, use "element new": each row names its own "id", or gets the next one.');
  const done = [];
  for (const row of rows) {
    const FIELDS = ['id', 'title', 'source', 'state', 'adr', 'note', 'tickets'];
    for (const k of Object.keys(row)) if (!FIELDS.includes(k)) fail(`an element has ${FIELDS.join(', ')}; "${k}" is not one of them.`);
    let e = row.id && String(row.id).toLowerCase() !== 'new' ? ledger.elements.find((x) => x.id === row.id) : null;
    if (!e) {
      let newId = row.id && String(row.id).toLowerCase() !== 'new' ? String(row.id) : null;
      if (newId && !/^[A-Za-z][\w.-]*$/.test(newId)) fail(`"${newId}" is not a usable element ID; use letters, digits, ".", "-", "_".`);
      if (!newId) {
        const top = Math.max(0, ...ledger.elements.map((x) => Number(String(x.id).match(/^D-(\d+)$/)?.[1] ?? 0)));
        newId = `D-${String(top + 1).padStart(3, '0')}`;
      }
      if (!row.title || !row.source) fail(`a new element needs a title and a source (one of the board's design_sources).`);
      e = { id: newId, title: '', source: '', state: 'planned', adr: null, note: null };
      ledger.elements.push(e);
    }
    if (row.title !== undefined) e.title = String(row.title).trim();
    if (row.source !== undefined) e.source = String(row.source).replace(/\\/g, '/');
    if (row.state !== undefined) e.state = DESIGN_STATES.includes(row.state) ? row.state : fail(`state must be one of ${DESIGN_STATES.join(', ')}, not "${row.state}".`);
    if (row.adr !== undefined) e.adr = row.adr || null;
    if (row.note !== undefined) e.note = row.note || null;
    // --ticket links the tickets that implement it, by adding the element to their design.refs.
    for (const tid of row.tickets ?? []) {
      const rec = findTicket(board, tid);
      if (!rec) fail(`--ticket ${tid} is not on the board.`);
      const refs = [...new Set([...refsOf(rec), e.id])];
      rec.design = { ...(rec.design?.stale ? { stale: rec.design.stale } : {}), refs };
      if (!rec.archived) stamp(rec, actor);
    }
    done.push(`${e.id} (${e.state})`);
  }
  saveLedger();
  saveBoard();
  commit(`Design ledger: ${done.join(', ')}.`);
  process.exit(0);
}

// Knowledge index: one line per finding (protocol 6.7).
// ---------- shared state (protocol 12) ----------
if (cmd === 'share') {
  const actor = coordinator('Sharing the board state');
  if (id !== 'init') fail('share takes "init": ticket.mjs share init [--remote <name> | --local] [--lease-hours <n>] [--worktrees] ...');
  const cfg = { ...STATE_DEFAULTS, ...(board.shared ?? {}) };
  if (opts.local) cfg.remote = null;
  else if (opts.remote) cfg.remote = opts.remote;
  if (opts['lease-hours'] !== undefined) cfg.lease_hours = Number(opts['lease-hours']) > 0 ? Number(opts['lease-hours']) : fail('--lease-hours needs a number above 0.');
  if (opts.worktrees) cfg.worktrees = true;
  if (cfg.remote && spawnSync('git', ['-C', root, 'remote', 'get-url', cfg.remote], { encoding: 'utf8' }).status !== 0) fail(`git has no remote "${cfg.remote}". Add it, or share on this machine only with --local.`);
  // Counters start from what this board and its archive have used, so new IDs follow the existing ones.
  const tops = {};
  for (const x of [...tickets(board), ...Object.keys(GROUPS).flatMap((g) => archive[g] ?? [])]) {
    const m = String(x.id).match(/^([A-Z]+)-(\d+)$/);
    if (m) tops[m[1]] = Math.max(tops[m[1]] ?? 0, Number(m[2]));
  }
  tops.DEC = Math.max(Number(board.decisions_seq ?? 0), ...[...(board.decisions_pending ?? []), ...(board.decisions_closed ?? [])].map((d) => Number(String(d.id).split('-')[1]) || 0));
  const st = openStore(root, cfg);
  let joined;
  try {
    joined = st.transact((snap) => {
      const merged = { ...snap.counters };
      for (const [k, v] of Object.entries(tops)) merged[k] = Math.max(Number(merged[k] ?? 0), v);
      const same = JSON.stringify(merged) === JSON.stringify(snap.counters);
      return { writes: same ? {} : { 'counters.json': merged }, result: !!snap.tip };
    }, 'share init');
  } catch (e) {
    fail(e.message);
  }
  board.shared = { branch: cfg.branch, remote: cfg.remote, lease_hours: cfg.lease_hours, ...(cfg.wip_per_developer ? { wip_per_developer: cfg.wip_per_developer } : {}), ...(cfg.wip_team ? { wip_team: cfg.wip_team } : {}), ...(cfg.worktrees ? { worktrees: true } : {}), ...(cfg.worktree_dir ? { worktree_dir: cfg.worktree_dir } : {}) };
  saveBoard();
  commit(`The board state is shared on ${cfg.remote ? `${cfg.remote}/` : ''}${cfg.branch} (${joined ? 'joined the existing branch' : 'created it'}). Claims, leases (${cfg.lease_hours} h), locks, and new IDs go through it${cfg.worktrees ? '; each claim gets its own worktree' : ''}. Commit board.json, and have every developer run: node scripts/kanban/git-setup.mjs`);
  void actor;
  process.exit(0);
}
if (['team', 'lock', 'unlock'].includes(cmd)) {
  if (!store) fail(`${cmd} needs the shared board state. The coordinator turns it on with: ticket.mjs share init ...`);
  if (cmd === 'team') {
    const f = store.fetch();
    const snap = store.snapshot();
    const lines = teamLines(snap, me);
    console.log(`${f.ok ? '' : `(offline: ${f.error.split('\n')[0]}; showing the last state fetched)\n`}${lines.length ? lines.join('\n') : 'Nobody holds a claim, a lock, or a worktree.'}`);
    process.exit(0);
  }
  need('agent');
  if (!/^[A-Za-z0-9][\w.-]*$/.test(id)) fail(`a lock name is letters, digits, ".", "-", "_": not "${id}".`);
  if (cmd === 'lock') {
    need('for');
    const tk = findTicket(board, opts.for);
    if (!tk) fail(`--for ${opts.for} is not on the board.`);
    const hours = Number(opts.hours ?? shared.lease_hours);
    if (!(hours > 0)) fail('--hours needs a number above 0.');
    const until = tx((snap) => {
      const l = snap.locks[id];
      if (live(l) && !(l.owner === me && l.ticket === tk.id)) throw new StateError(`${id} is locked by ${l.owner} for ${l.ticket} (${l.agent}) until ${l.lease_until}. Wait, or ask ${l.owner}.`);
      const lease_until = leaseUntil({ lease_hours: hours });
      return { writes: { [`locks/${id}.json`]: { name: id, ticket: tk.id, owner: me, agent: opts.agent, at: nowIso(), lease_until } }, result: lease_until };
    }, `lock ${id} for ${tk.id}`);
    console.log(`${id} is locked for ${tk.id} by ${me} until ${until}. Unlock it when done: ticket.mjs unlock ${id} --agent ${opts.agent}`);
  } else {
    const was = tx((snap) => {
      const l = snap.locks[id];
      if (!l) throw new StateError(`${id} is not locked.`);
      if (live(l) && l.owner !== me && !opts.force) throw new StateError(`${id} is locked by ${l.owner} for ${l.ticket} until ${l.lease_until}. Only they unlock it (or --force, with their agreement).`);
      return { writes: { [`locks/${id}.json`]: null }, result: l };
    }, `unlock ${id}`);
    console.log(`${id} is unlocked (it was held by ${was.owner} for ${was.ticket}).`);
  }
  process.exit(0);
}

if (cmd === 'finding') {
  need('summary', 'agent');
  const file = path.relative(root, path.resolve(root, id)).replace(/\\/g, '/');
  if (!file.startsWith(`${knowledgeDir}/`) || !/\.md$/i.test(file)) fail(`${id} is not a .md file under ${knowledgeDir}/ (board.json "knowledge.dir"). Project facts live there (protocol 6.7).`);
  if (!fs.existsSync(path.join(root, file))) fail(`${file} does not exist. Write the finding first, then index it.`);
  const before = current(knowledgePath) ?? `# Project Knowledge\n\nOne line per finding in \`${knowledgeDir}/\`. Required reading before grooming and before work (protocol 6.7).\nAdd a line with \`node scripts/kanban/ticket.mjs finding <file> --summary "<one line>" --agent <name>\`.\n\n`;
  const nl = eol(before);
  const link = path.posix.relative(path.posix.dirname(KNOWLEDGE_FILE), file);
  // --paths: the files the finding applies to. context --budget gives a worker only the findings for its files.
  const paths = (opts.paths ?? []).map((p) => p.replace(/\\/g, '/').trim()).filter(Boolean);
  const line = `- [${path.posix.basename(file)}](${link}): ${opts.summary.trim().replace(/\s+/g, ' ')}${paths.length ? ` (paths: ${paths.join(', ')})` : ''}`;
  const lines = before.replace(/\s*$/, '').split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes(`](${link})`));
  if (at >= 0) lines[at] = line;
  else lines.push(line);
  put(knowledgePath, lines.join(nl) + nl);
  commit(`${file} ${at >= 0 ? 'updated' : 'added'} in ${KNOWLEDGE_FILE}.`);
  process.exit(0);
}

// ---------- every other command works on an existing ticket ----------
const t = findTicket(board, id);
if (!t) fail(`${id} is not on the board`);
const typed = typedOf(t);
const tier = requiredTier(typed);
const isCont = containerNow(t);
if (t.archived && !['show', 'context'].includes(cmd)) fail(`${id} is archived: its record is in ${ARCHIVE_FILE} and its note in ${ARCHIVE_NOTE_DIR}/. An archived ticket does not change.`);
// The standing rule sets the tier from type and points; a user tier_override wins (protocol 1.2).
const retier = () => {
  if (isCont || FIB.includes(t.points)) t.model = requiredTier(typedOf(t));
};
// A 1 point chore claimed on a large-tier model that is not listed for the chore's tier: the coordinator runs it.
const coordinatorRuns = (model) => !fitsTier(model, tier) && coordinatorMayRun(typed) && fitsTier(model, 'large');
const workerActor = (name, model) => ({ name, role: coordinatorRuns(model) ? 'coordinator' : 'worker', model: model ?? null, tier: model ? actorTier(model, coordinatorRuns(model) ? 'large' : tier) : null });
// A validator runs on the ticket's tier, at least "medium" (protocol 6.3.2); a model of a higher tier may too.
const validatorTier = () => (TIERS.indexOf(tier) > TIERS.indexOf('medium') ? tier : 'medium');
const fitsFrom = (model, want) => TIERS.slice(TIERS.indexOf(want)).some((k) => fitsTier(model, k));
// Whether this ticket needs a VALIDATION PASS before DONE (board.json "review").
const needsValidation = () => {
  const rv = reviewConfig(board);
  return rv.validator === 'required' && (Number(t?.points) || 0) >= rv.validator_min_points;
};

const clearClaim = () => {
  t.assignee = null;
  t.claimed_at = null;
  delete t.worker_model;
};
// Closes the open claim, or records one for a claim made before claims were kept.
function closeClaim(outcome) {
  t.claims ??= [];
  let c = t.claims.at(-1);
  if (!c || c.released_at) {
    c = { worker: t.assignee ?? null, model: t.worker_model ?? null, tier: t.worker_model ? actorTier(t.worker_model, tier) : null, claimed_at: toIso(t.claimed_at), released_at: null, outcome: null };
    t.claims.push(c);
  }
  c.released_at = nowIso();
  c.outcome = outcome;
}

// Frees this ticket's shared claim. force: also a claim of another developer (recover, after its lease ended).
function releaseClaim(force = false) {
  if (!store) return;
  try {
    store.transact((snap) => {
      const c = snap.claims[id];
      return c && (force || c.owner === me) ? { writes: { [`claims/${id}.json`]: null } } : {};
    }, `release ${id}`);
  } catch (e) {
    console.log(`Note: the shared claim of ${id} could not be released (${e.message.split('\n')[0]}); it ends with its lease.`);
  }
}
// verify renews the lease when less than half of it is left, so a working agent keeps its claim.
function renewQuietly() {
  if (!store) return;
  try {
    const c = store.snapshot().claims[id];
    if (!c || c.owner !== me || Date.parse(c.lease_until) - Date.now() > Number(shared.lease_hours) * 1800e3) return;
    store.transact((snap) => (snap.claims[id]?.owner === me ? { writes: { [`claims/${id}.json`]: { ...snap.claims[id], lease_until: leaseUntil(shared) } } } : {}), `renew ${id}`);
  } catch {}
}
// claim with worktrees: a git worktree on the ticket's branch, a copy of the board as it is now, and the claim
// made there (protocol 12.4). Every later command on the ticket runs in the worktree.
function claimInWorktree() {
  const prefix = { bug: 'fix', chore: 'chore' }[typed.type] ?? 'feature';
  const slug = String(t.title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '') || 'work';
  const branch = `${prefix}/${id}-${slug}`;
  const base = shared.worktree_dir ? path.resolve(root, shared.worktree_dir) : `${root}.worktrees`;
  const dir = path.join(base, id);
  const git = (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  if (fs.existsSync(dir)) fail(`${dir} already exists. Remove it, or record it with the ticket.`);
  const has = git('rev-parse', '-q', '--verify', `refs/heads/${branch}`).status === 0;
  const add = has ? git('worktree', 'add', dir, branch) : git('worktree', 'add', '-b', branch, dir, 'HEAD');
  if (add.status !== 0) fail(`git worktree add failed: ${add.stderr.trim()}`);
  // The board and the scripts as they are in this checkout, groomed and not yet committed included.
  for (const rel of ['docs/kanban', 'scripts']) fs.cpSync(path.join(root, rel), path.join(dir, rel), { recursive: true, force: true });
  const undo = () => {
    git('worktree', 'remove', '--force', dir);
    store.transact((snap) => (snap.worktrees[id] ? { writes: { [`worktrees/${id}.json`]: null } } : {}), `worktree ${id} removed`);
  };
  onFail.push(undo);
  tx(() => ({ writes: { [`worktrees/${id}.json`]: { ticket: id, path: dir, branch, owner: me, created_at: nowIso() } } }), `worktree ${id}`);
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'kanban', 'ticket.mjs'), ...process.argv.slice(2).filter((a) => a !== '--worktree')], { cwd: dir, encoding: 'utf8', env: { ...process.env, KANBAN_IN_WORKTREE: '1' } });
  process.stderr.write(r.stderr);
  if (r.status !== 0) fail(`the claim in the worktree was refused.`);
  onFail.length = 0;
  console.log(r.stdout.trim());
  console.log(`Work in ${dir} (branch ${branch}): edit files there and run commands from there. The board tools run there for ${id} by themselves. Once ${id} is DONE, the user merges ${branch}, then: ticket.mjs worktree ${id} --remove ...`);
  process.exit(0);
}

// GROOMING entries of a note, numbered 1..n in file order. Deleted ones ("## GROOMING (DELETED) ·") keep their number.
const groomingEntries = (text) => {
  const { lines, entries } = parseNote(text);
  return entries.filter((e) => e.type === 'GROOMING').map((e) => ({ ...e, lines, deleted: e.mark === 'DELETED' }));
};
const quote = (text) => text.split(/\r?\n/).map((l) => (l ? `> ${l}` : '>')).join('\n');

switch (cmd) {
  case 'show': {
    const active = tickets(board).filter((x) => x.status === 'IN_PROGRESS' && !isContainer(x, tickets(board)));
    console.log(JSON.stringify(t.archived ? { ...Object.keys(GROUPS).flatMap((g) => archive[g] ?? []).find((x) => x.id === id), archived: true } : t, null, 2));
    console.log(`\nTier: ${tier}${t.tier_override ? ' (user tier_override)' : ''}. Models listed for it in ${tierModels.source}: ${listed(tier)}.`);
    console.log(`Coordinator (large) models: ${listed('large')}.`);
    console.log(`In progress: ${active.map((x) => `${x.id} by ${x.assignee}`).join(', ') || 'none'}.`);
    if (isCont) console.log(`Container: its status and points are derived from ${kidsOf(id).length} children (protocol 4.1). ${t.status === 'REVIEW' ? `Every child is closed; close it with: ticket.mjs close ${id}` : ''}`);
    const gates = t.archived || CLOSED.includes(t.status) ? [] : userGates(t);
    if (gates.length) console.log(`Cannot be claimed yet:\n${gates.map((g) => `  - ${g}`).join('\n')}`);
    const note = readNote(root, id);
    const parsed = parseNote(note ?? '');
    const first = (e) => (e.mark ? '' : `: ${e.body.split(/\r?\n/).find((l) => l.trim())?.slice(0, 80) ?? ''}`);
    console.log(`STATE block: ${parsed.state ? parsed.state.header.replace(/^##\s*/, '') : 'none'}`);
    const grooming = parsed.entries.filter((e) => e.type === 'GROOMING');
    console.log(`GROOMING entries (for note --edit/--delete): ${grooming.length ? '' : 'none'}`);
    grooming.forEach((e, i) => console.log(`  ${i + 1}. ${e.header.replace(/^##\s*/, '')}${first(e)}`));
    console.log(`All entries (for note --supersedes ${id}#<n>): ${parsed.entries.length ? '' : 'none'}`);
    parsed.entries.forEach((e) => console.log(`  ${e.n}. ${e.header.replace(/^##\s*/, '')}`));
    break;
  }

  // The worker's whole reading pack in one bounded output (protocol 6.3).
  case 'context': {
    // --budget <tokens>: about 4 characters a token. It also keeps only the findings and digests that matter here.
    const budget = opts.budget === undefined ? null : Number(opts.budget);
    if (budget !== null && !(budget >= 500)) fail('--budget needs a number of tokens, 500 or more.');
    if (budget !== null && opts['max-chars'] !== undefined) fail('use --budget or --max-chars, not both.');
    const max = budget !== null ? budget * 4 : Number(opts['max-chars'] ?? 60_000);
    if (!(max >= 2000)) fail('--max-chars needs a number of 2000 or more.');
    const full = t.archived ? Object.keys(GROUPS).flatMap((g) => archive[g] ?? []).find((x) => x.id === id) ?? t : t;
    const chain = [];
    for (let p = findTicket(board, full.parent ?? ''); p && !chain.includes(p); p = findTicket(board, p.parent ?? '')) chain.unshift(p);
    const out = [`# Context pack: ${id} ${full.title ?? ''}`, '', `Generated by \`ticket.mjs context ${id}\`. It is the required reading for this ticket (protocol 6.3): read it top to bottom, then claim.`, ''];
    const PICK = ['id', 'title', 'description', 'status', 'points', 'model', 'order', 'parent', 'requires', 'design', 'adrs', 'context', 'acceptance', 'verify_cmd', 'handovers', 'blocked_reason', 'rework_count'];
    out.push('## Ticket', '', '```json', JSON.stringify(Object.fromEntries(PICK.filter((k) => full[k] !== undefined).map((k) => [k, full[k]])), null, 2), '```', '');
    const gates = CLOSED.includes(t.status) ? [] : userGates(full);
    if (gates.length) out.push('## Waiting on the user: do not start', '', ...gates.map((g) => `- ${g}`), '');
    if (refsOf(full).length || full.design?.na) {
      out.push('## Design', '');
      if (full.design?.na) out.push(`No design element: ${full.design.na}`, '');
      for (const r of refsOf(full)) {
        const e = elementsById.get(r);
        out.push(e ? `- \`${e.id}\` ${e.title} (${e.state}). Source: \`${e.source}\`${e.adr ? `. ADR ${e.adr}` : ''}${e.note ? `. ${e.note}` : ''}` : `- \`${r}\` is not in the design ledger.`);
      }
      if (refsOf(full).length) out.push('', 'Open each source file before you implement. Your PROGRESS entry needs a "Design check" section that says how the result matches it.', '');
    }
    const knowledge = current(knowledgePath);
    const knowledgeAt = out.length;
    let findings = (knowledge ?? '').split(/\r?\n/).filter((l) => /^\s*[-*]\s/.test(l));
    let otherFindings = 0;
    if (budget !== null) {
      // A finding is relevant when its "(paths: ...)" covers a file of the ticket, or its line names a file,
      // symbol, or ticket of this work. The others are counted, not printed.
      const files = [...(full.context?.files ?? []), ...(full.context?.entry_points ?? [])].map((f) => f.replace(/\\/g, '/'));
      const words = [...files, ...files.map((f) => path.posix.basename(f)), ...(full.context?.symbols ?? []), id, ...chain.map((p) => p.id), ...(full.requires ?? [])].filter((w) => String(w).length > 3);
      const relevant = (l) => {
        const globs = l.match(/\(paths: ([^)]*)\)\s*$/)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
        return globs.some((g) => files.some((f) => pathRe(g).test(f) || pathRe(f).test(g.replace(/\*.*$/, '')))) || words.some((w) => l.includes(w));
      };
      otherFindings = findings.filter((l) => !relevant(l)).length;
      findings = findings.filter(relevant);
    }
    if (findings.length || otherFindings) out.push(`## Knowledge index (${KNOWLEDGE_FILE})`, '', ...findings, ...(otherFindings ? [`- *${otherFindings} other finding${otherFindings === 1 ? '' : 's'} do not name this ticket's files; read ${KNOWLEDGE_FILE} if your work turns out to touch them.*`] : []), '', 'Open a finding when its line touches your work.', '');
    const knowledgeEnd = out.length;
    for (const p of chain) {
      const st = parseNote(readNote(root, p.id) ?? '').state;
      out.push(`## ${p.id} STATE: ${p.title ?? ''}`, '', st ? `*${st.header.replace(/^##\s*STATE\s*·?\s*/, '')}*\n\n${st.body}` : `*No STATE block. Tell the coordinator: ticket.mjs state ${p.id}.*`, '');
    }
    // Inherited notes give their live GROOMING, FLAG, and DECISION entries; the ticket's own note gives every live entry.
    const noteIds = [...new Set([...chain.map((p) => p.id), ...(full.handovers ?? []).filter((h) => h !== id), id])];
    const blocks = [];
    for (const nid of noteIds) {
      const parsed = parseNote(readNote(root, nid) ?? '');
      const own = nid === id;
      // Of the ticket's own CHECKPOINT entries only the last counts: it says where the work stands.
      const lastCheckpoint = own ? parsed.entries.filter((e) => e.type === 'CHECKPOINT').at(-1) : null;
      const live = parsed.entries.filter((e) => !e.mark && (own || ['GROOMING', 'FLAG', 'DECISION'].includes(e.type)) && (e.type !== 'CHECKPOINT' || e === lastCheckpoint));
      const skipped = parsed.entries.filter((e) => e.mark).length;
      if (own && parsed.state) blocks.push({ nid, own, text: `### ${nid} STATE\n\n${parsed.state.body}\n` });
      for (const e of live) blocks.push({ nid, own, text: `### ${nid} entry ${e.n}: ${e.header.replace(/^##\s*/, '')}\n\n${e.body}\n` });
      if (skipped) blocks.push({ nid, own, keep: true, text: `*${skipped} superseded or deleted entr${skipped === 1 ? 'y' : 'ies'} of ${nid} left out.*\n` });
    }
    const reqs = (full.requires ?? []).map((r) => {
      const last = parseNote(readNote(root, r) ?? '').entries.filter((e) => e.type === 'PROGRESS' && !e.mark).at(-1);
      // With a budget, a structured handover gives its Summary; the full entry stays one file away.
      const summary = budget !== null && last ? sectionText(last.body, 'Summary') : null;
      const text = summary ? `${summary}\n\n*Summary only. The full entry: ${HANDOVER_DIR}/${r}.md*` : last?.body;
      return `### ${r} (${findTicket(board, r)?.status ?? 'unknown'}): last PROGRESS entry\n\n${last ? `*${last.header.replace(/^##\s*/, '')}*\n\n${text}` : '*None.*'}\n`;
    });
    const fixed = () => out.join('\n').length + reqs.join('\n').length + 200;
    // Bound the output: drop the oldest inherited entries first, then the knowledge index.
    const dropped = new Map();
    while (fixed() + blocks.reduce((n, b) => n + b.text.length + 1, 0) > max) {
      const at = blocks.findIndex((b) => !b.own && !b.keep);
      if (at < 0) break;
      dropped.set(blocks[at].nid, (dropped.get(blocks[at].nid) ?? 0) + 1);
      blocks.splice(at, 1);
    }
    if (fixed() + blocks.reduce((n, b) => n + b.text.length + 1, 0) > max && knowledgeEnd > knowledgeAt) {
      out.splice(knowledgeAt, knowledgeEnd - knowledgeAt, `## Knowledge index`, '', `Left out to fit the size limit. Read ${KNOWLEDGE_FILE}.`, '');
    }
    out.push('## Notes', '', ...blocks.map((b) => b.text));
    for (const [nid, n] of dropped) out.push(`*${n} older entr${n === 1 ? 'y' : 'ies'} of ${nid} left out to fit the size limit; read ${HANDOVER_DIR}/${nid}.md if you need them.*`, '');
    if (reqs.length) out.push('## Requires', '', ...reqs);
    let text = out.join('\n');
    if (text.length > max) text = `${text.slice(0, max)}\n\n*Cut at ${max} characters. Raise --max-chars or read ${HANDOVER_DIR}/${id}.md.*`;
    console.log(text);
    break;
  }

  // Runs verify_cmd once, keeps the whole log on disk, and prints only what an agent needs (protocol 3.2, 3.3).
  // Extends the lease of this developer's shared claim (protocol 12.3).
  case 'renew': {
    if (!store) fail('renew is for the shared board state (ticket.mjs share init); a local claim has no lease.');
    const until = tx((snap) => {
      const c = snap.claims[id];
      if (!c) throw new StateError(`${id} has no shared claim to renew.`);
      if (c.owner !== me) throw new StateError(`${id} is claimed for ${c.owner}, not ${me}.`);
      const lease_until = leaseUntil(shared);
      return { writes: { [`claims/${id}.json`]: { ...c, lease_until } }, result: lease_until };
    }, `renew ${id}`);
    console.log(`${id}: lease until ${until}.`);
    break;
  }

  case 'verify': {
    if (isCont) fail(`${id} has children; verify its tasks.`);
    renewQuietly();
    if (!t.verify_cmd) fail(`${id} has no verify_cmd. The coordinator grooms one (protocol 3.1).`);
    const timeout = Number(opts.timeout ?? 1800);
    const tail = Number(opts.tail ?? 30);
    if (!(timeout > 0) || !(tail >= 0)) fail('--timeout needs seconds above 0, and --tail a number of lines.');
    const startedAt = Date.now();
    const r = spawnSync(t.verify_cmd, { cwd: root, shell: true, encoding: 'utf8', timeout: timeout * 1000, maxBuffer: 256 * 1024 * 1024, env: process.env, windowsHide: true });
    const secs = Math.round((Date.now() - startedAt) / 100) / 10;
    const at = nowIso();
    const output = [r.stdout, r.stderr].filter((s) => s && s.trim()).join('\n');
    const timedOut = r.error?.code === 'ETIMEDOUT';
    const ok = r.status === 0 && !r.error;
    const lines = output.split(/\r?\n/);
    const FAILING = /(?:^|\s)(?:not ok\b|FAIL(?:ED|URE|S)?\b|✗|✖|×|\w*Error:|AssertionError|error TS\d+|npm ERR!|panicked at|Traceback)/;
    const SUMMARY = /\b\d+\s+(?:passed|passing|failed|failing|tests?|suites?|skipped|pending|todo)\b|^#\s*(?:tests|pass|fail|suites)\b/i;
    const failing = ok ? [] : [...new Set(lines.filter((l) => FAILING.test(l)).map((l) => l.trim().slice(0, 200)))].slice(0, 20);
    const logRel = `${LOCAL_DIR}/logs/${id}-${at.replace(/[-:]/g, '')}.log`;
    fs.mkdirSync(path.join(root, LOCAL_DIR, 'logs'), { recursive: true });
    fs.mkdirSync(path.dirname(verifyRecord(id)), { recursive: true });
    fs.writeFileSync(path.join(root, logRel), `$ ${t.verify_cmd}\n# ${id} at ${at}, exit ${r.status ?? r.signal ?? r.error?.code}, ${secs}s (stdout, then stderr)\n\n${output}\n`);
    const record = { id, cmd: t.verify_cmd, ok, exit: r.status ?? null, timed_out: timedOut, at, seconds: secs, log: logRel, failing };
    fs.writeFileSync(verifyRecord(id), JSON.stringify(record, null, 2) + '\n');
    const out = [`${id} verify ${ok ? 'PASS' : 'FAIL'}${ok ? '' : timedOut ? ` (timed out after ${timeout}s)` : ` (exit ${r.status ?? r.error?.code ?? r.signal})`} in ${secs}s: ${t.verify_cmd}`];
    if (ok) out.push(...lines.filter((l) => SUMMARY.test(l)).slice(-5).map((l) => `  ${l.trim()}`));
    else {
      if (failing.length) out.push('Failing lines:', ...failing.map((l) => `  ${l}`));
      if (tail) out.push(`Last ${tail} lines:`, ...lines.filter((l) => l.trim()).slice(-tail).map((l) => `  ${l.slice(0, 300)}`));
    }
    out.push(`Full log: ${logRel}`);
    console.log(out.join('\n'));
    if (!ok) process.exitCode = 1;
    break;
  }

  // What the coordinator needs to review a ticket, in one output (protocol 3.3, 6.3.2).
  case 'review-pack': {
    const all = tickets(board);
    const out = [`# Review pack: ${id} ${t.title ?? ''}`, '', `${t.status}, tier ${tier}, ${t.points ?? '?'} pts, ${t.rework_count ?? 0} rework${t.rework_count === 1 ? '' : 's'}${t.rework_reasons?.length ? ` (${t.rework_reasons.join(', ')})` : ''}${t.done_by ? `, delivered by ${t.done_by}${t.done_by_model ? ` (${t.done_by_model})` : ''}` : ''}.`, ''];
    if (isCont) {
      const kids = kidsOf(id);
      out.push('## Children', '', ...kids.map((k) => `- ${k.id} ${k.status}: ${k.title ?? ''}`), '', t.status === 'REVIEW' ? `Every child is closed. Close it with: ticket.mjs close ${id} (Design and Knowledge lines).` : 'Not every child is closed yet.');
      console.log(out.join('\n'));
      break;
    }
    out.push('## Acceptance', '', ...(t.acceptance ?? []).map((a, i) => `${i + 1}. ${a}`), '');
    const last = parseNote(readNote(root, id) ?? '').entries.filter((e) => e.type === 'PROGRESS' && !e.mark).at(-1);
    const { handover, validation } = reviewRound(id);
    // With a validation, the validator has read the handover against the diff: a shorter handover is enough here.
    out.push('## Handover', '', last ? `*${last.header.replace(/^##\s*/, '')}*\n\n${cap(last.body, validation ? 3000 : 8000)}` : '*No PROGRESS entry yet.*', '');
    if (validation) out.push(`## Validation: ${validation.status ?? '?'}`, '', `*${validation.header.replace(/^##\s*/, '')}*`, '', cap(validation.body, 8000), '');
    else if (t.status === 'REVIEW' && handover && reviewConfig(board).validator !== 'off') out.push('## Validation', '', needsValidation() ? `None yet; DONE needs a PASS (board.json review). Dispatch ticket-validator-${validatorTier()} with "Validate ${id}."` : `None. Optional here (board.json review); a validator reads the diff so you do not have to: "Validate ${id}." to ticket-validator-${validatorTier()}.`, '');
    const v = readVerify(id);
    const claimedAt = (t.claims ?? []).at(-1)?.claimed_at ?? t.claimed_at;
    const rerun = v && handover && v.at >= handover.date;
    out.push('## Verify', '', v ? `Last run on this machine: ${v.ok ? 'PASS' : 'FAIL'} at ${v.at}${claimedAt && v.at < claimedAt ? ', before the last claim' : ''}${rerun ? ', after the handover' : ''}, ${v.seconds}s. Log: ${v.log}` : 'No run recorded on this machine.', rerun && v.ok ? 'Verify passed after the handover (protocol 3.3).' : `Rerun it after the handover before DONE (protocol 3.3): ticket.mjs verify ${id}`, '');
    // Files changed in the working tree (workers do not commit), and on the branch since --base.
    const git = (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
    const changed = new Set();
    for (const l of (git('status', '--porcelain=v1', '-uall').stdout ?? '').split(/\r?\n/).filter(Boolean)) changed.add(l.slice(3).split(' -> ').pop().replace(/^"|"$/g, ''));
    if (opts.base) {
      const r = git('diff', '--name-only', `${opts.base}...HEAD`);
      if (r.status !== 0) fail(`--base ${opts.base}: ${r.stderr.trim()}`);
      for (const f of r.stdout.split(/\r?\n/).filter(Boolean)) changed.add(f);
    }
    const scope = [...(t.context?.files ?? []), ...(t.context?.entry_points ?? [])].map(pathRe);
    const files = [...changed].filter((f) => !f.startsWith('docs/kanban/') && !f.startsWith(`${LOCAL_DIR}/`)).sort();
    const outside = files.filter((f) => !scope.some((re) => re.test(f)));
    out.push(`## Files changed (${files.length}${outside.length ? `, ${outside.length} outside context.files` : ''})`, '');
    out.push(...(files.length ? files.map((f) => `- ${f}${outside.includes(f) ? '  ← outside the ticket\'s context.files' : ''}`) : ['*None in the working tree.*']), '');
    const flags = (current(flagIndex) ?? '').split(/\r?\n/).filter((l) => new RegExp(`^\\|\\s*\`?${id}\`?\\s*\\|`).test(l));
    if (flags.length) out.push(`## Open flags (${flags.length}); the handover must address each`, '', ...flags, '');
    if (refsOf(t).length || t.design?.na) out.push('## Design', '', ...(t.design?.na ? [`No design element: ${t.design.na}`] : refsOf(t).map((r) => `- ${r} ${elementsById.get(r)?.title ?? '(not in the ledger)'}: ${elementsById.get(r)?.source ?? ''}`)), '', 'The DONE review needs a **Design** line (protocol 10.6).', '');
    const active = all.filter((x) => x.status === 'IN_PROGRESS' && !isContainer(x, all) && x.id !== id);
    if (active.length) out.push(`Also IN_PROGRESS: ${active.map((x) => x.id).join(', ')}; their edits may be in the files above.`, '');
    out.push(`Next: ticket.mjs review ${id} --outcome DONE, or --outcome REWORK --reason ${REWORK_REASONS.join('|')}.${needsValidation() && validation?.status !== 'PASS' ? ' DONE waits on a VALIDATION PASS.' : ''}`);
    console.log(out.join('\n'));
    break;
  }

  case 'claim': {
    need('worker', 'model');
    if (isCont) fail(`${id} is a ${typed.type} with children: its tasks are claimed, not the ${typed.type}. When every child is closed, the coordinator closes it with: ticket.mjs close ${id} (protocol 4.1).`);
    if (!['TODO', 'PAUSED'].includes(t.status)) fail(`${id} is ${t.status}; only TODO or PAUSED tickets can be claimed (protocol 1.3, 6.5).`);
    const notDone = (t.requires ?? []).filter((r) => findTicket(board, r)?.status !== 'DONE');
    if (notDone.length) fail(`${id} requires ${notDone.join(', ')}, which are not DONE (protocol 6.5 step 2).`);
    const all = tickets(board);
    // At most wip_limit tickets IN_PROGRESS on the whole board (default 1; only the user changes it).
    const others = all.filter((x) => x.status === 'IN_PROGRESS' && !isContainer(x, all));
    const wipLimit = Number.isInteger(board.wip_limit) && board.wip_limit > 0 ? board.wip_limit : 1;
    // With shared state the claims on the state branch count, per developer and for the team (protocol 12.3).
    if (!store && others.length >= wipLimit) fail(`${others.map((x) => `${x.id} (by ${x.assignee ?? 'none'})`).join(', ')} already IN_PROGRESS (wip_limit ${wipLimit}). Ask the user whether to PAUSE or ABANDON one (protocol 5.2).`);
    // Design drift gates (protocol 10.4, 10.5) and the user's open decisions (protocol 5.4).
    const gates = userGates(t);
    if (gates.length) fail(`${id} cannot be claimed yet:\n- ${gates.join('\n- ')}\nStop and report this; do not work around it.`);
    // Required reading starts with the STATE block of the story and the epic (protocol 6.2.1).
    for (let p = findTicket(board, t.parent ?? ''), n = 0; p && n < 5; p = findTicket(board, p.parent ?? ''), n++) {
      if (!parseNote(current(notePath(p.id)) ?? '').state) fail(`${p.id} has no STATE block, so ${id} has no current scope to read (protocol 6.2.1). The coordinator writes it with: ticket.mjs state ${p.id} --agent <name> --model <model-id> --body <file|->`);
    }
    // Lane order (protocol 4.2): the lowest "order" among the tickets that can start goes first.
    const ready = (x) => !isContainer(x, all) && x.type !== 'epic' && ['TODO', 'PAUSED'].includes(x.status) && (x.requires ?? []).every((r) => findTicket(board, r)?.status === 'DONE');
    const before = all.filter((x) => x.id !== id && ready(x) && typeof x.order === 'number' && (typeof t.order !== 'number' || x.order < t.order));
    if (before.length && !opts['out-of-order']) {
      fail(`${id}${typeof t.order === 'number' ? ` (order ${t.order})` : ' (no order)'} is not next in the lane: ${before.sort((a, b) => a.order - b.order).slice(0, 5).map((x) => `${x.id} (order ${x.order})`).join(', ')} can start first (protocol 4.2). Claim that one, or pass --out-of-order "<the user's reason>".`);
    }
    const fits = fitsTier(opts.model, tier);
    const own = coordinatorRuns(opts.model);
    if (!fits && !inline && !own) requireTier(opts.model, tier, `${id} (tier "${tier}")`);
    if ((opts.worktree || shared?.worktrees) && !inWorktree) {
      if (!store) fail('a worktree per claim needs the shared board state: ticket.mjs share init (--local for one machine).');
      claimInWorktree();
    }
    const actor = workerActor(opts.worker, opts.model);
    let lease = null;
    if (store) {
      // The shared claim first: it is the lock between developers (protocol 12.3).
      const files = t.context?.files ?? [];
      const branch = spawnSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || null;
      lease = leaseUntil(shared);
      tx((snap) => {
        const problem = claimProblem(snap, { id, owner: me, assignee: opts.worker, files }, shared, wipLimit);
        if (problem) throw new StateError(problem);
        return { writes: { [`claims/${id}.json`]: { ticket: id, owner: me, assignee: opts.worker, model: opts.model, tier, files, branch, worktree: inWorktree ? root : null, claimed_at: nowIso(), lease_until: lease } } };
      }, `claim ${id} by ${me}`);
      onFail.push(() => store.transact((snap) => (snap.claims[id]?.owner === me ? { writes: { [`claims/${id}.json`]: null } } : {}), `release ${id}`));
    }
    t.status = 'IN_PROGRESS';
    t.assignee = opts.worker;
    t.claimed_at = nowIso();
    t.worker_model = opts.model;
    t.started_at ??= t.claimed_at;
    t.claims = [...(t.claims ?? []), { worker: opts.worker, model: opts.model, tier: actor.tier, claimed_at: t.claimed_at, released_at: null, outcome: null, ...(before.length ? { out_of_order: opts['out-of-order'] } : {}) }];
    stamp(t, actor);
    saveBoard();
    commit(`${id} claimed by ${opts.worker} on ${opts.model} (tier ${tier}).${lease ? ` Shared claim for ${me} until ${lease}; every verify renews it (or: ticket.mjs renew ${id}).` : ''}`);
    if (own) console.log(`Note: the coordinator runs this 1 point chore itself (protocol 6.3.1). Hand it over with ticket.mjs handover when done.`);
    else if (!fits) console.log(`Note: ${opts.model} is not listed for tier "${tier}". The user approved it with KANBAN_INLINE; record that approval in the PROGRESS entry.`);
    break;
  }

  // A worker's checkpoint (protocol 6.5, 13.2): what is done, what is left, the next step, and the files touched,
  // written before the conversation is compacted. The ticket stays IN_PROGRESS; the context pack shows it.
  case 'checkpoint': {
    if (isCont || t.status !== 'IN_PROGRESS') fail(`${id} is ${t.status}; a checkpoint is for an IN_PROGRESS ticket.`);
    if (opts.worker && opts.worker !== t.assignee) fail(`${id} is claimed by ${t.assignee}, not ${opts.worker}.`);
    renewQuietly();
    const text = opts.json ? structuredCheckpoint() : body();
    appendEntry(id, formatHeader('CHECKPOINT', `${t.assignee ?? 'unknown'}${t.worker_model ? ` (${t.worker_model})` : ''}`), text);
    stamp(t, workerActor(t.assignee, t.worker_model));
    saveBoard();
    commit(`${id}: checkpoint written. After a compaction, read it again with: ticket.mjs context ${id}`);
    break;
  }

  // A validator's check of a REVIEW ticket (protocol 6.3.2): verify rerun after the handover, each acceptance
  // item against the diff, the design, scope, and flags. The coordinator reviews from this entry.
  case 'validation': {
    need('outcome', 'agent', 'model');
    const outcome = opts.outcome.toUpperCase();
    if (!['PASS', 'FAIL'].includes(outcome)) fail('--outcome must be PASS or FAIL.');
    if (isCont) fail(`${id} has children; its tasks are validated, not the ${typed.type}.`);
    if (t.status !== 'REVIEW') fail(`${id} is ${t.status}; only a REVIEW ticket is validated.`);
    const want = validatorTier();
    if (!fitsFrom(opts.model, want)) requireTier(opts.model, want, `Validating ${id} (tier "${tier}")`);
    const { handover } = reviewRound(id);
    if (!handover) fail(`${id} has no REVIEW handover (PROGRESS entry) to validate.`);
    const v = readVerify(id);
    if (!v || v.at < handover.date) fail(`a validation needs verify run after the handover of ${handover.date}. Run: node scripts/kanban/ticket.mjs verify ${id}`);
    if (outcome === 'PASS' && !v.ok) fail(`the verify run at ${v.at} failed (log ${v.log}). With a failing verify the validation is FAIL.`);
    const text = opts.json ? structuredValidation(outcome, v) : body();
    if (!opts.json && outcome === 'PASS' && designOn() && !hasLabel(text, 'Design check')) fail('a PASS validation needs a "**Design check**" section: each design element in design.refs compared with its source file (protocol 10.6).');
    appendEntry(id, formatHeader('VALIDATION', `${opts.agent} (${opts.model})`, outcome), text);
    stamp(t, { name: opts.agent, role: 'validator', model: opts.model, tier: tiersOfModel(opts.model, tierModels.models).filter((k) => TIERS.indexOf(k) >= TIERS.indexOf(want))[0] ?? want });
    saveBoard();
    commit(`${id} validation ${outcome}. ${outcome === 'PASS' ? 'The coordinator reviews it from this entry: ticket.mjs review-pack, then review.' : 'The coordinator sends it back with the findings (review --outcome REWORK), or asks for another validation.'}`);
    break;
  }

  case 'handover': {
    need('status');
    const status = opts.status.toUpperCase();
    if (!['REVIEW', 'PAUSED', 'BLOCKED', 'ABANDONED'].includes(status)) fail('--status must be REVIEW, PAUSED, BLOCKED, or ABANDONED.');
    if (t.status !== 'IN_PROGRESS' || isCont) fail(`${id} is ${t.status}; only an IN_PROGRESS ticket is handed over.`);
    if (opts.worker && opts.worker !== t.assignee) fail(`${id} is claimed by ${t.assignee}, not ${opts.worker}.`);
    if (status === 'BLOCKED' && !opts.reason) fail('BLOCKED needs --reason (protocol 5).');
    if (opts.json) bodyText = structuredHandover(status);
    // Design check (protocol 10.6): the worker compares the result with the design, in writing.
    if (status === 'REVIEW' && designOn() && !hasLabel(body(), 'Design check')) {
      fail(`a REVIEW handover needs a "**Design check**" section: for each design element in design.refs, how the result matches its source file, or "not applicable" with the design.na reason (protocol 10.6).`);
    }
    const who = `${t.assignee ?? 'unknown'}${t.worker_model ? ` (${t.worker_model})` : ''}`;
    appendEntry(id, formatHeader('PROGRESS', who, status), body());
    stamp(t, workerActor(t.assignee, t.worker_model));
    closeClaim(status);
    if (status === 'REVIEW') {
      // Who delivered it. These stay on the ticket after it is DONE (protocol 6.1).
      t.done_by = t.assignee ?? null;
      t.done_by_model = t.worker_model ?? null;
    }
    t.status = status;
    t.blocked_reason = status === 'BLOCKED' ? opts.reason : null;
    clearClaim();
    if (status === 'ABANDONED') dropFlagRows(id);
    saveBoard();
    commit(`${id} is ${status}.`);
    releaseClaim();
    break;
  }

  case 'note': {
    need('type', 'agent');
    const type = opts.type.toUpperCase();
    if (type === 'GROOMING') {
      const actor = coordinator('Grooming');
      const who = `${opts.agent} (${opts.model})`;
      if (opts.edit !== undefined || opts.delete !== undefined) {
        if (opts.edit !== undefined && opts.delete !== undefined) fail('use --edit or --delete, not both.');
        if (opts.supersedes || opts.link) fail('--supersedes and --link go with a new entry, not with --edit or --delete.');
        const deleting = opts.delete !== undefined;
        const n = Number(opts.edit ?? opts.delete);
        if (deleting && !opts.reason) fail('--delete needs --reason; the AMEND entry records why (protocol 6.2).');
        const text = current(notePath(id));
        const entries = text === null ? [] : groomingEntries(text);
        const e = entries[n - 1];
        if (!Number.isInteger(n) || !e) fail(`${id} has ${entries.length} GROOMING entr${entries.length === 1 ? 'y' : 'ies'}; --${deleting ? 'delete' : 'edit'} takes 1..${entries.length}. Run show ${id} to list them.`);
        if (e.deleted) fail(`GROOMING entry ${n} of ${id} is already deleted.`);
        if (e.mark) fail(`GROOMING entry ${n} of ${id} is superseded; it is history now.`);
        const nl = eol(text);
        const at = nowIso();
        const header = deleting ? e.header.replace(/^##\s*GROOMING/, '## GROOMING (DELETED)') : e.header;
        const replacement = deleting ? `*Removed: ${opts.reason.trim()}. The previous text is in the AMEND entry of ${at}.*` : body().trim();
        put(notePath(id), [...e.lines.slice(0, e.start), `${header}${nl}${nl}${replacement}${nl}`.replace(/\r?\n/g, nl), ...e.lines.slice(e.end)].join(''));
        const verb = deleting ? 'DELETED' : 'EDITED';
        appendEntry(
          id,
          formatHeader('AMEND', who, verb),
          [`GROOMING entry ${n} (\`${e.header.replace(/^##\s*/, '')}\`) was ${verb.toLowerCase()}.`, '', `**Reason:** ${opts.reason?.trim() || 'not given'}`, '', '**Previous text**', '', quote(e.body)].join('\n'),
        );
        stamp(t, actor);
        saveBoard();
        commit(`GROOMING entry ${n} of ${HANDOVER_DIR}/${id}.md ${verb.toLowerCase()}; AMEND entry added.`);
        break;
      }
      const header = formatHeader('GROOMING', who);
      const marked = (opts.supersedes ?? []).map((ref) => supersede(ref, header, id));
      appendEntry(id, header, body() + (marked.length ? `\n\n*Supersedes ${marked.join(', ')}.*` : ''));
      const linked = linkNote(id);
      stamp(t, actor);
      saveBoard();
      commit(`GROOMING entry added to ${HANDOVER_DIR}/${id}.md.${marked.length ? ` Superseded: ${marked.join(', ')}.` : ''}${linked}`);
    } else if (type === 'FLAG') {
      need('from', 'summary');
      if (opts.edit !== undefined || opts.delete !== undefined) fail('--edit and --delete work on GROOMING entries only.');
      if (!findTicket(board, opts.from)) fail(`--from ${opts.from} is not on the board`);
      const all = tickets(board);
      const active = all.find((x) => x.status === 'IN_PROGRESS' && !isContainer(x, all));
      const isWorker = !!active && active.assignee === opts.agent;
      const model = opts.model ?? (isWorker ? active.worker_model : null);
      // Marking another entry as superseded is the coordinator's call.
      if (opts.supersedes) coordinator('Superseding an entry');
      const header = formatHeader('FLAG', `from ${opts.from}`, `${opts.agent}${model ? ` (${model})` : ''}`);
      const marked = (opts.supersedes ?? []).map((ref) => supersede(ref, header, id));
      appendEntry(id, header, body() + (marked.length ? `\n\n*Supersedes ${marked.join(', ')}.*` : ''));
      const index = current(flagIndex) ?? '| Target | From | Summary | Note |\n|---|---|---|---|\n';
      const row = `| \`${id}\` | \`${opts.from}\` | ${opts.summary.replace(/\|/g, '\\|').replace(/\s+/g, ' ')} | [${id}.md](./${id}.md) |`;
      put(flagIndex, index.replace(/\s*$/, '') + eol(index) + row + eol(index));
      const linked = linkNote(id);
      stamp(t, { name: opts.agent, role: isWorker ? 'worker' : 'coordinator', model, tier: model ? actorTier(model, isWorker ? requiredTier(active) : 'large') : null });
      saveBoard();
      commit(`FLAG entry added to ${HANDOVER_DIR}/${id}.md and HANDOVERS.md.${linked}`);
    } else fail('--type must be GROOMING or FLAG. PROGRESS and REVIEW entries come from handover and review; STATE comes from state.');
    break;
  }

  // The STATE block of an epic or story note: what is true now (protocol 6.2.1).
  case 'state': {
    const actor = coordinator('Writing a STATE block');
    if (!['epic', 'story'].includes(typed.type)) fail(`${id} is a ${typed.type}. Only epic and story notes have a STATE block; a ${typed.type} is described by its GROOMING entry.`);
    const problems = stateProblems(body());
    const digest = digestLines(body());
    if (digest && digest.length > DIGEST_MAX_LINES) problems.push(`the Digest is ${digest.length} lines; keep it to ${DIGEST_MAX_LINES} or fewer`);
    if (problems.length) fail(`${problems.join('; ')}. A STATE block has **Scope**, **Order**, **Decisions in force**, and **Open for the user**; a story adds **Digest** before it is archived (protocol 6.2.1).`);
    put(notePath(id), withState(current(notePath(id)) ?? skeleton(id), formatHeader('STATE', `${opts.agent} (${opts.model})`), body()));
    if (!(t.handovers ?? []).includes(id)) t.handovers = [...(t.handovers ?? []), id];
    stamp(t, actor);
    saveBoard();
    commit(`STATE block of ${HANDOVER_DIR}/${id}.md written. It replaces the previous one; git keeps the history.`);
    break;
  }

  case 'review': {
    need('outcome', 'reviewer');
    const outcome = opts.outcome.toUpperCase();
    if (!['DONE', 'REWORK'].includes(outcome)) fail('--outcome must be DONE or REWORK.');
    if (isCont) fail(`${id} has children; close it with: ticket.mjs close ${id} (protocol 4.1).`);
    if (t.status !== 'REVIEW') fail(`${id} is ${t.status}; only a REVIEW ticket is reviewed.`);
    // Why a ticket goes back, so stats can say which cause to fix at grooming.
    const reason = opts.reason?.toLowerCase();
    if (outcome === 'REWORK' && !REWORK_REASONS.includes(reason ?? '')) fail(`REWORK needs --reason ${REWORK_REASONS.join('|')}: what the work missed. ticket.mjs stats counts them.`);
    if (outcome === 'DONE' && opts.reason) fail('--reason goes with --outcome REWORK.');
    const actor = coordinator('Review', opts.reviewer);
    if (outcome === 'DONE') {
      // Design line (protocol 10.6), and for a story the Knowledge line and the epic STATE (6.7, 6.2.1).
      if (designOn() && !hasLabel(body(), 'Design')) fail('a DONE review needs a "**Design**" line: what the coordinator compared with the design sources, and the result (protocol 10.6).');
      if (t.design?.stale) fail(`design source ${t.design.stale.source} changed while ${id} was open. Check the work against it, then run: ticket.mjs groom ${id} --design-reviewed "<text>"`);
      if (t.design?.pending) fail(`${id} has no design link. Give it one before it closes: ticket.mjs groom ${id} --design-ref <D-ID> | --design-na "<reason>" (protocol 10.3).`);
      if (needsValidation()) {
        const { validation } = reviewRound(id);
        if (validation?.status !== 'PASS') {
          const rv = reviewConfig(board);
          fail(
            `${id} (${t.points} points) needs a VALIDATION PASS after its last handover before DONE (board.json review.validator "${rv.validator}", from ${rv.validator_min_points} points; protocol 6.3.2). ` +
              (validation ? `The last validation is ${validation.status}: send it back with --outcome REWORK and its findings, or ask for another validation.` : `Dispatch ticket-validator-${validatorTier()} with "Validate ${id}."`),
          );
        }
      }
      if (typed.type === 'story') {
        knowledgeLine(body(), 'a story review');
        epicStateGate(t, typed);
      }
    }
    appendEntry(id, formatHeader('REVIEW', `${opts.reviewer} (${opts.model})`, outcome), outcome === 'REWORK' ? `**Rework reason:** ${reason}\n\n${body()}` : body());
    t.status = outcome === 'DONE' ? 'DONE' : 'TODO';
    if (outcome === 'DONE') {
      t.done_at = nowIso();
      dropFlagRows(id);
    } else {
      t.rework_count = (t.rework_count ?? 0) + 1;
      t.rework_reasons = [...(t.rework_reasons ?? []), reason];
    }
    stamp(t, actor);
    saveBoard();
    if (outcome === 'DONE') markBuilt();
    commit(`${id} is ${t.status}.`);
    break;
  }

  // The git worktree of a ticket (protocol 12.4): where it is, or --remove once its branch is merged.
  case 'worktree': {
    if (!store) fail('worktrees need the shared board state: ticket.mjs share init ...');
    const w = store.snapshot().worktrees[id];
    if (!w) fail(`${id} has no worktree.`);
    if (!opts.remove) {
      console.log(`${id} is worked in ${w.path} (branch ${w.branch}, ${w.owner}, since ${w.created_at}).`);
      break;
    }
    coordinator('Removing a worktree');
    if (fs.existsSync(w.path)) {
      const r = spawnSync('git', ['-C', root, 'worktree', 'remove', w.path], { encoding: 'utf8' });
      if (r.status !== 0) fail(`git worktree remove refused: ${r.stderr.trim()} Commit or discard its changes first (the branch ${w.branch} stays).`);
    }
    tx((snap) => (snap.worktrees[id] ? { writes: { [`worktrees/${id}.json`]: null } } : {}), `worktree ${id} removed`);
    console.log(`${id}: worktree ${w.path} removed; the branch ${w.branch} stays.`);
    break;
  }

  // A story's proof (protocol 11.5): --submit starts the run; without it, the run and its approvals.
  case 'proof': {
    if (typed.type !== 'story') fail(`proof is for a story; ${id} is a ${typed.type}.`);
    if (!team.exists) fail(`story proof needs ${TEAM_FILE}: the developers who approve it (protocol 11.1).`);
    if (opts.submit) {
      coordinator('Submitting story proof');
      if (!t.proof_cmd) fail(`${id} has no proof_cmd. Groom it with --proof-cmd "<the command that runs its UAT scenarios>" (protocol 11.5).`);
      const open = kidsOf(id).filter((x) => !CLOSED.includes(x.status));
      if (open.length) fail(`${id} has tickets that are not closed: ${open.map((x) => `${x.id} (${x.status})`).join(', ')}. Proof runs once every ticket of the story is DONE.`);
      if (t.status === 'DONE') fail(`${id} is already DONE.`);
      const was = loadProof(root, id);
      if (['running', 'requested'].includes(was?.status)) fail(`PROOF-${id} run ${was.run} is still ${was.status}. Check it with: ticket.mjs proof ${id}`);
      const r = spawnSync(process.execPath, [path.join(here, 'proof.mjs'), 'start', id], { cwd: root, encoding: 'utf8' });
      if (r.status !== 0) fail((r.stderr || r.stdout).trim());
      console.log(r.stdout.trim());
      process.exit(0);
    }
    const manifest = loadProof(root, id);
    const pt = proofTally(manifest, readVotes(root, proofCard(id), team), team, settings(root, team));
    // A request for changes becomes a task under the story, once (the coordinator records it).
    const recorded = new Set((manifest?.change_tickets ?? []).map((c) => `${c.voter}@${c.at}`));
    const fresh = pt.state === 'changes' ? pt.changes.filter((c) => !recorded.has(`${c.voter}@${c.at}`)) : [];
    if (!fresh.length || !opts.agent) {
      console.log(proofSummary(id, pt, manifest));
      if (fresh.length) console.log(`The coordinator records the requested changes as tasks with: ticket.mjs proof ${id} --agent <name> --model <model-id>`);
      process.exit(0);
    }
    const actor = coordinator('Recording requested changes');
    const made = [];
    for (const c of fresh) {
      const first = String(c.comment || 'changes requested').split(/\r?\n/)[0].slice(0, 80);
      const media = (manifest.scenarios ?? []).flatMap((s) => (s.media ?? []).filter((m) => m.kind === 'screenshot').map((m) => `${manifest.media_dir}/${m.file}`)).slice(0, 5);
      const { rec } = newTicket('task', {
        title: `Proof changes: ${first}`,
        parent: id,
        description: [`${c.voter} requested changes to ${id} proof run ${manifest.run} (${c.at}):`, c.comment || '(no comment)', ...(manifest.link ? [`Run: ${manifest.link}`] : []), ...(media.length ? [`Screenshots: ${media.join(', ')}`] : [])].join('\n'),
      }, actor);
      made.push(rec.id);
      (manifest.change_tickets ??= []).push({ voter: c.voter, at: c.at, ticket: rec.id });
    }
    put(proofFile(root, id), JSON.stringify(manifest, null, 2) + '\n');
    saveBoard();
    commit(`${proofSummary(id, pt, manifest)} Created ${made.join(', ')} in BACKLOG under ${id}; groom ${made.length === 1 ? 'it' : 'them'}, and submit the proof again once ${made.length === 1 ? 'it is' : 'they are'} DONE.`);
    break;
  }

  // Closes an epic or a story with children, once every child is closed (protocol 4.1, 8.2).
  case 'close': {
    const actor = coordinator('Closing a story or epic');
    if (!isCont) fail(`${id} has no children. ${typed.type === 'epic' ? 'An epic without children has nothing to close.' : `It is reviewed like a task: ticket.mjs review ${id}`}`);
    const openKids = kidsOf(id).filter((x) => !CLOSED.includes(x.status));
    if (openKids.length) fail(`${id} has children that are not DONE or ABANDONED: ${openKids.map((x) => `${x.id} (${x.status})`).join(', ')}.`);
    if (t.status === 'DONE') fail(`${id} is already DONE.`);
    if (!kidsOf(id).some((x) => x.status === 'DONE')) fail(`every child of ${id} is ABANDONED. Abandon it with: ticket.mjs status ${id} --to ABANDONED --reason "<why>"`);
    if (designOn() && !hasLabel(body(), 'Design')) fail(`closing ${id} needs a "**Design**" line: the design elements it covered, compared with their source files, and the result (protocol 10.6).`);
    if (t.design?.pending || t.design?.stale) fail(`${id} ${t.design.pending ? 'has no design link' : `was groomed against an older ${t.design.stale.source}`}. Fix it before it closes: ticket.mjs groom ${id} ${t.design.pending ? '--design-ref <D-ID> | --design-na "<reason>"' : '--design-reviewed "<text>"'} (protocol 10).`);
    knowledgeLine(body(), `closing ${id}`);
    epicStateGate(t, typed);
    // A story with proof closes once the developers approved its latest proof run (protocol 11.5).
    if (typed.type === 'story' && (t.proof_cmd || board.proof?.required)) {
      if (!t.proof_cmd) fail(`${id} needs proof before it closes (board.json proof.required). Groom it with --proof-cmd "<the command that runs its UAT scenarios>".`);
      if (!team.exists) fail(`${id} has a proof_cmd, and proof needs the developers' approval: ${TEAM_FILE} lists them.`);
      const pt = proofTally(loadProof(root, id), readVotes(root, proofCard(id), team), team, settings(root, team));
      if (pt.state !== 'approved') fail(`${id} closes once the developers approved its proof (protocol 11.5). Now: ${proofSummary(id, pt)}`);
    }
    appendEntry(id, formatHeader('REVIEW', `${opts.agent} (${opts.model})`, 'DONE'), body());
    t.status = 'DONE';
    t.done_at = nowIso();
    t.done_by = opts.agent;
    t.done_by_model = opts.model;
    dropFlagRows(id);
    stamp(t, actor);
    saveBoard();
    markBuilt();
    commit(`${id} is DONE. Stop and ask the user before you commit, push, or start the next ${typed.type} (protocol 8.2).${typed.type === 'story' ? ` Archive its children with: ticket.mjs archive ${id}` : ''}`);
    break;
  }

  // Moves closed tickets off the board: the record to the archive file, the note to handovers/archive/ (protocol 6.6).
  case 'archive': {
    coordinator('Archiving');
    let targets;
    if (isCont) {
      if (typed.type !== 'story') fail(`archive takes a DONE story (its closed children move), or a closed chore, bug, or story without children. ${id} is an epic.`);
      if (t.status !== 'DONE') fail(`${id} is ${t.status}; only the children of a DONE story are archived.`);
      const digest = digestLines(parseNote(current(notePath(id)) ?? '').state?.body ?? '');
      if (!digest?.length) fail(`${id} has no Digest. Before its children leave the board, its STATE block gets a "**Digest**" section of at most ${DIGEST_MAX_LINES} lines: what was built, decisions, traps (protocol 6.6). Write it with: ticket.mjs state ${id} ...`);
      if (digest.length > DIGEST_MAX_LINES) fail(`the Digest of ${id} is ${digest.length} lines; keep it to ${DIGEST_MAX_LINES} or fewer.`);
      targets = kidsOf(id).filter((x) => CLOSED.includes(x.status) && !x.archived && !isContainer(x, tickets(board)));
      if (!targets.length) fail(`${id} has no closed child left to archive.`);
    } else {
      if (!CLOSED.includes(t.status)) fail(`${id} is ${t.status}; only DONE or ABANDONED tickets are archived.`);
      if (findTicket(board, t.parent ?? '') && typedOf(findTicket(board, t.parent)).type === 'story') fail(`${id} belongs to ${t.parent}. Archive the story instead: ticket.mjs archive ${t.parent}`);
      targets = [typed];
    }
    moveToArchive(targets);
    saveBoard();
    commit(`${targets.length} ticket${targets.length === 1 ? '' : 's'} archived (${targets.map((x) => x.id).join(', ')}). Records: ${ARCHIVE_FILE}. Notes: ${ARCHIVE_NOTE_DIR}/.`);
    break;
  }

  case 'recover': {
    need('coordinator');
    if (store) {
      const f = store.fetch();
      const c = store.snapshot().claims[id];
      if (!f.ok) fail(`cannot reach the shared state to check ${id}'s claim: ${f.error}`);
      if (live(c) && c.owner !== me) fail(`${id} is claimed by ${c.assignee} for ${c.owner} until ${c.lease_until}: their agent may still be working. Ask ${c.owner}, or wait for the lease to end.`);
      // Another checkout's expired claim: this board never saw it IN_PROGRESS. Free it on the state branch.
      if (c && t.status !== 'IN_PROGRESS') {
        coordinator('Recovery', opts.coordinator);
        releaseClaim(true);
        console.log(`${id}: the expired claim of ${c.assignee} for ${c.owner} (lease ended ${c.lease_until}) is released. Their edits are in their checkout${c.branch ? ` (branch ${c.branch})` : ''}.`);
        process.exit(0);
      }
    }
    if (t.status !== 'IN_PROGRESS' || isCont) fail(`${id} is ${t.status}; only an IN_PROGRESS claim is recovered.`);
    const actor = coordinator('Recovery', opts.coordinator);
    const git = (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' }).stdout?.trim() || '(none)';
    const text = [
      `Recovered from orphaned claim by \`${t.assignee ?? 'unknown'}\`${t.worker_model ? ` on ${t.worker_model}` : ''}, claimed at ${t.claimed_at ?? 'unknown'}. The edits were kept; the next worker resumes from them.`,
      '',
      '**Files changed** (uncommitted, from `git status --short`)',
      '```',
      git('status', '--short'),
      '```',
      '',
      '**Diff stat**',
      '```',
      git('diff', '--stat'),
      '```',
    ].join('\n');
    appendEntry(id, formatHeader('PROGRESS', `${opts.coordinator} (${opts.model})`, 'PAUSED'), text);
    closeClaim('PAUSED');
    t.status = 'PAUSED';
    clearClaim();
    stamp(t, actor);
    saveBoard();
    commit(`${id} recovered and PAUSED.`);
    releaseClaim(true);
    break;
  }

  case 'groom': {
    const actor = coordinator('Grooming');
    // After a design source changed, the coordinator confirms the ticket against it. Any open status.
    // So is giving a ticket its design link: neither changes what the worker was told to build.
    const DESIGN_ONLY = ['design-reviewed', 'design-ref', 'design-na', 'adr', 'agent', 'model'];
    const onlyDesignReview = Object.keys(opts).some((k) => k.startsWith('design-')) && Object.keys(opts).every((k) => DESIGN_ONLY.includes(k)) && !CLOSED.includes(t.status);
    if (!onlyDesignReview && !['BACKLOG', 'TODO', 'PAUSED', 'BLOCKED'].includes(t.status) && !isCont) {
      fail(`${id} is ${t.status}. Groom a BACKLOG, TODO, PAUSED, or BLOCKED ticket; an IN_PROGRESS ticket belongs to its worker, and REVIEW, DONE, and ABANDONED are history.`);
    }
    if (isCont && CLOSED.includes(t.status)) fail(`${id} is ${t.status}; it is history.`);
    const GROOM_FIELDS = ['points', 'order', 'context', 'acceptance', 'verify_cmd', 'proof_cmd', 'requires', 'handovers', 'design', 'adrs'];
    const fields = opts.json ? readJson(opts.json) : {};
    for (const k of Object.keys(fields)) if (!GROOM_FIELDS.includes(k)) fail(`groom sets ${GROOM_FIELDS.join(', ')}; change "${k}" with edit.`);
    if (opts.points !== undefined) fields.points = opts.points;
    if (opts.order !== undefined) fields.order = opts.order;
    const ctx = { file: 'files', symbol: 'symbols', 'entry-point': 'entry_points', query: 'codegraph_queries' };
    for (const [flag, key] of Object.entries(ctx)) if (opts[flag]) (fields.context ??= {})[key] = opts[flag];
    if (opts.acceptance) fields.acceptance = opts.acceptance;
    if (opts['verify-cmd'] !== undefined) fields.verify_cmd = opts['verify-cmd'];
    if (opts['proof-cmd'] !== undefined) fields.proof_cmd = opts['proof-cmd'];
    if (opts.requires) fields.requires = opts.requires;
    if (opts.handover) fields.handovers = opts.handover;
    if (opts['design-ref'] && opts['design-na'] !== undefined) fail('use --design-ref or --design-na, not both.');
    if (opts['design-ref']) fields.design = { refs: opts['design-ref'] };
    if (opts['design-na'] !== undefined) fields.design = { na: opts['design-na'] };
    if (opts.adr) fields.adrs = opts.adr;
    if (!Object.keys(fields).length && !hasBody() && opts['design-reviewed'] === undefined) fail('groom needs at least one field flag, --json, or a GROOMING entry (--body or --text).');

    const strings = (k, v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : fail(`${k} must be a list of strings.`));
    if (fields.points !== undefined) {
      if (isCont) fail(`${id} has children, so its points are their sum (protocol 4.1). Estimate the children.`);
      t.points = points(fields.points);
    }
    if (fields.order !== undefined) {
      const n = fields.order === null || fields.order === 'none' || fields.order === '' ? null : Number(fields.order);
      if (n !== null && !Number.isFinite(n)) fail(`order must be a number, or "none" to clear it, not "${fields.order}".`);
      t.order = n;
    }
    if (fields.context !== undefined) {
      if (!fields.context || typeof fields.context !== 'object' || Array.isArray(fields.context)) fail('context must be an object.');
      t.context = { ...(t.context ?? {}) };
      for (const [k, v] of Object.entries(fields.context)) t.context[k] = strings(`context.${k}`, v);
    }
    if (fields.acceptance !== undefined) t.acceptance = strings('acceptance', fields.acceptance);
    if (fields.verify_cmd !== undefined) t.verify_cmd = String(fields.verify_cmd);
    if (fields.proof_cmd !== undefined) {
      // The command that runs a story's UAT scenarios and records them (protocol 11.5).
      if (typed.type !== 'story') fail(`proof_cmd is for a story: its UAT scenarios, run once its tickets are done. ${id} is a ${typed.type}.`);
      t.proof_cmd = fields.proof_cmd === null || fields.proof_cmd === 'none' || fields.proof_cmd === '' ? null : String(fields.proof_cmd);
    }
    if (fields.requires !== undefined) {
      t.requires = strings('requires', fields.requires);
      for (const r of t.requires) if (r === id || !findTicket(board, r)) fail(`requires: ${r} ${r === id ? 'is this ticket' : 'is not on the board'}.`);
    }
    if (fields.handovers !== undefined) {
      t.handovers = strings('handovers', fields.handovers);
      // A note that is listed before its first entry exists gets an empty file, so one command is enough.
      for (const h of t.handovers) {
        if (current(notePath(h)) !== null || fs.existsSync(archivedNotePath(h))) continue;
        if (!findTicket(board, h)) fail(`handovers: ${h} is not a ticket on the board, and handovers/${h}.md does not exist.`);
        put(notePath(h), skeleton(h));
      }
    }
    if (fields.design !== undefined) {
      const d = fields.design;
      if (d !== null && (typeof d !== 'object' || Array.isArray(d))) fail('design must be { "refs": [...] } or { "na": "<reason>" }.');
      if (d?.refs !== undefined) for (const r of strings('design.refs', d.refs)) if (!elementsById.has(r)) fail(`design.refs: ${r} is not in ${DESIGN_FILE}. Add it with: ticket.mjs element new --title ... --source ...`);
      if (d?.na !== undefined && !(typeof d.na === 'string' && d.na.trim())) fail('design.na needs the reason the ticket implements no design element.');
      // Setting the design link again is a regroom, but a stale mark is cleared only by --design-reviewed.
      t.design = d === null ? null : { ...(d.refs?.length ? { refs: d.refs } : {}), ...(d.na ? { na: d.na.trim() } : {}), ...(t.design?.stale ? { stale: t.design.stale } : {}) };
    }
    if (fields.adrs !== undefined) {
      t.adrs = strings('adrs', fields.adrs);
      for (const a of t.adrs) if (!adrInfo(root, adr, a).file) fail(`adrs: no file in ${adr.dir}/ matches "${a}" (board.json "adr.dir").`);
    }
    if (opts['design-reviewed'] !== undefined) {
      if (!t.design?.stale) fail(`${id} has no stale design mark to clear.`);
      const { stale, ...restDesign } = t.design;
      t.design = restDesign;
      appendEntry(id, formatHeader('AMEND', `${opts.agent} (${opts.model})`, 'EDITED'), [`Design source \`${stale.source}\` changed (re-recorded ${stale.at}). The ticket was checked against the new version.`, '', `**Result:** ${opts['design-reviewed'].trim()}`].join('\n'));
    }
    retier();
    if (hasBody()) appendEntry(id, formatHeader('GROOMING', `${opts.agent} (${opts.model})`), body());
    // The ticket's own note, once it exists, is always listed (protocol 3.1).
    if (current(notePath(id)) !== null && !(t.handovers ?? []).includes(id)) t.handovers = [id, ...(t.handovers ?? [])];
    stamp(t, actor);

    let summary = `${id} groomed (tier ${t.model ?? 'not set'}).`;
    if (t.status === 'BACKLOG' && !isCont) {
      // The same checks render-board.mjs makes for a TODO ticket. An epic needs only its estimate.
      const problems = FIB.includes(t.points) ? [] : [`points must be one of ${FIB.join(', ')}`];
      if (typed.type !== 'epic') {
        problems.push(...groomingProblems(typedOf(t), { noteText: (x) => current(notePath(x)), hasIndex, design: { on: designOn(), ids: new Set(elementsById.keys()) } }));
        if (t.points >= 13) problems.push(`${t.points} pts is too large; split it${typed.type === 'story' ? ' into tasks' : ''}`);
      }
      if (problems.length) summary += ` It stays in BACKLOG until the Definition of Groomed passes (protocol 3.1):\n- ${problems.join('\n- ')}`;
      else {
        t.status = 'TODO';
        summary = `${id} groomed and moved to TODO (tier ${t.model}).`;
      }
    } else if (isCont) summary = `${id} groomed. Its status and points follow its children (protocol 4.1).`;
    // Acceptance that postpones part of the work passes review against itself. Name the ticket or ADR that owns it.
    const POSTPONES = /\b(later|for now|not (?:yet )?(?:shown|built|done|included)|placeholder|tbd|no ticket yet|follow-?up|out of scope)\b/i;
    const owner = /\b[A-Z]+-\d+\b|\bADR\b/;
    const vague = (t.acceptance ?? []).map((a, i) => [i + 1, a]).filter(([, a]) => POSTPONES.test(a) && !owner.test(a));
    if (vague.length) summary += `\nWarning: acceptance that postpones work without naming the ticket or ADR that owns it (protocol 3.1):\n${vague.map(([n, a]) => `- ${n}. ${a}`).join('\n')}`;
    saveBoard();
    commit(summary);
    break;
  }

  case 'edit': {
    const actor = coordinator('Editing a ticket');
    need('reason');
    const fields = opts.json ? readJson(opts.json) : {};
    for (const s of opts.set ?? []) {
      const m = s.match(/^([A-Za-z_][\w.]*)=(.*)$/s);
      if (!m) fail(`--set needs <field>=<value>, not "${s}".`);
      let value = m[2];
      try {
        value = JSON.parse(m[2]);
      } catch {}
      fields[m[1]] = value;
    }
    if (!Object.keys(fields).length) fail('edit needs --set <field>=<value> or --json <file|->.');
    const velocityField = 'claim, handover, and review write it (protocol 6.1)';
    const STATE = {
      id: 'IDs never change (protocol 9.1)',
      type: 'the type follows the board.json group; create a new ticket instead',
      status: 'use claim, handover, review, close, recover, or status',
      assignee: 'claim and handover set it',
      claimed_at: 'claim and handover set it',
      worker_model: 'claim and handover set it',
      claims: 'claim, handover, and recover keep it',
      blocked_reason: 'handover --status BLOCKED --reason sets it, and status --to TODO clears it',
      created_at: 'ticket.mjs stamps it',
      updated_at: 'ticket.mjs stamps it',
      last_actor: 'ticket.mjs stamps it',
      started_at: velocityField,
      done_at: velocityField,
      done_by: velocityField,
      done_by_model: velocityField,
      rework_count: velocityField,
      stamps_backfilled: 'migrate.mjs sets it',
      archived: 'archive sets it',
      model: 'the standing tier rule sets it from type and points (protocol 1.2)',
      tier_override: 'only the user writes it (protocol 1.2)',
    };
    const getPath = (obj, keys) => keys.reduce((o, k) => (o == null ? undefined : o[k]), obj);
    const changes = [];
    const oldParent = t.parent;
    for (const [key, value] of Object.entries(fields)) {
      const keys = key.split('.');
      if (STATE[keys[0]]) fail(`edit does not change "${keys[0]}": ${STATE[keys[0]]}.`);
      if (keys[0] === 'points' && isCont) fail(`edit does not change "points" of ${id}: it has children, so its points are their sum (protocol 4.1).`);
      if (keys[0] === 'design') fail('edit does not change "design": set the link with groom --design-ref | --design-na, and clear a stale mark with groom --design-reviewed (protocol 10).');
      const before = getPath(t, keys);
      let o = t;
      for (const k of keys.slice(0, -1)) o = o[k] && typeof o[k] === 'object' ? o[k] : (o[k] = {});
      o[keys.at(-1)] = value;
      changes.push(`- \`${key}\`: ${JSON.stringify(before ?? null)} → ${JSON.stringify(value)}`);
    }
    if (t.points !== null && t.points !== undefined && fields.points !== undefined) t.points = points(t.points);
    if (t.parent !== oldParent) {
      const from = oldParent && findTicket(board, oldParent);
      const to = t.parent && findTicket(board, t.parent);
      if (t.parent && !to) fail(`parent ${t.parent} is not on the board.`);
      if (from) from.children = (from.children ?? []).filter((c) => c !== id);
      if (to) to.children = [...new Set([...(to.children ?? []), id])];
      for (const p of [from, to]) if (p) stamp(p, actor);
    }
    retier();
    appendEntry(id, formatHeader('AMEND', `${opts.agent} (${opts.model})`, 'EDITED'), ['**Fields changed**', ...changes, '', `**Reason:** ${opts.reason.trim()}`].join('\n'));
    stamp(t, actor);
    saveBoard();
    commit(`${id} edited: ${Object.keys(fields).join(', ')}.`);
    break;
  }

  case 'status': {
    const actor = coordinator('A status change');
    need('to');
    const to = opts.to.toUpperCase();
    const from = t.status;
    // A container follows its children. The one hand move is ABANDONED, once every child is closed.
    const MOVES = isCont
      ? { ABANDONED: STATUSES_OPEN() }
      : typed.type === 'epic'
        ? { BACKLOG: ['TODO'], TODO: ['BACKLOG'], ABANDONED: ['BACKLOG', 'TODO'] }
        : { BACKLOG: ['TODO', 'PAUSED', 'BLOCKED'], TODO: ['BACKLOG', 'PAUSED', 'BLOCKED'], ABANDONED: ['BACKLOG', 'TODO', 'PAUSED', 'BLOCKED', 'REVIEW'] };
    const HINT = {
      IN_PROGRESS: 'a worker claims it with claim',
      REVIEW: 'the worker hands it over with handover --status REVIEW',
      PAUSED: 'the worker hands it over, or the coordinator recovers an orphaned claim with recover',
      BLOCKED: 'the worker hands it over with handover --status BLOCKED',
      DONE: isCont || typed.type === 'epic' ? `the coordinator closes it with close ${id}, once every child is closed` : 'the coordinator reviews it with review --outcome DONE',
      ...(isCont ? { BACKLOG: 'it follows its children (protocol 4.1)', TODO: 'it follows its children (protocol 4.1)' } : {}),
    };
    if (from === to) fail(`${id} is already ${to}.`);
    if (!MOVES[to]) fail(`status does not set ${to}${HINT[to] ? `: ${HINT[to]}` : ''}.`);
    if (!MOVES[to].includes(from)) {
      fail(`${id} cannot move from ${from} to ${to} with status.${from === 'IN_PROGRESS' && !isCont ? ' Its worker hands it over first, or recover the orphaned claim (protocol 5.3).' : ''}`);
    }
    if (to === 'ABANDONED' && !opts.reason) fail('ABANDONED needs --reason (protocol 5).');
    if (isCont) {
      const openKids = kidsOf(id).filter((x) => !CLOSED.includes(x.status));
      if (openKids.length) fail(`${id} has children that are not DONE or ABANDONED: ${openKids.map((x) => `${x.id} (${x.status})`).join(', ')}. Close or abandon them first.`);
    }
    t.status = to;
    t.blocked_reason = null;
    if (to === 'ABANDONED') dropFlagRows(id);
    appendEntry(id, formatHeader('AMEND', `${opts.agent} (${opts.model})`, to), [`Status ${from} → ${to}.`, '', `**Reason:** ${opts.reason?.trim() || 'not given'}`].join('\n'));
    stamp(t, actor);
    saveBoard();
    commit(`${id} is ${to}.`);
    break;
  }
}

// handover --json: the handover as fields; the PROGRESS entry is written from them, the same for every agent.
// A REVIEW handover needs every acceptance item met, a verify PASS recorded since the claim (ticket.mjs verify),
// "choices_made" (what the ticket did not say and what was chosen; [] for none), and "design_check" when the
// board declares design sources (protocol 3.2, 10.6).
function structuredHandover(status) {
  if (hasBody()) fail('use --json, or --body/--text, not both.');
  const h = readJson(opts.json);
  const FIELDS = ['summary', 'files_changed', 'acceptance', 'design_check', 'choices_made', 'questions', 'flags_addressed', 'notes'];
  for (const k of Object.keys(h)) if (!FIELDS.includes(k)) fail(`handover --json takes ${FIELDS.join(', ')}; "${k}" is not one of them.`);
  if (typeof h.summary !== 'string' || !h.summary.trim()) fail('the handover needs "summary": what was done, in a few lines. Later tickets read it.');
  const list = (k) => (h[k] == null ? [] : Array.isArray(h[k]) && h[k].every((x) => typeof x === 'string') ? h[k] : fail(`"${k}" must be a list of strings.`));
  const want = t.acceptance ?? [];
  const acc = h.acceptance ?? [];
  if (!Array.isArray(acc) || !acc.every((a) => a && typeof a === 'object' && typeof a.met === 'boolean')) fail('"acceptance" is a list of { "met": true|false, "evidence": "<how you know>" }, one per acceptance item of the ticket, in its order.');
  const v = readVerify(id);
  const claimedAt = (t.claims ?? []).at(-1)?.claimed_at ?? t.claimed_at ?? '';
  if (status === 'REVIEW') {
    if (acc.length !== want.length) fail(`the ticket has ${want.length} acceptance item${want.length === 1 ? '' : 's'}; "acceptance" has ${acc.length}. Give one { "met", "evidence" } per item, in order.`);
    const unmet = acc.map((a, i) => (a.met && String(a.evidence ?? '').trim() ? null : i + 1)).filter(Boolean);
    if (unmet.length) fail(`acceptance item${unmet.length === 1 ? '' : 's'} ${unmet.join(', ')} ${unmet.length === 1 ? 'is' : 'are'} not met or have no evidence. A ticket enters REVIEW only when every item is met (protocol 3.2); otherwise hand over BLOCKED with the reason.`);
    if (!v || !v.ok || v.at < claimedAt) fail(`REVIEW needs a verify PASS since the claim. Run: node scripts/kanban/ticket.mjs verify ${id}${v && !v.ok ? ` (the last run failed: ${v.log})` : ''}`);
    if (!Array.isArray(h.choices_made)) fail('a REVIEW handover needs "choices_made": each thing the ticket did not say and what you chose, or [] when there were none. A gap in look, wording, or behavior is a question, not a choice.');
    if (designOn() && !(typeof h.design_check === 'string' && h.design_check.trim())) fail('a REVIEW handover needs "design_check": for each design element in design.refs, how the result matches its source file (protocol 10.6).');
  }
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const bullets = (items, none) => (items.length ? items.map((x) => `- ${x}`) : [none]);
  const out = ['**Summary**', h.summary.trim(), ''];
  out.push('**Files changed**', ...bullets(list('files_changed'), 'None.'), '');
  if (acc.length) {
    out.push('**Acceptance**', '| # | Criterion | Met | Evidence |', '|---|---|---|---|');
    acc.forEach((a, i) => out.push(`| ${i + 1} | ${cell(want[i] ?? '(not in the ticket)')} | ${a.met ? 'yes' : 'no'} | ${cell(a.evidence)} |`));
    out.push('');
  }
  out.push('**Verify**', v && v.at >= claimedAt ? `\`${v.cmd}\`: ${v.ok ? 'PASS' : 'FAIL'} at ${v.at}, ${v.seconds}s (ticket.mjs verify; log ${v.log} on the worker's machine).` : 'Not run since the claim.', '');
  if (typeof h.design_check === 'string' && h.design_check.trim()) out.push('**Design check**', h.design_check.trim(), '');
  if (h.choices_made !== undefined) out.push('**Choices I made**', ...bullets(list('choices_made'), 'None.'), '');
  if (list('questions').length) out.push('**Questions for the user**', ...bullets(list('questions')), '');
  if (list('flags_addressed').length) out.push('**Flags addressed**', ...bullets(list('flags_addressed')), '');
  if (typeof h.notes === 'string' && h.notes.trim()) out.push('**Notes**', h.notes.trim(), '');
  return out.join('\n').trim();
}

// checkpoint --json: { done, left, next, files, notes }. "left" and "next" are what the worker reads after a
// compaction, so they are required.
function structuredCheckpoint() {
  if (hasBody()) fail('use --json, or --body/--text, not both.');
  const h = readJson(opts.json);
  const FIELDS = ['done', 'left', 'next', 'files', 'notes'];
  for (const k of Object.keys(h)) if (!FIELDS.includes(k)) fail(`checkpoint --json takes ${FIELDS.join(', ')}; "${k}" is not one of them.`);
  const list = (k) => (h[k] == null ? [] : typeof h[k] === 'string' ? [h[k]] : Array.isArray(h[k]) && h[k].every((x) => typeof x === 'string') ? h[k] : fail(`"${k}" must be a list of strings.`));
  if (typeof h.next !== 'string' || !h.next.trim()) fail('a checkpoint needs "next": the next step, precise enough to continue from after a compaction.');
  if (!list('left').length) fail('a checkpoint needs "left": what is still to do (the acceptance items not met yet).');
  const bullets = (items, none) => (items.length ? items.map((x) => `- ${x}`) : [none]);
  const v = readVerify(id);
  const out = ['**Done**', ...bullets(list('done'), 'Nothing yet.'), '', '**Left**', ...bullets(list('left')), '', '**Next**', h.next.trim(), ''];
  out.push('**Files**', ...bullets(list('files'), 'None yet.'), '');
  const claimedAt = (t.claims ?? []).at(-1)?.claimed_at ?? t.claimed_at ?? '';
  if (v && v.at >= claimedAt) out.push('**Last verify**', `${v.ok ? 'PASS' : 'FAIL'} at ${v.at} (log ${v.log}).`, '');
  if (typeof h.notes === 'string' && h.notes.trim()) out.push('**Notes**', h.notes.trim(), '');
  return out.join('\n').trim();
}

// validation --json: { summary, acceptance: [{ met, evidence }], design_check, scope, flags_checked, findings, notes }.
// PASS needs every acceptance item met with evidence (file:line in the diff, a test name, a command result) and,
// with design sources, "design_check". FAIL needs at least one finding or an item not met.
function structuredValidation(outcome, v) {
  if (hasBody()) fail('use --json, or --body/--text, not both.');
  const h = readJson(opts.json);
  const FIELDS = ['summary', 'acceptance', 'design_check', 'scope', 'flags_checked', 'findings', 'notes'];
  for (const k of Object.keys(h)) if (!FIELDS.includes(k)) fail(`validation --json takes ${FIELDS.join(', ')}; "${k}" is not one of them.`);
  if (typeof h.summary !== 'string' || !h.summary.trim()) fail('the validation needs "summary": the verdict and why, in a few lines.');
  const list = (k) => (h[k] == null ? [] : Array.isArray(h[k]) && h[k].every((x) => typeof x === 'string') ? h[k] : fail(`"${k}" must be a list of strings.`));
  const want = t.acceptance ?? [];
  const acc = h.acceptance ?? [];
  if (!Array.isArray(acc) || !acc.every((a) => a && typeof a === 'object' && typeof a.met === 'boolean')) fail('"acceptance" is a list of { "met": true|false, "evidence": "<file:line, test, or command result>" }, one per acceptance item of the ticket, in its order.');
  if (acc.length !== want.length) fail(`the ticket has ${want.length} acceptance item${want.length === 1 ? '' : 's'}; "acceptance" has ${acc.length}. Give one { "met", "evidence" } per item, in order.`);
  const unmet = acc.map((a, i) => (a.met && String(a.evidence ?? '').trim() ? null : i + 1)).filter(Boolean);
  if (outcome === 'PASS') {
    if (unmet.length) fail(`acceptance item${unmet.length === 1 ? '' : 's'} ${unmet.join(', ')} ${unmet.length === 1 ? 'is' : 'are'} not met or have no evidence: the validation is FAIL.`);
    if (designOn() && !(typeof h.design_check === 'string' && h.design_check.trim())) fail('a PASS validation needs "design_check": each design element in design.refs compared with its source file (protocol 10.6).');
  } else if (!unmet.length && !list('findings').length) fail('a FAIL validation needs "findings" (what is wrong, with file:line) or an acceptance item that is not met.');
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const bullets = (items, none) => (items.length ? items.map((x) => `- ${x}`) : [none]);
  const out = ['**Summary**', h.summary.trim(), ''];
  out.push('**Verify**', `\`${v.cmd}\`: ${v.ok ? 'PASS' : 'FAIL'} at ${v.at}, ${v.seconds}s, rerun after the handover (log ${v.log} on the validator's machine).`, '');
  out.push('**Acceptance**', '| # | Criterion | Met | Evidence |', '|---|---|---|---|');
  acc.forEach((a, i) => out.push(`| ${i + 1} | ${cell(want[i])} | ${a.met ? 'yes' : 'no'} | ${cell(a.evidence)} |`));
  out.push('');
  if (typeof h.design_check === 'string' && h.design_check.trim()) out.push('**Design check**', h.design_check.trim(), '');
  if (typeof h.scope === 'string' && h.scope.trim()) out.push('**Scope**', h.scope.trim(), '');
  if (list('flags_checked').length) out.push('**Flags checked**', ...bullets(list('flags_checked')), '');
  out.push('**Findings**', ...bullets(list('findings'), 'None.'), '');
  if (typeof h.notes === 'string' && h.notes.trim()) out.push('**Notes**', h.notes.trim(), '');
  return out.join('\n').trim();
}

function STATUSES_OPEN() {
  return ['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW'];
}
