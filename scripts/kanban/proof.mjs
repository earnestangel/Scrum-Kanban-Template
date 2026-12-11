#!/usr/bin/env node
// Story proof runs (protocol 11.5). ticket.mjs proof <STORY> --submit calls "start"; agents never call this.
//
//   node scripts/kanban/proof.mjs start <STORY>              starts a run: local (in the background), or
//                                                           the CI job board.json proof.ci_cmd names
//   node scripts/kanban/proof.mjs run <STORY> [--run <id>] [--link <url>]
//                                                           runs the story's proof_cmd now (the CI job, or
//                                                           the background process "start" spawns)
//
// A run executes the story's proof_cmd with KANBAN_PROOF_DIR set to .kanban/proof/<STORY>/<run>/ (local, never
// committed). Point Playwright there (see docs/voting-and-proof.md): outputDir for screenshots, videos and
// traces, and a JSON reporter at $KANBAN_PROOF_DIR/report.json for one scenario per test. Media under
// board.json proof.dir (default test-results/) written during the run are collected too. Without a report the
// run is one scenario that passed when the command exited 0.
//
// The result is docs/kanban/proof/<STORY>.json (committed): the run, its status, and per scenario its status and
// media (file, kind, sha256). Media stay out of git; a CI run sets --link (or KANBAN_PROOF_LINK) to where its
// artifacts are kept. The developers approve the run on the web board.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findTicket, loadBoard, nowIso } from './board-lib.mjs';
import { PROOF_DIR, proofCard, proofFile } from './vote-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const [cmd, story, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : rest.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
};
const fail = (msg) => {
  console.error(`proof.mjs: ${msg}`);
  process.exit(1);
};
if (!['start', 'run'].includes(cmd) || !/^[A-Z]+-\d+$/i.test(story ?? '')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1).filter((l) => l.startsWith('//')).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(cmd ? 1 : 0);
}

const board = loadBoard(root);
const t = findTicket(board, story.toUpperCase());
if (!t) fail(`${story} is not on the board.`);
if (!t.proof_cmd) fail(`${t.id} has no proof_cmd.`);
const cfg = { runner: 'local', dir: 'test-results', ci_cmd: null, timeout_minutes: 30, ...(board.proof && typeof board.proof === 'object' ? board.proof : {}) };
const manifestPath = proofFile(root, t.id);
const write = (m) => {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
};
const runId = () => nowIso().replace(/[-:]/g, '').replace('T', '-').replace('Z', '');
const mediaDir = (run) => `.kanban/proof/${t.id}/${run}`;

if (cmd === 'start') {
  const run = runId();
  const base = { story: t.id, card: proofCard(t.id), run, status: 'running', runner: cfg.runner, cmd: t.proof_cmd, started_at: nowIso(), finished_at: null, media_dir: mediaDir(run), scenarios: [] };
  if (cfg.runner === 'ci') {
    if (!cfg.ci_cmd) fail('board.json proof.runner is "ci", but proof.ci_cmd is not set: the command that starts the proof job, with {story} and {run}.');
    const line = cfg.ci_cmd.replaceAll('{story}', t.id).replaceAll('{run}', run);
    const r = spawnSync(line, { cwd: root, shell: true, encoding: 'utf8' });
    if (r.status !== 0) fail(`the proof job did not start (${line}):\n${(r.stderr || r.stdout).trim()}`);
    write({ ...base, status: 'requested' });
    console.log(`${base.card} run ${run} requested from CI; the job records the result in ${PROOF_DIR}/${t.id}.json and the developers approve it on the web board.`);
    process.exit(0);
  }
  write(base);
  // The run goes on after this process ends; the manifest says when it is done.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run', t.id, '--run', run], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  console.log(`${base.card} run ${run} running; the results appear on the web board, where the developers approve them. Check it with: ticket.mjs proof ${t.id}`);
  process.exit(0);
}

// ---------- run ----------
const run = opt('run') ?? runId();
const outRel = mediaDir(run);
const out = path.join(root, outRel);
fs.mkdirSync(out, { recursive: true });
const started = nowIso();
const startedMs = Date.now();
const runner = process.env.CI ? 'ci' : 'local';
const link = opt('link') ?? process.env.KANBAN_PROOF_LINK ?? null;
write({ story: t.id, card: proofCard(t.id), run, status: 'running', runner, cmd: t.proof_cmd, started_at: started, finished_at: null, media_dir: outRel, link, scenarios: [] });

