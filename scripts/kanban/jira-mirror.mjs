#!/usr/bin/env node
// One-way mirror of the board to Jira (protocol 12.5): one issue per epic, story, task, bug, and chore, with its
// title, type, status, points, parent, who works on it, and a link to its handover note. git is the source of
// truth: Jira is read-only for this data, every issue says so, and the next run overwrites edits made there.
// Handover text and anything secret are never copied. Run it from CI on every push to the main branch and to
// the shared state branch, and on a timer; it changes only what changed since its last run.
//
//   node scripts/kanban/jira-mirror.mjs              sync
//   node scripts/kanban/jira-mirror.mjs --dry-run    print what would change, write nothing
//   node scripts/kanban/jira-mirror.mjs --only <ID>  sync one ticket (repeatable)
//
// Configuration: board.json "jira" (see docs/jira-mirror.md), and the credentials of a bot account in the
// environment, never in the repository:
//   JIRA_EMAIL + JIRA_API_TOKEN   Jira Cloud (basic auth with an API token)
//   JIRA_TOKEN                    Jira Data Center (a personal access token, bearer)
//   JIRA_SITE                     overrides "site"
// The map from ticket ID to Jira key is the label kanban-<ID> on each issue; a cache of what was sent is kept
// in jira-map.json on the shared state branch (or .kanban/jira-map.json without one).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBoard, tickets } from './board-lib.mjs';
import { openStore, sharedConfig } from './state-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const only = args.flatMap((a, i) => (a === '--only' && args[i + 1] ? [args[i + 1].toUpperCase()] : []));
const fail = (msg) => {
  console.error(`jira-mirror: ${msg}`);
  process.exit(1);
};

const DEFAULTS = {
  api: 3,
  label: 'scrum-kanban',
  issue_types: { epic: 'Epic', story: 'Story', task: 'Task', bug: 'Bug', chore: 'Task' },
  statuses: { BACKLOG: 'Backlog', TODO: 'To Do', IN_PROGRESS: 'In Progress', PAUSED: 'To Do', BLOCKED: 'In Progress', REVIEW: 'In Review', DONE: 'Done', ABANDONED: 'Done' },
  points_field: null,
  parent: true,
  link: null,
  include_archived: false,
};
const board = loadBoard(root);
if (!board.jira || typeof board.jira !== 'object') fail('board.json has no "jira" settings. See docs/jira-mirror.md in the template.');
const cfg = { ...DEFAULTS, ...board.jira, issue_types: { ...DEFAULTS.issue_types, ...board.jira.issue_types }, statuses: { ...DEFAULTS.statuses, ...board.jira.statuses } };
const site = String(process.env.JIRA_SITE ?? cfg.site ?? '').replace(/\/$/, '');
if (!/^https?:\/\//.test(site)) fail('"jira.site" (or JIRA_SITE) must be the site URL, for example https://example.atlassian.net');
if (!cfg.project) fail('"jira.project" must be the project key.');
const auth = process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN ? `Basic ${Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64')}` : process.env.JIRA_TOKEN ? `Bearer ${process.env.JIRA_TOKEN}` : null;
if (!auth && !dryRun) fail('no credentials: set JIRA_EMAIL and JIRA_API_TOKEN (Jira Cloud) or JIRA_TOKEN (Data Center), from your CI secrets.');
const api = (p) => `${site}/rest/api/${cfg.api}${p}`;

async function call(method, p, body) {
  const r = await fetch(api(p), { method, headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

// Every issue the mirror made: { "<ticket ID>": { key, status } }, found by their kanban-<ID> label.
async function existing() {
  const jql = `project = "${cfg.project}" AND labels = "${cfg.label}"`;
  const fields = ['labels', 'status'];
  const out = {};
  const take = (issues) => {
    for (const i of issues ?? []) {
      const id = (i.fields?.labels ?? []).find((l) => l.startsWith('kanban-'))?.slice(7);
      if (id) out[id] = { key: i.key, status: i.fields?.status?.name ?? null };
    }
  };
  if (Number(cfg.api) >= 3) {
    let token;
    do {
      const page = await call('POST', '/search/jql', { jql, fields, maxResults: 100, ...(token ? { nextPageToken: token } : {}) });
      take(page.issues);
      token = page.isLast === false || page.nextPageToken ? page.nextPageToken : null;
    } while (token);
  } else {
    for (let at = 0, total = 1; at < total; ) {
      const page = await call('POST', '/search', { jql, fields, startAt: at, maxResults: 100 });
      take(page.issues);
      total = page.total ?? 0;
      at += page.issues?.length || total;
    }
  }
  return out;
}

// ---------- what each ticket looks like in Jira ----------
const shared = sharedConfig(board);
const store = shared ? openStore(root, shared) : null;
if (store) store.fetch();
const snap = store ? store.snapshot() : null;
const ORDER = { epic: 0, story: 1 };
const list = tickets(board)
  .filter((t) => (cfg.include_archived || !t.archived) && (!only.length || only.includes(t.id)))
  .sort((x, y) => (ORDER[x.type] ?? 2) - (ORDER[y.type] ?? 2));
const description = (t) => {
  const claim = snap?.claims[t.id];
  const lines = [
    'Mirrored from the Scrum Kanban board in git (docs/kanban/board.json). Edit it in git, not here: the next sync overwrites changes made in Jira.',
    `${t.id} · ${t.status}${t.points != null ? ` · ${t.points} points` : ''}${t.model ? ` · tier ${t.model}` : ''}`,
    ...(claim || t.assignee || t.done_by ? [`Owner: ${claim?.owner ?? 'n/a'} · Agent: ${claim?.assignee ?? t.assignee ?? t.done_by}`] : []),
    ...(t.parent ? [`Parent: ${t.parent}`] : []),
    ...(cfg.link ? [`Handover note: ${cfg.link.replaceAll('{id}', t.id)}`] : []),
  ];
  return Number(cfg.api) >= 3 ? { type: 'doc', version: 1, content: lines.map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l }] })) } : lines.join('\n\n');
};
const fieldsOf = (t, keys) => ({
  summary: `${t.id} ${t.title ?? ''}`.trim().slice(0, 250),
  labels: [cfg.label, `kanban-${t.id}`],
  description: description(t),
  ...(cfg.points_field && t.points != null ? { [cfg.points_field]: t.points } : {}),
  ...(cfg.parent && t.parent && keys[t.parent] ? { parent: { key: keys[t.parent] } } : {}),
});
const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);

