#!/usr/bin/env node
// Serves the web board on localhost: a view of docs/kanban/board.json, its archive, and the handover notes,
// and the developers' decision cards and story proof (protocol 11).
//
//   node scripts/kanban/board-server.mjs                 serve on http://127.0.0.1:4477
//   node scripts/kanban/board-server.mjs --open          also open the page in the default browser
//   node scripts/kanban/board-server.mjs --port=5000     use another port (or set PORT)
//   node scripts/kanban/board-server.mjs --root=<dir>    read docs/kanban/ from another project
//   node scripts/kanban/board-server.mjs --as=<id>       vote as this developer of docs/kanban/team.json
//                                                        (default: the one whose email or name matches git config)
//   node scripts/kanban/board-server.mjs --key=<file>    sign votes with this SSH key (default: git config user.signingkey)
//   node scripts/kanban/board-server.mjs --read-only     no voting
//
// The page reloads by itself when board.json, a note, a vote, or a proof run changes.
// The board itself is never written here: board.json stays the only source of truth, written by ticket.mjs.
// The one thing this server writes is a developer's own vote: docs/kanban/votes/<CARD>/<developer>.json, signed
// with their SSH key when team.json says "signing": "ssh". Voting needs the token in the URL this server prints
// (the page keeps it for the tab), so another page or program on the machine cannot vote; the signing key is
// what keeps an agent from voting (protocol 11.4). Commit the vote files with your next change.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ABSTAIN, SETTINGS_CARD, loadProof, loadTeam, optionsOf, proofCard, proofSummary, proofTally, readVotes, settings, summary, tally, votersOf, writeVote } from './vote-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const root = path.resolve(opt('root') ?? path.join(here, '..', '..'));
const kanbanDir = path.join(root, 'docs', 'kanban');
const boardPath = path.join(kanbanDir, 'board.json');
const handoverDir = path.join(kanbanDir, 'handovers');
// Closed tickets that the archive command moved off the board: their records and their notes.
const archiveDir = path.join(handoverDir, 'archive');
const archivePath = path.join(kanbanDir, 'board-archive.json');
const pagePath = path.join(here, 'board-web', 'index.html');
const basePort = Number(opt('port') ?? process.env.PORT ?? 4477);
const NOT_NOTES = new Set(['_TEMPLATE.md', 'HANDOVERS.md']);
const token = crypto.randomBytes(16).toString('hex');

if (!fs.existsSync(boardPath)) {
  console.error(`No board found at ${boardPath}`);
  process.exit(1);
}

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const gitConfig = (key) => spawnSync('git', ['-C', root, 'config', '--get', key], { encoding: 'utf8' }).stdout?.trim() || null;

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json');

// ---------- who votes here ----------
// The developer: --as, KANBAN_DEVELOPER, or the team.json entry whose email or name matches git config.
function whoAmI(team) {
  const want = opt('as') ?? process.env.KANBAN_DEVELOPER;
  if (want) return team.developers.find((d) => d.id === want)?.id ?? null;
  const email = gitConfig('user.email')?.toLowerCase();
  const name = gitConfig('user.name')?.toLowerCase();
  return team.developers.find((d) => (email && d.email?.toLowerCase() === email) || (name && [d.name, d.id].some((x) => x?.toLowerCase() === name)))?.id ?? null;
}
// The SSH key that signs: --key, or git's user.signingkey (a file, or "key::<public key>" held by ssh-agent).
function keyFile() {
  let k = opt('key') ?? gitConfig('user.signingkey');
  if (!k) return null;
  if (k.startsWith('key::')) {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-key-')), 'key.pub');
    fs.writeFileSync(f, `${k.slice(5).trim()}\n`);
    return f;
  }
  if (k.startsWith('~')) k = path.join(os.homedir(), k.slice(1));
  return path.resolve(root, k);
}
const readOnly = args.includes('--read-only');

