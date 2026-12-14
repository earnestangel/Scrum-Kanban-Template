#!/usr/bin/env node
// Installs the Scrum Kanban agent workflow into a new or existing repository.
//
//   npx github:earnestangel/Scrum-Kanban-Template init     [options]   first install
//   npx github:earnestangel/Scrum-Kanban-Template upgrade  [options]   refresh protocol, scripts, board schema, and marked blocks
//   npx github:earnestangel/Scrum-Kanban-Template doctor               check the install
//
// Options:
//   --dry-run              print what would change, write nothing
//   --base-branch=<name>   integration branch that PRs target (default: develop, or the value saved at init)
//   --no-codegraph         skip CodeGraph MCP configs and codegraph.json
//   --no-git-hooks         do not set core.hooksPath (pre-commit board check, CodeGraph sync)
//   --no-ci                do not add the GitHub Actions board check
//   --no-mcp               do not write the board's MCP server entries (scripts/kanban/mcp-setup.mjs)
//
// Never overwrites project data: tickets, handover notes, and your own text outside the marked blocks in
// AGENTS.md, CLAUDE.md, and GEMINI.md stay as they are. board.json gets schema updates in place (scripts/kanban/migrate.mjs).
// docs/kanban/tiers.json (which models count as each tier) is created once and then belongs to the user.
// docs/kanban/team.json (the developers who vote on decision cards and approve story proof) is created once from
// git config (user.name, user.email, and an SSH user.signingkey when git signs with SSH), then belongs to the team.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCRIPT_WRITES_FILE, isGuarded, recordScriptWrites } from '../scripts/kanban/board-lib.mjs';
import { TIERS, aliasForTier, loadTierModels, modelFitsTier, resolveClaudeAlias } from '../scripts/kanban/tier-policy.mjs';
import { TEAM_FILE, loadTeam } from '../scripts/kanban/vote-lib.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8'));
const CONFIG_FILE = '.scrum-kanban.json';
const BLOCK_START = '<!-- scrum-kanban:start -->';
const BLOCK_END = '<!-- scrum-kanban:end -->';
const CG_START = '<!-- CODEGRAPH_START -->';
const CG_END = '<!-- CODEGRAPH_END -->';

const [cmd = 'help', ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(`--${name}`);
const opt = (name) => rest.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const dryRun = flag('dry-run');

const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });
const top = git('rev-parse', '--show-toplevel');
const DEST = top.status === 0 ? path.resolve(top.stdout.trim()) : process.cwd();
const self = DEST === SRC;

const src = (p) => path.join(SRC, p);
const dest = (p) => path.join(DEST, p);
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const log = [];
const manual = [];
// Board files the installer wrote, recorded like ticket.mjs writes so the pre-commit check accepts them.
const scriptWrites = {};

function write(rel, content, action) {
  const before = read(dest(rel));
  if (before !== null && before.replace(/\r\n/g, '\n') === content.replace(/\r\n/g, '\n')) return;
  log.push(`${action.padEnd(8)} ${rel}`);
  if (isGuarded(rel)) scriptWrites[rel] = content;
  if (dryRun) return;
  fs.mkdirSync(path.dirname(dest(rel)), { recursive: true });
  fs.writeFileSync(dest(rel), content);
}

// Files the template owns. Replaced on every init and upgrade.
function copyOwned(rel, transform = (s) => s) {
  if (self) return;
  const had = fs.existsSync(dest(rel));
  write(rel, transform(read(src(rel))), had ? 'update' : 'create');
  if (!dryRun && rel.startsWith('scripts/git-hooks/')) fs.chmodSync(dest(rel), 0o755);
}

