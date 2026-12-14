// 0.10: the MCP server, mcp-setup, and the token-saving board commands (verify, review-pack, handover --json,
// context --budget, --terse), with their hook rules.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { LUNA, OPUS, SONNET, sandbox } from './helpers.mjs';

const claim = (sb, id = 'TASK-001', model = SONNET) => sb.ticket(['claim', id, '--worker', 'w', '--model', model]);
const handover = (sb, fields, id = 'TASK-001') => sb.ticket(['handover', id, '--status', 'REVIEW', '--json', '-', '--terse'], { input: JSON.stringify(fields) });
const GOOD = { summary: 'Built it.', files_changed: ['src/a.js'], acceptance: [{ met: true, evidence: 'verify passes' }], choices_made: [] };

// JSON-RPC over stdio: initialize, then each call; returns the responses after initialize.
function mcp(sb, role, env, calls) {
  const msgs = [
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 1, ...c })),
  ];
  const r = sb.run('scripts/kanban/mcp-server.mjs', ['--role', role], { env, input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n' });
  return r.stdout.trim().split('\n').map((l) => JSON.parse(l));
}
const call = (name, args = {}) => ({ method: 'tools/call', params: { name, arguments: args } });
const text = (res) => res.result.content[0].text;

test('verify: runs verify_cmd, keeps the log, prints PASS or FAIL with the failing lines', () => {
  const sb = sandbox();
  const pass = sb.ticket(['verify', 'TASK-001']);
  assert.equal(pass.status, 0);
  assert.match(pass.stdout, /TASK-001 verify PASS/);
  const rec = JSON.parse(sb.read('.kanban/verify/TASK-001.json'));
  assert.equal(rec.ok, true);
  assert.ok(fs.existsSync(sb.file(rec.log)));
  const b = sb.board();
  b.tasks[0].verify_cmd = 'node -e "console.log(\'not ok 1 - adds\'); process.exit(3)"';
  sb.setBoard(b);
  const failed = sb.ticket(['verify', 'TASK-001']);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /verify FAIL \(exit 3\)/);
  assert.match(failed.stdout, /Failing lines:\n {2}not ok 1 - adds/);
});

test('handover --json: REVIEW needs every item met, a verify PASS since the claim, and choices_made', () => {
  const sb = sandbox();
  assert.equal(claim(sb).status, 0);
  assert.match(handover(sb, GOOD).stderr, /verify PASS since the claim/);
  assert.equal(sb.ticket(['verify', 'TASK-001']).status, 0);
  assert.match(handover(sb, { ...GOOD, acceptance: [] }).stderr, /has 1 acceptance item; "acceptance" has 0/);
  assert.match(handover(sb, { ...GOOD, acceptance: [{ met: false, evidence: 'x' }] }).stderr, /item 1 is not met/);
  assert.match(handover(sb, { ...GOOD, choices_made: undefined }).stderr, /choices_made/);
  assert.match(handover(sb, { ...GOOD, colour: 'x' }).stderr, /"colour" is not one of them/);
  const ok = handover(sb, GOOD);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'TASK-001 is REVIEW.');
  const note = sb.read('docs/kanban/handovers/TASK-001.md');
  assert.match(note, /\*\*Summary\*\*\nBuilt it\./);
  assert.match(note, /\| 1 \| works \| yes \| verify passes \|/);
  assert.match(note, /\*\*Verify\*\*\n`node -e 0`: PASS/);
  assert.match(note, /\*\*Choices I made\*\*\nNone\./);
});

test('--terse prints the result line and a count of decisions, not the list', () => {
  const sb = sandbox();
  assert.equal(sb.ticket(['decision', 'new', '--question', 'Which queue?', '--blocks', 'TASK-002', '--agent', 'c', '--model', OPUS]).status, 0);
  const r = sb.ticket(['claim', 'TASK-001', '--worker', 'w', '--model', SONNET, '--terse']);
  assert.equal(r.stdout.trim(), 'TASK-001 claimed by w on claude-sonnet-5-5 (tier medium).\nWaiting on the user: 1 decision (DEC-001). The list: node scripts/kanban/render-board.mjs --check');
  assert.doesNotMatch(claim(sb, 'TASK-002').stderr + sb.ticket(['show', 'TASK-001']).stdout, /BOARD\.md written/);
});