// ---------- decision cards and proof, for the page ----------
function cards() {
  const team = loadTeam(root);
  const board = JSON.parse(read(boardPath));
  if (!team.exists || team.problem) return { team: team.exists ? { problem: team.problem } : null, decisions: [], closed: [], proofs: [] };
  const me = whoAmI(team);
  const auto = settings(root, team);
  const decisions = (board.decisions_pending ?? []).map((card) => {
    const votes = readVotes(root, card.id, team);
    const t = tally(card, votes, team);
    return { ...card, options: optionsOf(card), voters: votersOf(card, team), tally: t, summary: summary(card, t), votes: votes.map(({ voter, choice, comment, at, valid, problem, tiebreak }) => ({ voter, choice, comment, at, valid, problem, tiebreak })) };
  });
  const stories = (board.stories ?? []).filter((t) => t?.proof_cmd && !t.archived);
  const proofs = stories
    .map((s) => {
      const manifest = loadProof(root, s.id);
      if (!manifest) return null;
      const votes = readVotes(root, proofCard(s.id), team);
      const pt = proofTally(manifest, votes, team, auto);
      return { id: s.id, title: s.title, status: s.status, manifest, tally: pt, summary: proofSummary(s.id, pt, manifest), votes: votes.filter((v) => v.run === manifest.run).map(({ voter, choice, comment, at, valid, problem }) => ({ voter, choice, comment, at, valid, problem })) };
    })
    .filter(Boolean);
  return {
    team: { developers: team.developers.map(({ id, name }) => ({ id, name: name ?? id })), product_owner: team.product_owner, signing: team.signing },
    me,
    can_vote: !readOnly && !!me && (team.signing !== 'ssh' || !!keyFile()),
    auto,
    decisions,
    closed: (board.decisions_closed ?? []).slice(-10).reverse(),
    proofs,
  };
}

// A vote from the page. Returns [status, body].
function vote(kind, body) {
  if (readOnly) return [403, { error: 'This server runs with --read-only.' }];
  const team = loadTeam(root);
  if (!team.exists || team.problem) return [400, { error: `docs/kanban/team.json: ${team.problem ?? 'missing'}` }];
  const me = whoAmI(team);
  if (!me) return [403, { error: 'No developer in docs/kanban/team.json matches your git user.email or user.name. Start the server with --as=<id>.' }];
  const board = JSON.parse(read(boardPath));
  const keyF = keyFile();
  const comment = String(body.comment ?? '').slice(0, 4000);
  if (kind === 'settings') return [200, writeVote(root, team, { card: SETTINGS_CARD, voter: me, choice: null, auto_approve: !!body.auto_approve, keyFile: keyF }).data];
  if (kind === 'proof') {
    const manifest = loadProof(root, String(body.story ?? ''));
    if (!manifest) return [404, { error: `${body.story} has no proof run.` }];
    if (manifest.status !== 'passed') return [409, { error: `${manifest.card} run ${manifest.run} is ${manifest.status}; only a run whose scenarios all passed is approved.` }];
    if (!['approve', 'changes'].includes(body.choice)) return [400, { error: 'choice is approve or changes' }];
    if (body.choice === 'changes' && !comment.trim()) return [400, { error: 'Say what to change in the comment.' }];
    return [200, writeVote(root, team, { card: manifest.card, voter: me, choice: body.choice, comment, run: manifest.run, keyFile: keyF }).data];
  }
  const card = (board.decisions_pending ?? []).find((d) => d.id === body.card);
  if (!card) return [404, { error: `${body.card} is not an open decision card.` }];
  const options = optionsOf(card).map((o) => o.id);
  if (kind === 'tiebreak') {
    if (me !== team.product_owner) return [403, { error: `Only the product owner (${team.product_owner}) breaks a tie.` }];
    const t = tally(card, readVotes(root, card.id, team), team);
    if (t.state !== 'tiebreak') return [409, { error: `${card.id} is not waiting on a tie-break: ${summary(card, t)}` }];
    if (!t.leading.includes(body.choice)) return [400, { error: `Choose one of the leading options: ${t.leading.join(', ')}` }];
    return [200, writeVote(root, team, { card: card.id, voter: me, choice: body.choice, comment, tiebreak: true, keyFile: keyF }).data];
  }
  if (!votersOf(card, team).includes(me)) return [403, { error: `${me} is not a voter on ${card.id}.` }];
  if (![...options, ABSTAIN].includes(body.choice)) return [400, { error: `choice is one of ${[...options, ABSTAIN].join(', ')}` }];
  if (body.choice === 'answer' && !comment.trim()) return [400, { error: 'Write your answer in the comment.' }];
  return [200, writeVote(root, team, { card: card.id, voter: me, choice: body.choice, comment, keyFile: keyF }).data];
}

// Live reload: one Server-Sent Events stream per open page, pinged when docs/kanban/ or a proof run changes.
const clients = new Set();
let timer;
function changed() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    for (const c of clients) c.write('event: change\ndata: {}\n\n');
  }, 200);
}
try {
  fs.watch(kanbanDir, { recursive: true }, changed);
} catch {
  // Recursive watch is missing on some platforms (older Linux Node). Poll the files that matter.
  fs.watchFile(boardPath, { interval: 1000 }, changed);
  fs.watch(handoverDir, changed);
}

const MEDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.webm': 'video/webm', '.mp4': 'video/mp4', '.zip': 'application/zip', '.log': 'text/plain; charset=utf-8' };