const r = spawnSync(t.proof_cmd, {
  cwd: root,
  shell: true,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  timeout: Number(cfg.timeout_minutes) * 60e3,
  env: { ...process.env, KANBAN_PROOF_DIR: out, KANBAN_PROOF_STORY: t.id, KANBAN_PROOF_RUN: run, PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(out, 'report.json'), PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(out, 'report.json') },
});
fs.writeFileSync(path.join(out, 'output.log'), `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`);

const KIND = { '.png': 'screenshot', '.jpg': 'screenshot', '.jpeg': 'screenshot', '.webp': 'screenshot', '.webm': 'video', '.mp4': 'video', '.zip': 'trace' };
const kindOf = (f) => KIND[path.extname(f).toLowerCase()] ?? null;
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
// A media file inside the run folder, copied there first when the command wrote it elsewhere.
function keep(abs) {
  if (!fs.existsSync(abs) || !kindOf(abs)) return null;
  let at = abs;
  const inside = path.relative(out, abs);
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    at = path.join(out, 'collected', path.relative(root, abs).replace(/^(\.\.[\\/])+/, '').replace(/[:]/g, '_'));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.copyFileSync(abs, at);
  }
  return { file: path.relative(out, at).replace(/\\/g, '/'), kind: kindOf(at), sha256: sha(at) };
}

// Playwright's JSON report: one scenario per test, with its attachments.
let scenarios = [];
const report = path.join(out, 'report.json');
if (fs.existsSync(report)) {
  try {
    const rep = JSON.parse(fs.readFileSync(report, 'utf8'));
    const visit = (suite, titles) => {
      const named = suite.title && !/\.(spec|test)\.[cm]?[jt]sx?$/.test(suite.title) ? [...titles, suite.title] : titles;
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests ?? []) {
          const res = (test.results ?? []).at(-1) ?? {};
          scenarios.push({
            title: [...named, spec.title].join(' › ') + (test.projectName ? ` [${test.projectName}]` : ''),
            status: res.status === 'passed' ? 'passed' : res.status === 'skipped' ? 'skipped' : 'failed',
            ...(res.error?.message ? { error: String(res.error.message).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 500) } : {}),
            media: (res.attachments ?? []).map((a) => (a.path ? keep(path.resolve(root, a.path)) : null)).filter(Boolean),
          });
        }
      }
      for (const s of suite.suites ?? []) visit(s, named);
    };
    for (const s of rep.suites ?? []) visit(s, []);
  } catch (e) {
    scenarios = [];
    fs.appendFileSync(path.join(out, 'output.log'), `\nproof.mjs: report.json is not a Playwright JSON report: ${e.message}\n`);
  }
}
// Media the command wrote under proof.dir during this run, and any in the run folder not yet listed.
const listed = new Set(scenarios.flatMap((s) => s.media.map((m) => m.file)));
const loose = [...walk(path.join(root, cfg.dir)).filter((f) => fs.statSync(f).mtimeMs >= startedMs - 1000), ...walk(out)].map(keep).filter((m) => m && !listed.has(m.file) && listed.add(m.file));
if (!scenarios.length) scenarios.push({ title: t.proof_cmd, status: r.status === 0 ? 'passed' : 'failed', media: loose });
else if (loose.length) scenarios.push({ title: 'Other media of the run', status: 'passed', media: loose });

const ok = r.status === 0 && scenarios.every((s) => s.status !== 'failed');
write({
  story: t.id,
  card: proofCard(t.id),
  run,
  status: r.error && !r.status ? 'error' : ok ? 'passed' : 'failed',
  runner,
  cmd: t.proof_cmd,
  started_at: started,
  finished_at: nowIso(),
  exit_code: r.status,
  media_dir: outRel,
  link,
  scenarios,
});
console.log(`${proofCard(t.id)} run ${run}: ${ok ? 'passed' : 'failed'}, ${scenarios.length} scenario${scenarios.length === 1 ? '' : 's'}, ${scenarios.reduce((n, s) => n + s.media.length, 0)} media files in ${outRel}.`);
process.exit(ok ? 0 : 1);