test('decision --blocks moves a decision to other tickets', () => {
  const sb = sandbox();
  sb.ticket(['decision', 'new', '--question', 'Q?', '--blocks', 'TASK-001', '--agent', 'c', '--model', OPUS]);
  const r = sb.ticket(['decision', 'DEC-001', '--blocks', 'TASK-002', '--agent', 'c', '--model', OPUS]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(sb.board().decisions_pending[0].blocks, ['TASK-002']);
  assert.equal(claim(sb).status, 0);
});

test('review: REWORK needs a reason; stats counts the reasons', () => {
  const sb = sandbox();
  claim(sb);
  sb.ticket(['verify', 'TASK-001']);
  handover(sb, GOOD);
  const review = (extra) => sb.ticket(['review', 'TASK-001', ...extra, '--reviewer', 'c', '--model', OPUS, '--text', 'Checked.']);
  assert.match(review(['--outcome', 'REWORK']).stderr, /REWORK needs --reason/);
  assert.equal(review(['--outcome', 'REWORK', '--reason', 'tests']).status, 0);
  assert.deepEqual(sb.task('TASK-001').rework_reasons, ['tests']);
  claim(sb);
  sb.ticket(['verify', 'TASK-001']);
  handover(sb, GOOD);
  assert.match(review(['--outcome', 'DONE', '--reason', 'tests']).stderr, /--reason goes with --outcome REWORK/);
  assert.equal(review(['--outcome', 'DONE']).status, 0);
  assert.match(sb.ticket(['stats']).stdout, /Rework reasons: tests 1\./);
  assert.deepEqual(JSON.parse(sb.ticket(['stats', '--json']).stdout).all.rework_reasons, { tests: 1 });
});

test('context --budget keeps the findings for the ticket files and counts the rest', () => {
  const sb = sandbox();
  fs.mkdirSync(sb.file('docs/findings'), { recursive: true });
  // Every finding file needs its index line, so each is indexed right after it is written.
  sb.write('docs/findings/a.md', '# A\n');
  assert.equal(sb.ticket(['finding', 'docs/findings/a.md', '--summary', 'How a works.', '--paths', 'src/**', '--agent', 'w']).status, 0);
  sb.write('docs/findings/b.md', '# B\n');
  assert.equal(sb.ticket(['finding', 'docs/findings/b.md', '--summary', 'Billing trap.', '--paths', 'billing/**', '--agent', 'w']).status, 0);
  assert.match(sb.read('docs/kanban/KNOWLEDGE.md'), /How a works\. \(paths: src\/\*\*\)/);
  const full = sb.ticket(['context', 'TASK-001']).stdout;
  assert.match(full, /Billing trap/);
  const lean = sb.ticket(['context', 'TASK-001', '--budget', '2000']).stdout;
  assert.match(lean, /How a works/);
  assert.doesNotMatch(lean, /Billing trap/);
  assert.match(lean, /1 other finding do not name this ticket's files/);
  assert.match(sb.ticket(['context', 'TASK-001', '--budget', '100']).stderr, /500 or more/);
});

test('context --budget gives the Summary of a required ticket with a structured handover', () => {
  const sb = sandbox();
  claim(sb);
  sb.ticket(['verify', 'TASK-001']);
  handover(sb, { ...GOOD, summary: 'Added the queue client.', notes: 'A long note '.repeat(50) });
  sb.ticket(['review', 'TASK-001', '--outcome', 'DONE', '--reviewer', 'c', '--model', OPUS, '--text', 'ok']);
  const lean = sb.ticket(['context', 'TASK-002', '--budget', '4000']).stdout;
  assert.match(lean, /Added the queue client\.\n\n\*Summary only\. The full entry: docs\/kanban\/handovers\/TASK-001\.md\*/);
  assert.doesNotMatch(lean, /A long note/);
});

test('review-pack: acceptance, handover, verify, and files outside context.files', () => {
  const sb = sandbox();
  const git = (...a) => spawnSync('git', ['-C', sb.dir, ...a], { encoding: 'utf8' });
  git('init', '-q');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
  claim(sb);
  fs.mkdirSync(sb.file('src'), { recursive: true });
  sb.write('src/a.js', 'x\n');
  sb.write('other.js', 'y\n');
  sb.ticket(['verify', 'TASK-001']);
  handover(sb, GOOD);
  const pack = sb.ticket(['review-pack', 'TASK-001']).stdout;
  assert.match(pack, /## Acceptance\n\n1\. works/);
  assert.match(pack, /\*\*Summary\*\*\nBuilt it\./);
  assert.match(pack, /Last run on this machine: PASS/);
  assert.match(pack, /## Files changed \(2, 1 outside context\.files\)/);
  assert.match(pack, /- other\.js {2}← outside/);
  assert.match(pack, /- src\/a\.js\n/);
});

test('archive all: closed tickets of DONE stories with a Digest; stories without one are named', () => {
  const sb = sandbox();
  for (const id of ['TASK-001', 'TASK-002']) {
    claim(sb, id);
    sb.ticket(['verify', id]);
    handover(sb, GOOD, id);
    sb.ticket(['review', id, '--outcome', 'DONE', '--reviewer', 'c', '--model', OPUS, '--text', 'ok']);
  }
  assert.equal(sb.ticket(['close', 'STORY-001', '--agent', 'c', '--model', OPUS, '--text', 'Knowledge: none']).status, 0);
  const none = sb.ticket(['archive', 'all', '--agent', 'c', '--model', OPUS]);
  assert.match(none.stderr, /nothing to archive\. Not archived, no Digest[^:]*: STORY-001/);
  const state = sb.read('docs/kanban/handovers/STORY-001.md').match(/## STATE[^\n]*\n\n([\s\S]*?)\n\n---/)[1];
  sb.ticket(['state', 'STORY-001', '--agent', 'c', '--model', OPUS, '--text', `${state}\n\n**Digest**\n- Built a.`]);
  const r = sb.ticket(['archive', 'all', '--agent', 'c', '--model', OPUS]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 tickets archived/);
  assert.equal(sb.task('TASK-001').archived, true);
});

test('wip_limit: claim and dispatch allow as many tickets as the user set', () => {
  const sb = sandbox();
  const b = sb.board();
  b.tasks[1].requires = [];
  sb.setBoard(b);
  sb.render();
  assert.equal(claim(sb).status, 0);
  assert.match(claim(sb, 'TASK-002').stderr, /already IN_PROGRESS \(wip_limit 1\)/);
  const b2 = sb.board();
  b2.wip_limit = 2;
  sb.setBoard(b2);
  sb.render();
  assert.equal(claim(sb, 'TASK-002').status, 0);
});

test('create --order and the grooming warning for acceptance that postpones work', () => {
  const sb = sandbox();
  const c = sb.ticket(['create', 'task', '--title', 'T', '--parent', 'STORY-001', '--order', '3', '--agent', 'c', '--model', OPUS]);
  assert.equal(c.status, 0, c.stderr);
  assert.equal(sb.task('TASK-003').order, 3);
  const g = sb.ticket(['groom', 'TASK-003', '--acceptance', 'The list shows rows', '--acceptance', 'Sorting comes later', '--acceptance', 'Paging later (TASK-009)', '--agent', 'c', '--model', OPUS]);
  assert.match(g.stdout, /Warning: acceptance that postpones work[^\n]*\n- 2\. Sorting comes later\n/);
  assert.doesNotMatch(g.stdout, /- 3\. Paging/);
});

test('mcp-server: role-scoped tools; a worker runs a ticket with tool calls only', () => {
  const sb = sandbox();
  const env = { KANBAN_TIER: 'medium', KANBAN_MODEL: SONNET };
  const [init, list, ...calls] = mcp(sb, 'worker', env, [
    { method: 'tools/list' },
    call('kanban_context', { id: 'TASK-001' }),
    call('kanban_claim', { id: 'TASK-001' }),
    call('kanban_verify', { id: 'TASK-001' }),
    call('kanban_handover', { id: 'TASK-001', status: 'REVIEW', ...GOOD }),
    call('kanban_groom', { id: 'TASK-002', points: 5 }),
    call('kanban_protocol', { section: '6.5' }),
  ]);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const names = list.result.tools.map((t) => t.name);
  assert.deepEqual(names.sort(), ['kanban_ask', 'kanban_checkpoint', 'kanban_claim', 'kanban_context', 'kanban_decision_status', 'kanban_finding', 'kanban_flag', 'kanban_handover', 'kanban_lock', 'kanban_protocol', 'kanban_renew', 'kanban_show', 'kanban_team', 'kanban_unlock', 'kanban_verify']);
  const [context, claimed, verified, handed, groom, protocol] = calls;
  assert.match(text(context), /# Context pack: TASK-001/);
  assert.equal(text(claimed), 'TASK-001 claimed by medium-worker on claude-sonnet-5-5 (tier medium).');
  assert.match(text(verified), /verify PASS/);
  assert.equal(text(handed), 'TASK-001 is REVIEW.');
  assert.equal(groom.result.isError, true);
  assert.match(text(groom), /Unknown tool "kanban_groom" for the worker role/);
  assert.match(text(protocol), /^### 6\.5\. Worker Procedure/);
  assert.equal(sb.task('TASK-001').worker_model, undefined);
  assert.equal(sb.task('TASK-001').done_by_model, SONNET);
});

test('mcp-server: the worker entry serves its tier; writes need KANBAN_MODEL; a failed verify is a result', () => {
  const sb = sandbox();
  const [, wrongTier] = mcp(sb, 'worker', { KANBAN_TIER: 'small', KANBAN_MODEL: 'claude-haiku-4-5' }, [call('kanban_claim', { id: 'TASK-001' })]);
  assert.equal(wrongTier.result.isError, true);
  assert.match(text(wrongTier), /TASK-001 is tier "medium"; this worker entry serves "small"/);
  const [, noModel] = mcp(sb, 'worker', { KANBAN_TIER: 'medium' }, [call('kanban_claim', { id: 'TASK-001' })]);
  assert.match(text(noModel), /KANBAN_MODEL is not set/);
  const [, offTier] = mcp(sb, 'worker', { KANBAN_TIER: 'medium', KANBAN_MODEL: OPUS }, [call('kanban_claim', { id: 'TASK-001' })]);
  assert.equal(offTier.result.isError, true);
  assert.match(text(offTier), /tier "medium"/);
  const b = sb.board();
  b.tasks[0].verify_cmd = 'node -e "process.exit(2)"';
  sb.setBoard(b);
  const [, failed] = mcp(sb, 'worker', { KANBAN_TIER: 'medium', KANBAN_MODEL: SONNET }, [call('kanban_verify', { id: 'TASK-001' })]);
  assert.equal(failed.result.isError, false);
  assert.match(text(failed), /verify FAIL \(exit 2\)/);
});

test('mcp-server: coordinator tools, protocol resources, and the usage log in stats', () => {
  const sb = sandbox();
  const [, list, brief, groom, res, missing] = mcp(sb, 'coordinator', { KANBAN_MODEL: OPUS }, [
    { method: 'tools/list' },
    call('kanban_brief'),
    call('kanban_groom', { id: 'TASK-002', acceptance: ['works', 'is fast'], note: 'Approach two.' }),
    { method: 'resources/read', params: { uri: 'kanban://protocol/3.1' } },
    { method: 'nope' },
  ]);
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes('kanban_review_pack') && names.includes('kanban_decision'));
  assert.ok(!names.includes('kanban_claim') && !names.includes('kanban_handover'));
  assert.match(text(brief), /^board OK/);
  assert.match(text(groom), /^TASK-002 groomed/);
  assert.deepEqual(sb.task('TASK-002').acceptance, ['works', 'is fast']);
  assert.match(sb.read('docs/kanban/handovers/TASK-002.md'), /Approach two\./);
  assert.match(res.result.contents[0].text, /^### 3\.1\. Definition of Groomed/);
  assert.equal(missing.error.code, -32601);
  const usage = sb.read('.kanban/usage.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(usage.map((u) => u.tool), ['kanban_brief', 'kanban_groom']);
  assert.match(sb.ticket(['stats']).stdout, /MCP board tools on this machine: 2 calls/);
  const [, weak] = mcp(sb, 'coordinator', { KANBAN_MODEL: SONNET }, [call('kanban_groom', { id: 'TASK-002', points: 5 })]);
  assert.match(text(weak), /needs a model listed for tier "large"/);
});

test('mcp-setup: Claude Code entries and tier agents; other providers once their models are set', () => {
  const sb = sandbox({ tiers: { large: ['*opus*', '*gpt-6.1-sol'], medium: ['*sonnet*', '*gpt-6-luna'], small: ['*haiku*', '*gpt-6-luna'] } });
  const setup = (args = []) => sb.run('scripts/kanban/mcp-setup.mjs', args);
  assert.equal(setup(['--check']).status, 1);
  assert.equal(setup().status, 0);
  assert.equal(setup(['--check']).status, 0);
  const mcpJson = JSON.parse(sb.read('.mcp.json'));
  assert.deepEqual(mcpJson.mcpServers.kanban.args, ['scripts/kanban/mcp-server.mjs', '--role', 'coordinator']);
  assert.equal(mcpJson.mcpServers.kanban.env.KANBAN_MODEL, 'opus');
  const agent = sb.read('.claude/agents/ticket-worker-small.md');
  assert.match(agent, /^model: haiku$/m);
  assert.match(agent, /^disallowedTools: mcp__kanban__\*$/m);
  assert.match(agent, /KANBAN_TIER: "small"/);
  const bad = setup(['--provider', 'codex', '--large', LUNA]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not listed for tier "large"/);
  assert.equal(setup(['--provider', 'codex', '--large', 'gpt-6.1-sol', '--medium', 'gpt-6-luna', '--small', 'gpt-6-luna']).status, 0);
  const toml = sb.read('.codex/config.toml');
  assert.match(toml, /\[mcp_servers\.kanban-worker-medium\]\ncommand = "node"\nargs = \["scripts\/kanban\/mcp-server\.mjs", "--role", "worker"\]\nenv = \{ KANBAN_TIER = "medium", KANBAN_MODEL = "gpt-6-luna" \}/);
  assert.equal(JSON.parse(sb.read('.scrum-kanban.json')).mcp.models.codex.large, 'gpt-6.1-sol');
  // Run again: the marked block is replaced, not repeated.
  setup();
  assert.equal(sb.read('.codex/config.toml').match(/scrum-kanban:mcp:start/g).length, 1);
});

test('hook: tier worker agents, and who may call the kanban MCP tools', () => {
  const sb = sandbox();
  sb.run('scripts/kanban/mcp-setup.mjs');
  const opus = sb.transcript('main', OPUS);
  const dispatch = (type, model) => ({ tool_name: 'Agent', tool_input: { subagent_type: type, prompt: 'Ticket: TASK-001.', ...(model ? { model } : {}) }, transcript_path: opus });
  assert.equal(sb.hook(dispatch('ticket-worker-medium')).decision, 'allow');
  const wrong = sb.hook(dispatch('ticket-worker-small'));
  assert.equal(wrong.decision, 'deny');
  assert.match(wrong.reason, /Dispatch ticket-worker-medium/);
  assert.equal(sb.hook(dispatch('ticket-worker-medium', 'opus')).decision, 'deny');
  const mcpCall = (tool, extra = {}) => ({ tool_name: tool, tool_input: {}, transcript_path: opus, ...extra });
  const sub = { agent_id: 'a1', agent_type: 'ticket-worker-medium' };
  assert.equal(sb.hook(mcpCall('mcp__kanban__kanban_groom')).decision, 'allow');
  assert.equal(sb.hook(mcpCall('mcp__kanban__kanban_groom', { transcript_path: sb.transcript('m2', SONNET) })).decision, 'deny');
  assert.equal(sb.hook(mcpCall('mcp__kanban__kanban_groom', sub)).decision, 'deny');
  assert.equal(sb.hook(mcpCall('mcp__kanban__kanban_show', sub)).decision, 'allow');
  assert.equal(sb.hook(mcpCall('mcp__kanban-worker__kanban_claim', sub)).decision, 'allow');
  assert.equal(sb.hook(mcpCall('mcp__kanban-worker__kanban_claim')).decision, 'deny');
});

test('installer: skills for every tool, .kanban/ ignored, MCP entries written', () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(sandbox().dir), 'kanban-install-'));
  spawnSync('git', ['init', '-q', dir]);
  const r = spawnSync(process.execPath, [path.resolve('bin/scrum-kanban.mjs'), 'init', '--no-git-hooks'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const d of ['.claude/skills', '.agents/skills']) for (const s of ['kanban-worker', 'kanban-coordinator', 'kanban-validator']) assert.ok(fs.existsSync(path.join(dir, d, s, 'SKILL.md')), `${d}/${s}`);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.kanban\/$/m);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8')).mcpServers.kanban);
  assert.ok(fs.existsSync(path.join(dir, '.claude/agents/ticket-worker-medium.md')));
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')).permissions.allow.includes('mcp__kanban__kanban_groom'));
  assert.match(r.stdout, /mcp {6}(create|update) {2}\.mcp\.json/);
});