// Every file under a template directory, as sorted forward-slash paths relative to the repo root.
function walk(relDir) {
  return fs
    .readdirSync(src(relDir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${relDir}/${e.name}`) : e.isFile() ? [`${relDir}/${e.name}`] : []))
    .sort();
}

function remove(rel) {
  if (!fs.existsSync(dest(rel))) return;
  log.push(`${'delete'.padEnd(8)} ${rel}`);
  if (!dryRun) fs.rmSync(dest(rel));
}

// Project data. Created once, never touched again.
function copyOnce(rel, transform = (s) => s) {
  if (self || fs.existsSync(dest(rel))) return;
  write(rel, transform(read(src(rel))), 'create');
}

function mergeJson(rel, merge) {
  const text = read(dest(rel));
  let obj = {};
  if (text !== null) {
    try {
      obj = JSON.parse(text);
    } catch {
      manual.push(`${rel} is not plain JSON (comments?). Merge the entries from the template by hand.`);
      return;
    }
  }
  merge(obj);
  write(rel, JSON.stringify(obj, null, 2) + '\n', text === null ? 'create' : 'merge');
}

function appendLines(rel, lines) {
  const text = read(dest(rel)) ?? '';
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const add = lines.filter((l) => !have.has(l));
  if (!add.length) return;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  write(rel, text + sep + add.join('\n') + '\n', text ? 'append' : 'create');
}

// Replace the text between two markers, or append the block when the markers are missing.
function upsertBlock(rel, start, end, body, { onlyIfMissing = false } = {}) {
  const text = read(dest(rel)) ?? '';
  const block = `${start}\n${body.trim()}\n${end}`;
  const i = text.indexOf(start);
  const j = text.indexOf(end);
  let next;
  if (i >= 0 && j > i) {
    if (onlyIfMissing) return;
    next = text.slice(0, i) + block + text.slice(j + end.length);
  } else {
    next = (text ? text.replace(/\s*$/, '\n\n') : '') + block + '\n';
  }
  write(rel, next, text ? 'merge' : 'create');
}

// Runs the installed scripts/kanban/migrate.mjs: schema keys, legacy fields, stamps, velocity fields, derived
// containers, and KNOWLEDGE.md (see that file). It is safe to run again. Returns its output; with --dry-run
// the scripts are not installed yet, so the template's copy cannot run against this project and nothing runs.
function migrateBoard() {
  if (dryRun) return fs.existsSync(dest('docs/kanban/board.json')) ? '  migrate  docs/kanban/board.json would be migrated by scripts/kanban/migrate.mjs (run it with --dry-run after the install to preview)' : '';
  const r = spawnSync(process.execPath, [dest('scripts/kanban/migrate.mjs')], { encoding: 'utf8' });
  const text = `${r.stdout}${r.stderr}`;
  if (r.status !== 0) manual.push('The board does not validate after the migration. Read the errors below, fix them with scripts/kanban/ticket.mjs, then run: node scripts/kanban/migrate.mjs');
  // Quiet when there was nothing to migrate.
  return /^\s+nothing to change$/m.test(text) && r.status === 0 ? text.split('\n').filter((l) => /^BOARD\.md written|^warning|^Waiting|^ADRs|^Ready/.test(l)).join('\n') : text;
}

const between = (text, start, end) => text.slice(text.indexOf(start) + start.length, text.indexOf(end));

// Every heading the AGENTS.md block has had in a released version. A section in a project's block whose
// heading is not one of these, nor in the new block, was written by the project: upgrade keeps it below the
// block instead of replacing it (in 0.10.0 such sections were lost).
const TEMPLATE_HEADINGS = [
  'Scrum Kanban Governance & Standing Operating Rules', '1.1. Agent Invariants', '1.1. Roles', '1.2. Roles', '1.2. Roles and tools',
  '1.2. WIP Limit', '1.2. WIP Limits', '1.3. Grooming', '1.3. WIP Limit & Escalation', '1.3. WIP, escalation, session start',
  '1.4. Definitions (protocol section 3)', '1.4. Grooming, Review, Done', '1.4. Handover Notes', '1.5. Board Files', '1.5. Board files',
  '1.5. Handover Notes', '1.6. Board Files', '1.6. Git & PRs', '1.7. Git & PRs', '2. Documentation Catalog',
];
const HEADING = /^(#{2,3})\s+(.+?)\s*$/;
// The project's own sections inside an old block: [{ heading, text }], each up to the next heading of its level or higher.
function projectSections(oldBody, newBody) {
  const known = new Set([...TEMPLATE_HEADINGS, ...newBody.split(/\r?\n/).map((l) => l.match(HEADING)?.[2]).filter(Boolean)]);
  const lines = oldBody.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(HEADING);
    if (!m || known.has(m[2])) continue;
    let end = i + 1;
    while (end < lines.length && !((lines[end].match(HEADING)?.[1].length ?? 9) <= m[1].length)) end++;
    out.push({ heading: m[2], text: lines.slice(i, end).join('\n').replace(/\n+(?:---\s*)?\s*$/, '') });
    i = end - 1;
  }
  return out;
}
const withBranch = (branch) => (s) => s.replaceAll('`develop`', `\`${branch}\``);

// The first roster: the developer running the install, from git config.
function firstTeam() {
  const cfgOf = (k) => git('-C', DEST, 'config', '--get', k).stdout.trim();
  const name = cfgOf('user.name') || 'developer';
  const email = cfgOf('user.email') || null;
  const id = ((email ?? '').split('@')[0] || name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'developer';
  let key = null;
  const sk = cfgOf('user.signingkey');
  if (cfgOf('gpg.format') === 'ssh' && sk) {
    if (sk.startsWith('key::')) key = sk.slice(5).trim();
    else {
      const file = sk.replace(/^~(?=[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? '~');
      for (const f of [file.endsWith('.pub') ? file : `${file}.pub`, file]) {
        const text = read(f)?.trim();
        if (text && /^(ssh-|ecdsa-|sk-)/.test(text)) {
          key = text.split(/\s+/).slice(0, 2).join(' ');
          break;
        }
      }
    }
  }
  return { developers: [{ id, name, ...(email ? { email } : {}), ...(key ? { key } : {}) }], product_owner: id, vote_deadline_hours: 72, signing: key ? 'ssh' : 'none' };
}

function install(isUpgrade) {
  const saved = JSON.parse(read(dest(CONFIG_FILE)) ?? '{}');
  if (isUpgrade && !saved.version) {
    console.error(`No ${CONFIG_FILE} found. Run "init" first.`);
    process.exit(1);
  }
  const cfg = {
    version: PKG.version,
    base_branch: opt('base-branch') ?? saved.base_branch ?? 'develop',
    codegraph: flag('no-codegraph') ? false : (saved.codegraph ?? true),
    ci: flag('no-ci') ? false : (saved.ci ?? true),
    // Models per provider for the MCP entries are kept (scripts/kanban/mcp-setup.mjs --provider ...).
    mcp: { ...(saved.mcp ?? {}), enabled: flag('no-mcp') ? false : (saved.mcp?.enabled ?? true) },
  };
  const branch = withBranch(cfg.base_branch);

  // Template-owned files: everything under scripts/ plus the protocol and agent files. Files the
  // previous install owned that the template no longer ships are deleted.
  const owned = ['docs/kanban/protocol.md', 'docs/kanban/providers.md', 'docs/kanban/handovers/_TEMPLATE.md', '.claude/agents/ticket-worker.md', ...walk('scripts')];
  for (const rel of owned) copyOwned(rel, rel.endsWith('protocol.md') ? branch : undefined);
  // Agent Skills (SKILL.md): .claude/skills/ for Claude Code, .agents/skills/ for Codex, Gemini CLI, opencode,
  // and the other tools that read the shared folder. A skill loads only when its task comes up.
  for (const rel of walk('skills')) {
    for (const dir of ['.claude/skills', '.agents/skills']) {
      const to = rel.replace(/^skills\//, `${dir}/`);
      if (!self) write(to, read(src(rel)), fs.existsSync(dest(to)) ? 'update' : 'create');
      owned.push(to);
    }
  }
  if (!self) for (const rel of saved.owned ?? []) if (!owned.includes(rel)) remove(rel);
  cfg.owned = owned;

  // Project data.
  copyOnce('docs/kanban/board.json');
  copyOnce('docs/kanban/tiers.json');
  copyOnce('docs/kanban/handovers/HANDOVERS.md');
  if (!self && !fs.existsSync(dest(TEAM_FILE))) {
    const team = firstTeam();
    write(TEAM_FILE, JSON.stringify(team, null, 2) + '\n', 'create');
    manual.push(`${TEAM_FILE}: you are its one developer ("${team.developers[0].id}"), so your vote decides every card. Add your teammates (id, name, email, SSH public key) and name the product owner, who breaks ties.${team.signing === 'none' ? ' Votes are not signed yet: give each developer an SSH "key" and set "signing": "ssh", so no agent can vote (docs/voting-and-proof.md in the template).' : ''}`);
  }
  if (cfg.ci) {
    const wf = read(dest('.github/workflows/kanban-board.yml'));
    if (wf === null) copyOnce('.github/workflows/kanban-board.yml');
    else if (!self && !wf.includes('precommit-check.mjs --ci')) manual.push('.github/workflows/kanban-board.yml: add the merge check of the developers\' decisions, as in the template\'s copy: node scripts/kanban/precommit-check.mjs --ci origin/${{ github.base_ref }} (with fetch-depth: 0). Jenkins and others: docs/voting-and-proof.md in the template.');
  }

  // Agent instructions: one marked block in AGENTS.md; CLAUDE.md and GEMINI.md import it.
  // A new CLAUDE.md/GEMINI.md is just "@AGENTS.md". An existing one keeps its own text: its marked
  // block is replaced, or added when the file does not import AGENTS.md yet.
  const agents = read(src('AGENTS.md'));
  if (!self) {
    const newBlock = branch(between(agents, BLOCK_START, BLOCK_END));
    const before = read(dest('AGENTS.md')) ?? '';
    const own = before.includes(BLOCK_START) && before.includes(BLOCK_END) ? projectSections(between(before, BLOCK_START, BLOCK_END), newBlock) : [];
    upsertBlock('AGENTS.md', BLOCK_START, BLOCK_END, newBlock);
    if (own.length) {
      // Put them right after the block, where they keep their place in the file.
      const text = read(dest('AGENTS.md')) ?? before.replace(new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}`), `${BLOCK_START}\n${newBlock.trim()}\n${BLOCK_END}`);
      const at = text.indexOf(BLOCK_END) + BLOCK_END.length;
      write('AGENTS.md', `${text.slice(0, at)}\n\n${own.map((s) => s.text).join('\n\n')}\n${text.slice(at).replace(/^\s*\n/, '\n')}`, 'merge');
      manual.push(`AGENTS.md: your own sections were inside the template block and are now below it, unchanged: ${own.map((s) => s.heading).join('; ')}. Edits to template sections inside the block are replaced; git diff AGENTS.md shows them.`);
    }
    if (cfg.codegraph) upsertBlock('AGENTS.md', CG_START, CG_END, between(agents, CG_START, CG_END), { onlyIfMissing: true });
    for (const rel of ['CLAUDE.md', 'GEMINI.md']) {
      const text = read(dest(rel));
      const tpl = read(src(rel)) ?? '';
      const body = tpl.includes(BLOCK_START) ? between(tpl, BLOCK_START, BLOCK_END) : '@AGENTS.md';
      if (text === null) write(rel, '@AGENTS.md\n', 'create');
      else if (text.includes(BLOCK_START) || !/^@AGENTS\.md\s*$/m.test(text)) upsertBlock(rel, BLOCK_START, BLOCK_END, body);
    }
  }

  // Claude Code hooks and permissions. The project's own entries are kept. Entries that run a template
  // script (scripts/hooks/*.mjs) are template-owned: they are replaced by this version's, so a changed
  // matcher arrives and a hook the template dropped goes away. CodeGraph-only hooks are skipped with
  // --no-codegraph; the board hooks (session start, worker delegation) are not.
  const tpl = JSON.parse(read(src('.claude/settings.json')));
  const codegraphOnly = /codegraph-first/;
  const ours = (h) => /scripts[\/]hooks[\/][\w-]+\.mjs/.test(h?.command ?? '');
  mergeJson('.claude/settings.json', (s) => {
    s.permissions ??= {};
    const want = tpl.permissions.allow.filter((p) => (p.startsWith('mcp__codegraph') ? cfg.codegraph : p.startsWith('mcp__kanban') ? cfg.mcp.enabled : true));
    s.permissions.allow = [...new Set([...(s.permissions.allow ?? []), ...want])];
    s.hooks ??= {};
    for (const event of Object.keys(s.hooks)) {
      s.hooks[event] = (s.hooks[event] ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !ours(h)) })).filter((g) => g.hooks.length);
      if (!s.hooks[event].length) delete s.hooks[event];
    }
    for (const [event, groups] of Object.entries(tpl.hooks)) {
      for (const g of groups) {
        if (!cfg.codegraph && g.hooks.some((h) => codegraphOnly.test(h.command))) continue;
        (s.hooks[event] ??= []).push(g);
      }
    }
    // "codegraph install" adds its own UserPromptSubmit hook. It injects symbol source into every prompt,
    // also prompts that are not about code. The template no longer ships one (docs/codegraph.md).
    const promptHook = (s.hooks.UserPromptSubmit ?? []).some((g) => (g.hooks ?? []).some((h) => /codegraph(\.cmd)?["']?\s+prompt-hook/.test(h.command ?? '')));
    if (promptHook) manual.push('.claude/settings.json has a "codegraph prompt-hook" UserPromptSubmit hook (added by "codegraph install"). It adds symbol source to every prompt, also prompts that are not about code. Remove it unless you want that; see docs/codegraph.md in the template.');
  });

  if (cfg.codegraph) {
    const server = { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] };
    mergeJson('.mcp.json', (o) => ((o.mcpServers ??= {}).codegraph ??= server));
    mergeJson('.gemini/settings.json', (o) => ((o.mcpServers ??= {}).codegraph ??= server));
    mergeJson('.vscode/mcp.json', (o) => ((o.servers ??= {}).codegraph ??= { ...server, args: [...server.args, '--path', '${workspaceFolder}'] }));
    const codex = read(dest('.codex/config.toml')) ?? '';
    if (!codex.includes('[mcp_servers.codegraph]')) appendLines('.codex/config.toml', read(src('.codex/config.toml')).trim().split(/\r?\n/));
    const oc = read(dest('opencode.jsonc'));
    if (oc === null) copyOnce('opencode.jsonc');
    else if (!oc.includes('codegraph')) manual.push('opencode.jsonc exists: add the "mcp.codegraph" entry from the template by hand.');
  }

  // .kanban/: verify logs and MCP usage, local to each checkout.
  appendLines('.gitignore', ['.claude/settings.local.json', SCRIPT_WRITES_FILE, '.kanban/']);
  // Board files merge by ticket and by entry when two developers changed them (scripts/kanban/merge-board.mjs).
  appendLines('.gitattributes', [
    'scripts/git-hooks/* text eol=lf',
    'docs/kanban/board.json merge=kanban-board',
    'docs/kanban/board-archive.json merge=kanban-board',
    'docs/kanban/design.json merge=kanban-board',
    'docs/kanban/handovers/*.md merge=kanban-note',
    'docs/kanban/handovers/archive/*.md merge=kanban-note',
    'docs/kanban/BOARD.md merge=kanban-ours',
  ]);

  // Git hooks: only take over core.hooksPath when nothing else owns it. pre-commit checks the board for
  // every provider; the post-* hooks sync CodeGraph and do nothing without it.
  if (!flag('no-git-hooks')) {
    const hp = git('-C', DEST, 'config', '--get', 'core.hooksPath').stdout.trim();
    const other = ['.husky', 'lefthook.yml', '.pre-commit-config.yaml'].find((f) => fs.existsSync(dest(f)));
    if (hp === 'scripts/git-hooks') {
      // already set
    } else if (hp || other) {
      manual.push(`Git hooks are managed by ${hp ? `core.hooksPath=${hp}` : other}. Call scripts/git-hooks/pre-commit and post-{checkout,merge,rewrite} from your own hooks.`);
    } else if (top.status === 0) {
      log.push('git      config core.hooksPath scripts/git-hooks');
      if (!dryRun) git('-C', DEST, 'config', 'core.hooksPath', 'scripts/git-hooks');
    }
  }

  write(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', saved.version ? 'update' : 'create');
  // The merge drivers are per clone: git-setup.mjs registers them here; each developer runs it after cloning.
  if (!self && !dryRun && !flag('no-git-hooks') && top.status === 0) {
    const g = spawnSync(process.execPath, [dest('scripts/kanban/git-setup.mjs')], { cwd: DEST, encoding: 'utf8' });
    if (/set /.test(g.stdout)) log.push(`git      ${g.stdout.trim().replace(/^git-setup: /, '')}`);
    if (g.status !== 0) manual.push(`scripts/kanban/git-setup.mjs failed: ${(g.stderr || g.stdout).trim()}`);
  }
  if (!dryRun && Object.keys(scriptWrites).length) recordScriptWrites(DEST, scriptWrites);

  // Board data: scripts/kanban/migrate.mjs brings board.json to this version's schema, in place, and renders it.
  // Before mcp-setup: the agent files take their context budgets (autoCompactWindow) from the migrated "cost".
  const migrated = self ? null : migrateBoard();

  // MCP entries for every AI tool: the coordinator server, one worker server per tier, the validators, the scout (mcp-setup.mjs).
  if (cfg.mcp.enabled && !self) {
    if (dryRun) log.push('mcp      scripts/kanban/mcp-setup.mjs would write the MCP entries (.mcp.json, .claude/agents/ticket-worker-<tier>.md, ...)');
    else {
      const r = spawnSync(process.execPath, [dest('scripts/kanban/mcp-setup.mjs')], { cwd: DEST, encoding: 'utf8' });
      for (const l of `${r.stdout}${r.stderr}`.split('\n').filter((x) => /^\s+(create|update|manual)/.test(x))) log.push(`mcp      ${l.trim()}`);
      if (r.status !== 0) manual.push(`scripts/kanban/mcp-setup.mjs failed: ${(r.stderr || r.stdout).trim()}`);
    }
  }

  console.log(`${dryRun ? '[dry run] ' : ''}Scrum Kanban ${PKG.version} ${isUpgrade ? 'upgrade' : 'install'} into ${DEST}`);
  console.log(log.length ? log.map((l) => '  ' + l).join('\n') : '  nothing to change');
  for (const m of manual) console.log(`  manual   ${m}`);
  if (migrated?.trim()) console.log(migrated.trimEnd());
  if (!isUpgrade && !dryRun) {
    console.log('\nNext steps:');
    if (cfg.codegraph) console.log('  1. Install CodeGraph, then run: codegraph install && codegraph init -y   (optional; see docs/codegraph.md in the template)');
    console.log(`  ${cfg.codegraph ? 2 : 1}. Commit the new files. PRs target \`${cfg.base_branch}\`; create that branch if it does not exist.`);
    console.log(`  ${cfg.codegraph ? 3 : 2}. Run: npx github:earnestangel/Scrum-Kanban-Template doctor`);
  }
}

function doctor() {
  const checks = [];
  const ok = (pass, msg, hint) => checks.push([pass, msg, hint]);
  const major = Number(process.versions.node.split('.')[0]);
  ok(major >= 18, `Node.js ${process.versions.node}`, 'Node.js 18+ is required.');
  const cfg = JSON.parse(read(dest(CONFIG_FILE)) ?? 'null');
  ok(!!cfg || self, `${CONFIG_FILE} ${cfg ? `(v${cfg.version}, base branch ${cfg.base_branch})` : self ? '(template source)' : 'missing'}`, 'Run init.');
  ok(/scrum-kanban:start/.test(read(dest('AGENTS.md')) ?? '') || self, 'AGENTS.md has the Scrum Kanban block', 'Run init.');
  const cg = spawnSync('codegraph --version', { shell: true, encoding: 'utf8' });
  const wantCg = cfg?.codegraph !== false;
  if (wantCg) {
    ok(cg.status === 0, `codegraph CLI ${cg.status === 0 ? cg.stdout.trim() : 'not found'}`, 'Optional. Install it for cheaper workers; see README.');
    ok(fs.existsSync(dest('.codegraph/codegraph.db')), 'CodeGraph index', 'Optional. Run: codegraph init -y');
  }
  // "codegraph install" adds its own prompt hook; the template ships none since 0.9 (docs/codegraph.md).
  const settings = read(dest('.claude/settings.json')) ?? '';
  ok(!/codegraph(.cmd)?[\\"']*s+prompt-hook/.test(settings), '.claude/settings.json has no "codegraph prompt-hook" UserPromptSubmit hook', 'Optional. It adds symbol source to every prompt, also prompts that are not about code. Remove the entry unless you want that.');
  const hp = git('-C', DEST, 'config', '--get', 'core.hooksPath').stdout.trim();
  ok(hp === 'scripts/git-hooks', `core.hooksPath = ${hp || '(unset)'}`, 'Recommended: the pre-commit board check works for every provider. Run: git config core.hooksPath scripts/git-hooks');
  // Which models count as each tier, and what the Claude Code aliases resolve to in this shell.
  const tiers = loadTierModels(DEST);
  ok(!tiers.problem, `tier map (${tiers.source}): ${TIERS.map((k) => `${k} = ${tiers.models[k].join(' | ')}`).join('; ')}`, `Fix docs/kanban/tiers.json: ${tiers.problem}`);
  for (const tier of TIERS) {
    const alias = aliasForTier(tier, tiers.models);
    const { model, via } = resolveClaudeAlias(alias ?? '');
    ok(!!alias, `Claude Code tier ${tier}: ${alias ? `model "${alias}"${via ? ` runs ${model} (${via})` : ''}` : 'no alias resolves to a listed model'}`,
      'Optional, for Claude Code workers. List the model your alias runs in docs/kanban/tiers.json, or set ANTHROPIC_DEFAULT_<ALIAS>_MODEL. See docs/kanban/providers.md.');
  }
  if (process.env.CLAUDE_CODE_SUBAGENT_MODEL) {
    const m = process.env.CLAUDE_CODE_SUBAGENT_MODEL;
    ok(TIERS.every((k) => modelFitsTier(m, k, tiers.models)), `CLAUDE_CODE_SUBAGENT_MODEL=${m} forces every worker onto one model`, 'Workers on other tiers will be denied. Unset it, or see docs/kanban/providers.md.');
  }
  if (cfg?.mcp?.enabled !== false && fs.existsSync(dest('scripts/kanban/mcp-setup.mjs'))) {
    const m = spawnSync(process.execPath, [dest('scripts/kanban/mcp-setup.mjs'), '--check'], { cwd: DEST, encoding: 'utf8' });
    ok(m.status === 0, `MCP entries ${m.status === 0 ? 'up to date' : 'missing or out of date'}: ${m.stdout.split('\n')[0].replace(/^\[check\]\s*/, '')}`, 'Run: node scripts/kanban/mcp-setup.mjs (other tools: --provider codex|gemini|opencode|vscode --large <model> --medium <model> --small <model>)');
  }
  if (fs.existsSync(dest('scripts/kanban/git-setup.mjs'))) {
    const g = spawnSync(process.execPath, [dest('scripts/kanban/git-setup.mjs'), '--check'], { cwd: DEST, encoding: 'utf8' });
    ok(g.status === 0, `git merge drivers and hooks: ${(g.stdout || g.stderr).trim().replace(/^\[check\]\s*/, '')}`, 'Each developer runs once per clone: node scripts/kanban/git-setup.mjs');
  }
  const team = loadTeam(DEST);
  ok(team.exists && !team.problem, `${TEAM_FILE}: ${!team.exists ? 'missing' : team.problem ?? `${team.developers.length} developer${team.developers.length === 1 ? '' : 's'}, product owner ${team.product_owner}, votes ${team.signing === 'ssh' ? 'signed' : 'NOT signed'}`}`, team.exists ? `Fix ${TEAM_FILE}: ${team.problem}` : 'Run upgrade: it creates it from git config.');
  if (team.exists && !team.problem) {
    ok(team.signing === 'ssh', `decision votes are ${team.signing === 'ssh' ? 'signed with SSH keys' : 'not signed'}`, 'Without signatures an agent could write a vote file. Give each developer an SSH public "key" and set "signing": "ssh".');
    const sk = spawnSync('ssh-keygen', ['-Y', 'sign', '-?'], { encoding: 'utf8' });
    ok(team.signing !== 'ssh' || !sk.error, 'ssh-keygen is available to sign and verify votes', 'Install OpenSSH 8.1 or later (Git for Windows ships it).');
  }
  const r = spawnSync(process.execPath, [dest('scripts/kanban/render-board.mjs'), '--check'], { encoding: 'utf8' });
  ok(r.status === 0, `board check: ${(r.stdout || r.stderr).trim().split('\n').pop()}`, 'Fix the errors above, then run: node scripts/kanban/render-board.mjs');
  for (const [pass, msg, hint] of checks) console.log(`${pass ? 'ok  ' : 'WARN'}  ${msg}${pass ? '' : `\n      ${hint}`}`);
  process.exit(checks.some(([p], i) => !p && i < 3) || r.status !== 0 ? 1 : 0);
}

if (cmd === 'init') install(false);
else if (cmd === 'upgrade') install(true);
else if (cmd === 'doctor') doctor();
else {
  console.log(read(fileURLToPath(import.meta.url)).split('\n').slice(1, 16).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(cmd === 'help' || cmd === '--help' ? 0 : 1);
}
