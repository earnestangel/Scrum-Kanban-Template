// Decision cards and story proof (protocol section 11): the team roster, the developers' votes, and how a
// card passes. Shared by ticket.mjs, render-board.mjs, board-server.mjs, proof.mjs, and the merge check.
// Plain Node, no dependencies; signatures use OpenSSH (ssh-keygen -Y sign / verify, OpenSSH 8.1 or later).
//
// docs/kanban/team.json (the team's, never an agent's):
//   { "developers": [ { "id": "alice", "name": "Alice", "key": "ssh-ed25519 AAAA..." } ],
//     "product_owner": "alice", "vote_deadline_hours": 72, "signing": "ssh" }
//
// A vote is a file a developer's dashboard writes: docs/kanban/votes/<CARD>/<developer>.json, and with
// "signing": "ssh" its SSH signature <developer>.json.sig made with that developer's key. An agent has no
// vote: it cannot make a signature that verifies against a developer's key in team.json. A product owner's
// tie-break is <developer>.tiebreak.json. Settings (auto-approve) are votes/_settings/<developer>.json.
//
// The rule (protocol 11.3):
//   one voter          their vote passes the card
//   two or more        consensus: every voter voted (or abstained), at least one chose, all chose the same
//   past the deadline  majority: the option with more than half of the votes cast passes
//   a tie              the product owner chooses among the leading options (or any option when nobody voted)

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TEAM_FILE = 'docs/kanban/team.json';
export const VOTES_DIR = 'docs/kanban/votes';
export const PROOF_DIR = 'docs/kanban/proof';
export const SETTINGS_CARD = '_settings';
export const VOTE_NAMESPACE = 'scrum-kanban-vote';
export const DEFAULT_DEADLINE_HOURS = 72;
export const KINDS = ['question', 'adr', 'design', 'tier'];
export const ABSTAIN = 'abstain';
// Options of the cards that change something: accept applies the change, reject closes the card.
export const ACCEPT_OPTIONS = [
  { id: 'accept', label: 'Accept' },
  { id: 'reject', label: 'Reject' },
];
// A question card without options takes answers in the vote comments.
export const ANSWER_OPTIONS = [{ id: 'answer', label: 'Answer (write it in the comment)' }];
const ID_RE = /^[A-Za-z0-9][\w.-]*$/;
const KEY_RE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+[A-Za-z0-9+/=]+/;

const lf = (s) => String(s ?? '').replace(/\r\n/g, '\n');
const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);

// ---------- roster ----------
export function loadTeam(root) {
  const f = path.join(root, TEAM_FILE);
  const none = { exists: false, developers: [], product_owner: null, deadline_hours: DEFAULT_DEADLINE_HOURS, signing: 'none', problem: null };
  if (!fs.existsSync(f)) return none;
  let obj;
  try {
    obj = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    return { ...none, exists: true, problem: `not valid JSON: ${e.message}` };
  }
  return { ...checkTeam(obj), exists: true };
}

export function checkTeam(obj) {
  const problems = [];
  const developers = Array.isArray(obj?.developers) ? obj.developers : [];
  if (!developers.length) problems.push('"developers" must list at least one developer');
  const ids = new Set();
  for (const d of developers) {
    if (!d || !ID_RE.test(d.id ?? '')) problems.push(`developer ${JSON.stringify(d?.id ?? d)} needs an "id" of letters, digits, ".", "-", "_"`);
    else if (ids.has(d.id)) problems.push(`developer "${d.id}" is listed twice`);
    else ids.add(d.id);
  }
  const signing = obj?.signing ?? 'ssh';
  if (!['ssh', 'none'].includes(signing)) problems.push(`"signing" is "ssh" or "none", not "${signing}"`);
  if (signing === 'ssh') for (const d of developers) if (d?.id && !KEY_RE.test(String(d.key ?? ''))) problems.push(`developer "${d.id}" has no SSH public "key" (signing is "ssh")`);
  const po = obj?.product_owner ?? (developers.length === 1 ? developers[0]?.id : null);
  if (developers.length > 1 && !ids.has(po)) problems.push(`"product_owner" must be one of the developers (${[...ids].join(', ')}); they break ties`);
  const hours = obj?.vote_deadline_hours ?? DEFAULT_DEADLINE_HOURS;
  if (!(Number(hours) > 0)) problems.push('"vote_deadline_hours" must be a positive number');
  return { developers, product_owner: po ?? null, deadline_hours: Number(hours) || DEFAULT_DEADLINE_HOURS, signing, problem: problems.join('; ') || null };
}

