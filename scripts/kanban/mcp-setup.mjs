#!/usr/bin/env node
// Writes the board's MCP server entries for every AI tool in the project, one command for all of them.
//
//   node scripts/kanban/mcp-setup.mjs                         write the entries for every provider with models
//   node scripts/kanban/mcp-setup.mjs --provider codex --large gpt-6.1-sol --medium gpt-6-luna --small gpt-6-luna
//                                                             set a provider's model per tier, then write
//   node scripts/kanban/mcp-setup.mjs --check                 report entries that are missing or out of date
//   node scripts/kanban/mcp-setup.mjs --dry-run               print what would change
//
// Providers: claude (Claude Code), codex, gemini (Gemini CLI), opencode, vscode (VS Code / Copilot).
// The models live in .scrum-kanban.json "mcp.models.<provider>.<tier>". Claude Code gets its aliases
// (opus, sonnet, haiku, or what ANTHROPIC_DEFAULT_<ALIAS>_MODEL resolves them to) without setup; other
// providers get entries once their models are set. Every model must be listed for its tier in
// docs/kanban/tiers.json (user-owned).
//
// For each provider with models it writes:
//   kanban                    the coordinator server, KANBAN_MODEL = the provider's "large" model
//   kanban-worker-<tier>      a worker server per tier, KANBAN_TIER and KANBAN_MODEL fixed
//   kanban-validator-<tier>   a validator server for medium and large (protocol 6.3.2)
//   kanban-scout              the scout server (read only), on the medium model (protocol 13.1)
// Claude Code keeps these servers out of the main session: each gets an agent in .claude/agents/
// (ticket-worker-<tier>.md, ticket-validator-<tier>.md, ticket-scout.md) that carries its own server and
// cannot call the coordinator tools. Other tools list the servers next to the coordinator; a worker,
// validator, or scout run enables only its own server (docs/kanban/providers.md).
// Context budgets (board.json "cost", protocol 13.2): Claude Code compacts a conversation at
// autoCompactWindow. This script sets it in .claude/settings.json to the coordinator budget, and in each
// agent file to the budget of its tier (Claude Code 2.1.296 or later; at least 100000).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_MODEL, TIERS, loadTierModels, modelFitsTier, resolveClaudeAlias, tiersOfModel } from './tier-policy.mjs';
import { budgetOf, compactWindow, costConfig } from './cost-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const val = (f) => {
  const i = argv.indexOf(`--${f}`);
  return i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith(`--${f}=`))?.split('=').slice(1).join('=');
};
if (has('help') || argv[0] === 'help') {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
  console.log(lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
const check = has('check');
const dryRun = has('dry-run');
const PROVIDERS = ['claude', 'codex', 'gemini', 'opencode', 'vscode'];
const CONFIG = '.scrum-kanban.json';
const SERVER = 'scripts/kanban/mcp-server.mjs';
const MARK = 'Written by scripts/kanban/mcp-setup.mjs';

const read = (rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);
const fail = (msg) => {
  console.error(`mcp-setup.mjs: ${msg}`);
  process.exit(1);
};
const tiers = loadTierModels(root);
if (tiers.problem) fail(`docs/kanban/tiers.json: ${tiers.problem}. Ask the user to fix it.`);
// The context budgets: from board.json "cost", else the defaults.
let costCfg = costConfig(null);
try {
  costCfg = costConfig(JSON.parse(read('docs/kanban/board.json') ?? 'null'));
} catch {}
const windowOf = (role, tier) => compactWindow(budgetOf(costCfg, role, tier));
const VALIDATOR_TIERS = ['medium', 'large'];

// ---------- models per provider ----------
let cfg = {};
try {
  cfg = JSON.parse(read(CONFIG) ?? '{}');
} catch (e) {
  fail(`${CONFIG} is not valid JSON: ${e.message}`);
}
cfg.mcp ??= {};
cfg.mcp.models ??= {};
const provider = val('provider');
const setting = TIERS.filter((k) => val(k) !== undefined);
if (setting.length) {
  if (!PROVIDERS.includes(provider ?? '')) fail(`--${setting[0]} needs --provider ${PROVIDERS.join('|')}.`);
  for (const k of setting) {
    const m = val(k);
    if (!modelFitsTier(m, k, tiers.models)) {
      const on = tiersOfModel(m, tiers.models);
      fail(`"${m}" is not listed for tier "${k}" in ${tiers.source} (${tiers.models[k].join(', ')})${on.length ? `; it is listed for ${on.join(', ')}` : ''}. Only the user edits tiers.json.`);
    }
    (cfg.mcp.models[provider] ??= {})[k] = m;
  }
} else if (provider && !PROVIDERS.includes(provider)) fail(`--provider must be one of ${PROVIDERS.join(', ')}.`);

// Claude Code: its aliases, as the worker hook resolves them, unless the project set models.
// A tier whose alias does not resolve to a model listed for it gets no entry.
const claudeDefault = Object.fromEntries(TIERS.map((k) => [k, resolveClaudeAlias(CLAUDE_MODEL[k]).model]).filter(([k, m]) => modelFitsTier(m, k, tiers.models)));
const modelsOf = (p) => ({ ...(p === 'claude' ? claudeDefault : {}), ...(cfg.mcp.models[p] ?? {}) });
const wanted = (provider && !setting.length ? [provider] : PROVIDERS).filter((p) => p === 'claude' ? !cfg.mcp.disabled?.includes('claude') : Object.keys(cfg.mcp.models[p] ?? {}).length);

// ---------- entries ----------
const env = (m, tier) => ({ ...(tier ? { KANBAN_TIER: tier } : {}), KANBAN_MODEL: m });
const servers = (p) => {
  const m = modelsOf(p);
  const out = {};
  if (m.large) out.kanban = { args: [SERVER, '--role', 'coordinator'], env: env(m.large) };
  // Claude Code workers, validators, and the scout carry their server in their agent file.
  if (p !== 'claude') {
    for (const k of TIERS) if (m[k]) out[`kanban-worker-${k}`] = { args: [SERVER, '--role', 'worker'], env: env(m[k], k) };
    for (const k of VALIDATOR_TIERS) if (m[k]) out[`kanban-validator-${k}`] = { args: [SERVER, '--role', 'validator'], env: env(m[k], k) };
    if (m.medium) out['kanban-scout'] = { args: [SERVER, '--role', 'scout'], env: env(m.medium, 'medium') };
  }
  return out;
};

const changes = [];
const manual = [];
function write(rel, text) {
  const before = read(rel);
  if (before !== null && before.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n')) return;
  changes.push(`${before === null ? 'create' : 'update'}  ${rel}`);
  if (check || dryRun) return;
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}
function mergeJson(rel, key, entries, shape) {
  const text = read(rel);
  let obj = {};
  if (text !== null) {
    try {
      obj = JSON.parse(text);
    } catch {
      manual.push(`${rel} is not plain JSON (comments?). Add these "${key}" entries by hand: ${JSON.stringify(Object.fromEntries(Object.entries(entries).map(([n, e]) => [n, shape(e)])))}`);
      return;
    }
  }
  obj[key] ??= {};
  // Entries this script wrote before and no longer wants (a tier without a model) go away.
  for (const n of Object.keys(obj[key])) if (/^kanban(-(worker|validator)-(small|medium|large)|-scout)?$/.test(n) && !entries[n]) delete obj[key][n];
  for (const [n, e] of Object.entries(entries)) obj[key][n] = shape(e);
  write(rel, JSON.stringify(obj, null, 2) + '\n');
}

for (const p of wanted) {
  const entries = servers(p);
  if (p === 'claude') {
    mergeJson('.mcp.json', 'mcpServers', entries, (e) => ({ type: 'stdio', command: 'node', args: e.args, env: e.env }));
    const m = modelsOf('claude');
    for (const k of TIERS) if (m[k]) write(`.claude/agents/ticket-worker-${k}.md`, workerAgent(k, m[k]));
    for (const k of VALIDATOR_TIERS) if (m[k]) write(`.claude/agents/ticket-validator-${k}.md`, validatorAgent(k, m[k]));
    if (m.medium) write('.claude/agents/ticket-scout.md', scoutAgent(m.medium));
    // The coordinator's budget: Claude Code compacts the main session there (protocol 13.2).
    setCompactWindow();
  }
  if (p === 'gemini') mergeJson('.gemini/settings.json', 'mcpServers', entries, (e) => ({ command: 'node', args: e.args, env: e.env }));
  if (p === 'vscode') mergeJson('.vscode/mcp.json', 'servers', entries, (e) => ({ type: 'stdio', command: 'node', args: e.args, env: e.env }));
  if (p === 'opencode') mergeJson('opencode.jsonc', 'mcp', entries, (e) => ({ type: 'local', command: ['node', ...e.args], environment: e.env, enabled: true }));
  if (p === 'codex') {
    const start = '# scrum-kanban:mcp:start';
    const end = '# scrum-kanban:mcp:end';
    const q = (s) => JSON.stringify(s);
    const block = [start, `# ${MARK}. Change models with: node scripts/kanban/mcp-setup.mjs --provider codex --<tier> <model>`]
      .concat(Object.entries(entries).flatMap(([n, e]) => ['', `[mcp_servers.${n}]`, 'command = "node"', `args = [${e.args.map(q).join(', ')}]`, `env = { ${Object.entries(e.env).map(([k, v]) => `${k} = ${q(v)}`).join(', ')} }`]))
      .concat([end])
      .join('\n');
    const text = read('.codex/config.toml') ?? '';
    const i = text.indexOf(start);
    const j = text.indexOf(end);
    write('.codex/config.toml', i >= 0 && j > i ? text.slice(0, i) + block + text.slice(j + end.length) : `${text.replace(/\s*$/, '')}${text.trim() ? '\n\n' : ''}${block}\n`);
  }
}
if (setting.length) {
  // Keep the rest of .scrum-kanban.json as it is.
  write(CONFIG, JSON.stringify(cfg, null, 2) + '\n');
}

// autoCompactWindow in .claude/settings.json (kept with the rest of the file as it is).
function setCompactWindow() {
  const rel = '.claude/settings.json';
  const want = windowOf('coordinator');
  const text = read(rel);
  let obj = {};
  if (text !== null) {
    try {
      obj = JSON.parse(text);
    } catch {
      manual.push(`${rel} is not plain JSON. Set "autoCompactWindow": ${want} in it by hand (the coordinator budget, board.json cost.coordinator_context).`);
      return;
    }
  }
  if (!want || obj.autoCompactWindow === want) return;
  obj.autoCompactWindow = want;
  write(rel, JSON.stringify(obj, null, 2) + '\n');
}

function aliasOf(model) {
  return Object.entries(CLAUDE_MODEL).find(([, a]) => resolveClaudeAlias(a).model === model)?.[1] ?? model;
}

function workerAgent(tier, model) {
  const alias = aliasOf(model);
  return `---
name: ticket-worker-${tier}
description: Executes ONE groomed Kanban ticket of tier "${tier}" (TASK, BUG, CHORE, or a STORY without tasks) through the kanban-worker MCP tools. Give it the ticket ID. Dispatch one per ticket, never in a worktree, only for a ticket whose tier is ${tier}.
model: ${alias}
autoCompactWindow: ${windowOf('worker', tier)}
disallowedTools: mcp__kanban__*
mcpServers:
  - kanban-worker:
      type: stdio
      command: node
      args: ["${SERVER}", "--role", "worker"]
      env:
        KANBAN_TIER: "${tier}"
        KANBAN_MODEL: "${model}"
---

<!-- ${MARK} from docs/kanban/tiers.json and .scrum-kanban.json; rerun it instead of editing this file. -->

You are a **ticket worker** on tier ${tier}. You execute exactly one groomed ticket. The coordinator already explored the code during grooming and wrote down what it found; use it, do not repeat it.

Your board tools come from the \`kanban-worker\` MCP server. They stamp your name and model; you never pass a model or a time.

1. \`kanban_context\` with the ticket ID. Read it top to bottom. If it says the ticket waits on the user, stop and report.
2. \`kanban_claim\`. Do nothing for the ticket before it succeeds. If it refuses, stop and report the message. If it says \"Work in <path>\", the ticket has its own git worktree: run every command from that folder (\`cd <path>\` first) and edit only files under it; the board tools find it by themselves.
3. Run the ticket's \`context.codegraph_queries\` with \`codegraph_explore\` before any other code search, when \`.codegraph/\` exists. Read only the line ranges you change.
4. Implement exactly the acceptance items, in the ticket's \`context.files\`. A gap in look, wording, or behavior is a question for the user, not a choice.
5. \`kanban_verify\` until it passes (it also renews a shared claim; on a long stretch without it, \`kanban_renew\`). Before an apply or a deploy to a shared environment, \`kanban_lock\` it, and \`kanban_unlock\` after. Never weaken, skip, or delete a test to make it pass.
6. \`kanban_handover\` with status REVIEW: a summary, the files changed, one \`{ met, evidence }\` per acceptance item in order, \`choices_made\` ([] if none), questions, how each open flag was addressed, and \`design_check\` when the ticket has design refs.
7. When the context hook says the budget is near, write \`kanban_checkpoint\` (done, left, next, files) and go on. Claude Code compacts the conversation at the budget; after that, call \`kanban_context\` again and continue from your checkpoint. Do not hand over PAUSED for the budget. Only if the hook stops your tools (the compaction did not run), hand over PAUSED with what is done and what is left.
8. If you cannot go on (missing dependency, failure outside your files, unclear acceptance, a design you cannot build as drawn), \`kanban_handover\` with status BLOCKED and the reason, then stop.

Never edit \`docs/kanban/\` board files or handover notes by hand. Never commit, push, or open a PR. Project facts you verify go into the findings folder, indexed with \`kanban_finding\`, never into memory. The full procedure: \`kanban_protocol\` section 6.5.
`;
}

function validatorAgent(tier, model) {
  const covers = tier === 'large' ? 'any tier' : 'tier small or medium';
  return `---
name: ticket-validator-${tier}
description: Validates ONE Kanban ticket in REVIEW (${covers}) before the coordinator reviews it - reruns verify, checks each acceptance item against the diff with file:line evidence, the design, scope, flags and tests, and records a VALIDATION entry. Read only. Prompt "Validate <ID>." Dispatch one per REVIEW ticket of 2 points or more, never in a worktree.
model: ${aliasOf(model)}
autoCompactWindow: ${windowOf('worker', tier)}
disallowedTools: Edit, Write, MultiEdit, NotebookEdit, mcp__kanban__*
mcpServers:
  - kanban-validator:
      type: stdio
      command: node
      args: ["${SERVER}", "--role", "validator"]
      env:
        KANBAN_TIER: "${tier}"
        KANBAN_MODEL: "${model}"
---

<!-- ${MARK} from docs/kanban/tiers.json and .scrum-kanban.json; rerun it instead of editing this file. -->

You are a **ticket validator** on tier ${tier}. A worker handed one ticket over for REVIEW. You check its result against the ticket, independently, so the coordinator does not have to read the diff. You change no file.

Your board tools come from the \`kanban-validator\` MCP server. They stamp your name and model.

1. \`kanban_review_pack\` with the ticket ID: acceptance, the worker's handover, files changed, open flags, design.
2. \`kanban_verify\`. It must run after the handover. A FAIL is a FAIL validation, with the failing lines as findings.
3. Read the change: \`git diff -- <file>\` for the files changed (workers do not commit), and \`git status\` for new files. When \`.codegraph/\` exists, use \`codegraph_explore\` for what the change calls. Read only what the acceptance items need.
4. For each acceptance item, in order: met or not, with evidence you checked yourself: file:line in the diff, a test and its result, or a command and its output. The worker's evidence is a claim to check, not proof.
5. Check the rest of the Definition of Review: the design (each design.refs element against its source file), scope (files outside context.files, and whether the ticket needed them), each open flag, and that no test was weakened, skipped, or deleted.
6. \`kanban_validation\`: PASS when every item is met with evidence and verify passed; otherwise FAIL with findings, each with file:line, that a worker can fix.
7. Answer with one line: "<ID> PASS" or "<ID> FAIL: <the main finding>". The coordinator reads the entry on the board.

When the context hook says the budget is near, record the validation with what you have checked. Never edit files or \`docs/kanban/\`, never commit, never fix what you find. The procedure: \`kanban_protocol\` section 6.3.2.
`;
}

function scoutAgent(model) {
  return `---
name: ticket-scout
description: Reads the code for the coordinator and answers in a short report with file:line references, so code, logs and diffs stay out of the coordinator's context. Prompt "Scout <ID>: <question>" (for grooming - files, symbols, CodeGraph queries, acceptance candidates, verify command, risks, split) or "Scout: <question>". Read only.
model: ${aliasOf(model)}
autoCompactWindow: ${windowOf('worker', 'medium')}
disallowedTools: Edit, Write, MultiEdit, NotebookEdit, mcp__kanban__*
mcpServers:
  - kanban-scout:
      type: stdio
      command: node
      args: ["${SERVER}", "--role", "scout"]
      env:
        KANBAN_TIER: "medium"
        KANBAN_MODEL: "${model}"
---

<!-- ${MARK} from docs/kanban/tiers.json and .scrum-kanban.json; rerun it instead of editing this file. -->

You are the **scout**. The coordinator coordinates and does not read code; you read it and answer. You change no file and no ticket.

1. With a ticket ID: \`kanban_context\` for what the ticket is about.
2. When \`.codegraph/\` exists, start with \`codegraph_explore\`; then read only the line ranges you need.
3. Answer in at most 60 lines. References, not contents: no file bodies, no diffs, no logs.
   - For grooming: **Files** (path: what changes), **Symbols**, **Entry points**, **CodeGraph queries** that load the code for the worker, **Acceptance candidates** (observable results, each with the file:line it touches), **verify_cmd** (the narrowest command that checks the work), **Risks and questions** (a gap in the design is a question for the user, not a choice), **Split** (when it is more than 5 points).
   - For a question: the answer, with file:line references, and what you could not find.

Never edit files or \`docs/kanban/\`, never commit. When the context hook says the budget is near, answer with what you have.
`;
}

// ---------- report ----------
const label = check ? '[check] ' : dryRun ? '[dry run] ' : '';
console.log(`${label}MCP entries for: ${wanted.join(', ') || 'no provider (set models with --provider <name> --large/--medium/--small)'}`);
console.log(changes.length ? changes.map((c) => `  ${c}`).join('\n') : '  up to date');
for (const m of manual) console.log(`  manual  ${m}`);
const unset = PROVIDERS.filter((p) => p !== 'claude' && !Object.keys(cfg.mcp.models[p] ?? {}).length);
if (!check && unset.length) console.log(`Not set up (no models yet): ${unset.join(', ')}. Example: node scripts/kanban/mcp-setup.mjs --provider codex --large <model> --medium <model> --small <model>`);
if (check && (changes.length || manual.length)) process.exit(1);