// ---------- sync ----------
const mapFile = path.join(root, '.kanban', 'jira-map.json');
const cache = snap ? { ...snap.jira } : (() => {
  try {
    return JSON.parse(fs.readFileSync(mapFile, 'utf8'));
  } catch {
    return {};
  }
})();
const found = auth ? await existing().catch((e) => fail(e.message)) : {};
const keys = Object.fromEntries(Object.entries(found).map(([id, x]) => [id, x.key]));
const done = { created: [], updated: [], moved: [], same: 0, errors: [] };
const next = { ...cache };

for (const t of list) {
  const want = cfg.statuses[t.status] ?? null;
  const fields = fieldsOf(t, keys);
  const h = hash({ fields, want });
  const have = found[t.id];
  try {
    if (!have) {
      done.created.push(t.id);
      if (dryRun) continue;
      const r = await call('POST', '/issue', { fields: { project: { key: cfg.project }, issuetype: { name: cfg.issue_types[t.type] ?? 'Task' }, ...fields } });
      keys[t.id] = r.key;
      // A new issue starts in the workflow's first status; read it, so the move below goes from there.
      const fresh = await call('GET', `/issue/${r.key}?fields=status`);
      found[t.id] = { key: r.key, status: fresh.fields?.status?.name ?? null };
    } else if (cache[t.id]?.hash === h && have.status === want) {
      done.same++;
      continue;
    } else if (cache[t.id]?.hash !== h) {
      done.updated.push(t.id);
      if (!dryRun) await call('PUT', `/issue/${have.key}`, { fields });
    }
    const key = found[t.id]?.key;
    if (want && key && found[t.id].status?.toLowerCase() !== want.toLowerCase()) {
      done.moved.push(`${t.id} -> ${want}`);
      if (!dryRun) {
        const { transitions = [] } = await call('GET', `/issue/${key}/transitions`);
        const tr = transitions.find((x) => x.to?.name?.toLowerCase() === want.toLowerCase());
        if (!tr) throw new Error(`no transition of ${key} to "${want}" (available: ${transitions.map((x) => x.to?.name).join(', ') || 'none'}); fix "jira.statuses"`);
        await call('POST', `/issue/${key}/transitions`, { transition: { id: tr.id } });
      }
    }
    if (!dryRun) next[t.id] = { key: found[t.id].key, hash: h };
  } catch (e) {
    done.errors.push(`${t.id}: ${e.message}`);
  }
}

if (!dryRun && JSON.stringify(next) !== JSON.stringify(cache)) {
  if (store) {
    try {
      store.transact((s) => ({ writes: { 'jira-map.json': { ...s.jira, ...next } } }), 'jira mirror');
    } catch (e) {
      done.errors.push(`jira-map.json on ${shared.branch}: ${e.message}`);
    }
  } else {
    fs.mkdirSync(path.dirname(mapFile), { recursive: true });
    fs.writeFileSync(mapFile, JSON.stringify(next, null, 2) + '\n');
  }
}
const few = (l) => (l.length > 8 ? `${l.slice(0, 8).join(', ')} and ${l.length - 8} more` : l.join(', '));
console.log(
  `${dryRun ? '[dry run] ' : ''}jira-mirror ${site} ${cfg.project}: ${done.created.length} created${done.created.length ? ` (${few(done.created)})` : ''}, ${done.updated.length} updated${done.updated.length ? ` (${few(done.updated)})` : ''}, ${done.moved.length} moved${done.moved.length ? ` (${few(done.moved)})` : ''}, ${done.same} unchanged.`,
);
for (const e of done.errors) console.error(`jira-mirror: ${e}`);
// exitCode, not exit(): open HTTP connections close first (an exit() with open sockets can crash Node on Windows).
process.exitCode = done.errors.length ? 1 : 0;