const routes = {
  '/': (req, res) => send(res, 200, read(pagePath), 'text/html; charset=utf-8'),
  '/api/board': (req, res) => {
    const text = read(boardPath);
    try {
      JSON.parse(text);
    } catch (e) {
      return sendJson(res, 500, { error: `board.json is not valid JSON: ${e.message}` });
    }
    send(res, 200, text, 'application/json');
  },
  '/api/handovers': (req, res) => {
    const notes = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md') && !NOT_NOTES.has(f)).map((f) => f.slice(0, -3)) : []);
    sendJson(res, 200, [...new Set([...notes(handoverDir), ...notes(archiveDir)])]);
  },
  // The archived records, by group. Empty when nothing is archived.
  '/api/archive': (req, res) => {
    const text = read(archivePath) ?? '{}';
    try {
      JSON.parse(text);
    } catch (e) {
      return sendJson(res, 500, { error: `board-archive.json is not valid JSON: ${e.message}` });
    }
    send(res, 200, text, 'application/json');
  },
  '/api/meta': (req, res) => sendJson(res, 200, { project: path.basename(root) }),
  '/api/flags': (req, res) => send(res, 200, read(path.join(handoverDir, 'HANDOVERS.md')) ?? ''),
  '/api/cards': (req, res) => {
    try {
      sendJson(res, 200, cards());
    } catch (e) {
      sendJson(res, 500, { error: e.message });
    }
  },
  '/api/events': (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
  },
};
const POSTS = { '/api/vote': 'vote', '/api/tiebreak': 'tiebreak', '/api/proof': 'proof', '/api/settings': 'settings' };

function post(req, res, kind) {
  // Only the page this server opened: same origin, and the token from its URL.
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return sendJson(res, 403, { error: 'Cross-origin request refused.' });
  const given = String(req.headers['x-kanban-token'] ?? '');
  if (given.length !== token.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token))) {
    return sendJson(res, 403, { error: 'Open the board from the address the board server printed (it carries the voting token).' });
  }
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 65536) req.destroy();
  });
  req.on('end', () => {
    try {
      const [status, out] = vote(kind, JSON.parse(body || '{}'));
      sendJson(res, status, out);
      if (status === 200) changed();
    } catch (e) {
      sendJson(res, 500, { error: e.message });
    }
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && POSTS[url.pathname]) return post(req, res, POSTS[url.pathname]);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Only GET, and POST for votes.');
  if (routes[url.pathname]) return routes[url.pathname](req, res);
  // Proof media of a run: .kanban/proof/<STORY>/<run>/<file>. The path must stay inside the run folder.
  const media = url.pathname.match(/^\/api\/proof-media\/([A-Za-z]+-\d+)\/([\w.-]+)\/(.+)$/);
  if (media) {
    const dir = path.join(root, '.kanban', 'proof', media[1], media[2]);
    const file = path.resolve(dir, decodeURIComponent(media[3]));
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MEDIA[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return fs.createReadStream(file).pipe(res);
  }
  // Handover note by ticket ID. The strict ID pattern keeps requests inside handovers/.
  const id = url.pathname.match(/^\/api\/handovers\/([A-Za-z]+-\d+)$/)?.[1];
  const note = id && (read(path.join(handoverDir, `${id}.md`)) ?? read(path.join(archiveDir, `${id}.md`)));
  if (note !== null && note !== undefined) return send(res, 200, note, 'text/markdown; charset=utf-8');
  send(res, 404, 'Not found');
});

// One 'error' and one 'listening' handler for every attempt. Passing a callback to each listen() call
// would register one 'listening' listener per busy port, and all of them would fire on success.
let port = basePort;
let triesLeft = 10;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && triesLeft-- > 0) return server.listen(++port, '127.0.0.1');
  console.error(e.message);
  process.exit(1);
});
server.on('listening', () => {
  const base = `http://127.0.0.1:${server.address().port}/`;
  const url = readOnly ? base : `${base}#token=${token}`;
  const rel = path.relative(process.cwd(), boardPath);
  if (port !== basePort) console.log(`Ports ${basePort}-${port - 1} are in use (another board server may still be running).`);
  console.log(`Kanban board: ${url}  (reading ${rel.startsWith('..') ? boardPath : rel}; Ctrl+C to stop)`);
  const team = loadTeam(root);
  if (team.exists && !team.problem && !readOnly) {
    const me = whoAmI(team);
    const key = keyFile();
    console.log(
      me
        ? `Voting as ${me}${team.signing === 'ssh' ? (key ? `, signing with ${key}` : '; no signing key: set git config user.signingkey or pass --key=<file>') : ' (team.json "signing": "none": votes are not signed)'}.`
        : 'No developer in docs/kanban/team.json matches your git user.email or user.name: voting is off. Start with --as=<id>.',
    );
  }
  if (args.includes('--open')) {
    const [cmd, cmdArgs] =
      process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
});
server.listen(port, '127.0.0.1');