export const developer = (team, id) => team.developers.find((d) => d.id === id) ?? null;

// ---------- cards ----------
export const optionsOf = (card) =>
  Array.isArray(card?.options) && card.options.length ? card.options : card?.kind && card.kind !== 'question' ? ACCEPT_OPTIONS : ANSWER_OPTIONS;
export const votersOf = (card, team) => (Array.isArray(card?.voters) && card.voters.length ? card.voters : team.developers.map((d) => d.id));
export function deadlineOf(card, team) {
  if (card?.deadline) return card.deadline;
  const t = Date.parse(card?.raised_at ?? '');
  return Number.isFinite(t) ? new Date(t + team.deadline_hours * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z') : null;
}

// ---------- signatures ----------
// Signs text with the developer's SSH key (a private key file, or a public key file whose private key is in
// ssh-agent: a hardware key or an agent that asks before each use is the strong form). Returns the signature.
export function sign(text, keyFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-sign-'));
  try {
    const f = path.join(dir, 'vote.json');
    fs.writeFileSync(f, lf(text));
    const r = spawnSync('ssh-keygen', ['-q', '-Y', 'sign', '-n', VOTE_NAMESPACE, '-f', keyFile, f], { encoding: 'utf8' });
    if (r.error) throw new Error(`ssh-keygen is not available: ${r.error.message}`);
    if (r.status !== 0 || !fs.existsSync(`${f}.sig`)) throw new Error(`ssh-keygen could not sign: ${(r.stderr || r.stdout).trim()}`);
    return fs.readFileSync(`${f}.sig`, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// True when sig is the developer's SSH signature of text, by the key team.json lists for them. Results are
// kept for the life of the process (the web board re-reads the votes on every change).
const verified = new Map();
export function verify(team, voter, text, sig) {
  const d = developer(team, voter);
  if (!d?.key || !sig) return false;
  const memo = `${voter}\0${d.key}\0${lf(text)}\0${lf(sig)}`;
  if (!verified.has(memo)) verified.set(memo, verifyNow(d, voter, text, sig));
  return verified.get(memo);
}
function verifyNow(d, voter, text, sig) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-verify-'));
  try {
    const allowed = path.join(dir, 'allowed_signers');
    fs.writeFileSync(allowed, `${voter} namespaces="${VOTE_NAMESPACE}" ${String(d.key).trim().split(/\s+/).slice(0, 2).join(' ')}\n`);
    fs.writeFileSync(path.join(dir, 'vote.sig'), lf(sig));
    const r = spawnSync('ssh-keygen', ['-Y', 'verify', '-f', allowed, '-I', voter, '-n', VOTE_NAMESPACE, '-s', path.join(dir, 'vote.sig')], { input: lf(text), encoding: 'utf8' });
    return r.status === 0;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- votes ----------
export const voteDir = (root, card) => path.join(root, VOTES_DIR, card);
// Every vote file of a card: [{ voter, choice, comment, at, run, tiebreak, valid, problem, file }].
// verify: check signatures (spawns ssh-keygen per vote); off, a vote counts as written.
export function readVotes(root, card, team, { verify: check = true } = {}) {
  const dir = voteDir(root, card);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const m = f.match(/^(.+?)(\.tiebreak)?\.json$/);
    const text = readText(path.join(dir, f));
    const v = { voter: m[1], tiebreak: !!m[2], file: `${VOTES_DIR}/${card}/${f}`, valid: true, problem: null };
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      out.push({ ...v, valid: false, problem: `not valid JSON: ${e.message}` });
      continue;
    }
    Object.assign(v, { choice: data.choice ?? null, comment: data.comment ?? '', at: data.at ?? null, run: data.run ?? null, auto_approve: data.auto_approve });
    if (data.voter !== v.voter) v.problem = `names voter "${data.voter}", not "${v.voter}"`;
    else if (data.card !== card) v.problem = `is for ${data.card}, not ${card}`;
    else if (!developer(team, v.voter)) v.problem = `${v.voter} is not a developer in ${TEAM_FILE}`;
    else if (team.signing === 'ssh' && check && !verify(team, v.voter, text, readText(path.join(dir, `${f}.sig`)))) v.problem = `has no valid signature by ${v.voter}'s key (${f}.sig)`;
    v.valid = !v.problem;
    out.push(v);
  }
  return out;
}

// The vote file a dashboard writes, and its signature when the team signs.
export function writeVote(root, team, { card, voter, choice, comment = '', run = null, tiebreak = false, auto_approve, keyFile }) {
  if (!developer(team, voter)) throw new Error(`${voter} is not a developer in ${TEAM_FILE}`);
  const data = { card, voter, choice: choice ?? null, comment: String(comment ?? '').trim(), at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
  if (run) data.run = run;
  if (auto_approve !== undefined) data.auto_approve = !!auto_approve;
  const text = JSON.stringify(data, null, 2) + '\n';
  const sig = team.signing === 'ssh' ? sign(text, keyFile ?? fail('no signing key: set git config user.signingkey, or start the board server with --key <file>')) : null;
  const dir = voteDir(root, card);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${voter}${tiebreak ? '.tiebreak' : ''}.json`);
  fs.writeFileSync(f, text);
  if (sig) fs.writeFileSync(`${f}.sig`, sig);
  else fs.rmSync(`${f}.sig`, { force: true });
  return { file: f, data };
}
function fail(msg) {
  throw new Error(msg);
}

// ---------- the rule ----------
// { state: open|passed|tiebreak, choice, how: single|consensus|majority|product_owner, voters, cast, missing,
//   counts, deadline, product_owner, invalid }
export function tally(card, votes, team, now = Date.now()) {
  const options = optionsOf(card).map((o) => o.id);
  const voters = votersOf(card, team);
  const deadline = deadlineOf(card, team);
  const valid = votes.filter((v) => v.valid && !v.tiebreak && voters.includes(v.voter) && (v.choice === ABSTAIN || options.includes(v.choice)));
  const invalid = votes.filter((v) => !valid.includes(v) && !v.tiebreak).map((v) => `${v.file}: ${v.problem ?? (voters.includes(v.voter) ? `choice "${v.choice}" is not an option` : `${v.voter} is not a voter on this card`)}`);
  const cast = Object.fromEntries(valid.map((v) => [v.voter, v.choice]));
  const missing = voters.filter((x) => !(x in cast));
  const chosen = Object.values(cast).filter((c) => c !== ABSTAIN);
  const counts = Object.fromEntries(options.map((o) => [o, chosen.filter((c) => c === o).length]));
  const base = { voters, cast, missing, counts, deadline, product_owner: team.product_owner, invalid, comments: valid.filter((v) => v.comment).map((v) => ({ voter: v.voter, choice: v.choice, comment: v.comment })) };
  if (voters.length === 1) return chosen.length ? { ...base, state: 'passed', choice: chosen[0], how: 'single' } : { ...base, state: 'open' };
  if (!missing.length && chosen.length && chosen.every((c) => c === chosen[0])) return { ...base, state: 'passed', choice: chosen[0], how: 'consensus' };
  const late = deadline && now >= Date.parse(deadline);
  if (!late) return { ...base, state: 'open', split: !missing.length && chosen.length > 0 };
  const top = options.find((o) => counts[o] * 2 > chosen.length);
  if (chosen.length && top) return { ...base, state: 'passed', choice: top, how: 'majority' };
  // A tie, or no votes by the deadline: the product owner chooses among the leading options.
  const most = Math.max(0, ...Object.values(counts));
  const leading = chosen.length ? options.filter((o) => counts[o] === most) : options;
  const po = votes.find((v) => v.tiebreak && v.valid && v.voter === team.product_owner && leading.includes(v.choice));
  if (po) return { ...base, state: 'passed', choice: po.choice, how: 'product_owner', tiebreak: { by: po.voter, comment: po.comment } };
  return { ...base, state: 'tiebreak', leading };
}

export const HOW = { single: 'by the one developer', consensus: 'by consensus', majority: 'by majority vote (no consensus by the deadline)', product_owner: 'by product owner tie-break' };

// One line for the brief and the tools: "open 1/2 voted, deadline ..." or "passed: B by consensus".
export function summary(card, t) {
  const label = (id) => optionsOf(card).find((o) => o.id === id)?.label ?? id;
  if (t.state === 'passed') return `passed: ${t.choice === 'answer' ? 'answered' : `${t.choice} (${label(t.choice)})`} ${HOW[t.how]}`;
  if (t.state === 'tiebreak') return `no majority by the deadline; waits on the product owner ${t.product_owner ?? '(none set in team.json)'} to choose among ${t.leading.join(', ')}`;
  const voted = t.voters.length - t.missing.length;
  return `open, ${voted}/${t.voters.length} voted${t.missing.length ? ` (waiting on ${t.missing.join(', ')})` : ''}${t.split ? ', no consensus yet' : ''}, deadline ${t.deadline ?? 'none'}`;
}

// ---------- story proof (protocol 11.5) ----------
export const proofCard = (story) => `PROOF-${story}`;
export const proofFile = (root, story) => path.join(root, PROOF_DIR, `${story}.json`);
export function loadProof(root, story) {
  try {
    return JSON.parse(fs.readFileSync(proofFile(root, story), 'utf8'));
  } catch {
    return null;
  }
}
// Auto-approve settings by developer: { alice: true }.
export function settings(root, team, opts) {
  const out = {};
  for (const v of readVotes(root, SETTINGS_CARD, team, opts)) if (v.valid && !v.tiebreak) out[v.voter] = v.auto_approve === true;
  return out;
}

// { state: none|running|failed|waiting|approved|changes, run, approvals: {dev: approve|auto|changes}, missing, changes }
// Auto-approve applies only to a run whose every scenario passed, never to decision votes.
export function proofTally(manifest, votes, team, auto = {}) {
  if (!manifest) return { state: 'none', approvals: {}, missing: [], changes: [] };
  const run = manifest.run;
  if (['running', 'requested'].includes(manifest.status)) return { state: 'running', run, approvals: {}, missing: [], changes: [] };
  if (manifest.status !== 'passed') return { state: 'failed', run, approvals: {}, missing: [], changes: [], failed: (manifest.scenarios ?? []).filter((s) => s.status !== 'passed').map((s) => s.title) };
  const voters = team.developers.map((d) => d.id);
  const approvals = {};
  const changes = [];
  for (const v of votes) {
    if (!v.valid || v.tiebreak || v.run !== run || !voters.includes(v.voter)) continue;
    if (v.choice === 'approve') approvals[v.voter] = 'approve';
    if (v.choice === 'changes') {
      approvals[v.voter] = 'changes';
      changes.push({ voter: v.voter, comment: v.comment, at: v.at });
    }
  }
  for (const d of voters) if (!approvals[d] && auto[d]) approvals[d] = 'auto';
  const missing = voters.filter((d) => !approvals[d]);
  if (changes.length) return { state: 'changes', run, approvals, missing, changes };
  return { state: missing.length ? 'waiting' : 'approved', run, approvals, missing, changes };
}

// One line for the brief and the tools.
export function proofSummary(story, pt, manifest = null) {
  const card = proofCard(story);
  const who = (a) => Object.entries(a).filter(([, x]) => x !== 'changes').map(([d, x]) => `${d}${x === 'auto' ? ' (auto-approved)' : ''}`).join(', ');
  if (pt.state === 'none') return `${card}: no proof run yet. Once every ticket of the story is DONE: ticket.mjs proof ${story} --submit`;
  if (pt.state === 'running') return `${card} run ${pt.run} is running; the results appear on the web board.`;
  if (pt.state === 'failed') return `${card} run ${pt.run} failed${pt.failed?.length ? `: ${pt.failed.join('; ')}` : ''}. Fix it in a task under ${story}, then submit the proof again.`;
  if (pt.state === 'approved') return `${card} run ${pt.run} approved by ${who(pt.approvals)}.`;
  if (pt.state === 'waiting') return `${card} run ${pt.run} passed and waits on approval by ${pt.missing.join(', ')}${who(pt.approvals) ? ` (approved: ${who(pt.approvals)})` : ''}.`;
  const tickets = new Map((manifest?.change_tickets ?? []).map((c) => [`${c.voter}@${c.at}`, c.ticket]));
  return `${card} run ${pt.run}: changes requested by ${pt.changes.map((c) => `${c.voter}${tickets.get(`${c.voter}@${c.at}`) ? ` (${tickets.get(`${c.voter}@${c.at}`)} created)` : ''}: "${String(c.comment).split(/\r?\n/)[0].slice(0, 80)}"`).join('; ')}.`;
}
