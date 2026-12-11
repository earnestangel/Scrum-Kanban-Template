#!/usr/bin/env node
// git merge drivers for the board (protocol 12.1), so merging another developer's branch does not conflict on
// board files that ticket.mjs wrote on both sides. scripts/kanban/git-setup.mjs registers them; .gitattributes
// names the files:
//
//   merge=kanban-board   board.json, board-archive.json, design.json   node merge-board.mjs board %O %A %B %P
//   merge=kanban-note    handovers/*.md                                node merge-board.mjs note %O %A %B %P
//   merge=kanban-ours    BOARD.md                                      node merge-board.mjs ours %O %A %B %P
//
// board: a three-way merge of the JSON. Tickets, decision cards, design sources, and ledger rows are merged by
// their ID, field by field: a field one side changed takes that side; a field both sides changed takes the side
// whose ticket has the later updated_at, and is reported. Lists of plain values (children, handovers) are the
// union. The result is what git stores; its hash is recorded like a ticket.mjs write, so the pre-commit check
// accepts it. note: entries are append-only, so both sides' new entries are kept (the STATE block takes the newer
// side). ours: BOARD.md is generated; the post-merge hook renders it again.
// A driver exits 0 when it merged, 1 to leave a conflict for a person.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, deriveContainers, recordScriptWrites } from './board-lib.mjs';

const [mode, oPath, aPath, bPath, rel = ''] = process.argv.slice(2);
const read = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const warn = (msg) => process.stderr.write(`merge-board: ${rel}: ${msg}\n`);
const eolOf = (text) => (/\r\n/.test(text) ? '\r\n' : '\n');
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

if (!['board', 'note', 'ours'].includes(mode) || !aPath) {
  console.error('usage: merge-board.mjs board|note|ours %O %A %B %P');
  process.exit(2);
}
if (mode === 'ours') process.exit(0);

const [O, A, B] = [read(oPath), read(aPath), read(bPath)];
const record = (text) => {
  try {
    if (rel) recordScriptWrites(root, { [rel.replace(/\\/g, '/')]: text });
  } catch {}
};

// ---------- notes ----------
if (mode === 'note') {
  const lf = (s) => s.replace(/\r\n/g, '\n');
  const [o, a, b] = [lf(O), lf(A), lf(B)];
  const nl = eolOf(A || B);
  const done = (text) => {
    const out = text.replace(/\n/g, nl);
    fs.writeFileSync(aPath, out);
    record(out);
    process.exit(0);
  };
  if (a === b || b === o) done(a);
  if (a === o) done(b);
  // HANDOVERS.md is an index of lines: keep ours, add the lines theirs added, drop the lines either side removed.
  if (/(^|[\\/])HANDOVERS\.md$/.test(rel)) {
    const [lo, la, lb] = [o, a, b].map((x) => x.split('\n'));
    const removed = new Set(lo.filter((l) => l.trim() && (!la.includes(l) || !lb.includes(l))));
    done([...la, ...lb.filter((l) => !la.includes(l))].filter((l) => !removed.has(l)).join('\n').replace(/\n*$/, '\n'));
  }
  // The note's entries after the STATE block, split at the "---" separators ticket.mjs writes.
  const parts = (s) => {
    const m = s.match(/^([\s\S]*?)(?=\n---\n)/);
    const head = m ? m[1] : s;
    const rest = m ? s.slice(head.length) : '';
    return { head, entries: rest.split(/\n---\n/).map((x) => x.trim()).filter(Boolean) };
  };
  const [po, pa, pb] = [parts(o), parts(a), parts(b)];
  // Entries stay as they were, except the STATE block (rewritable) and entries ticket.mjs marked superseded or deleted.
  const appendOnly = (p) => po.entries.every((e, i) => p.entries[i] === e || /^##\s*STATE\b/.test(e) || /\((SUPERSEDED|DELETED)\)/.test(p.entries[i] ?? ''));
  if (!appendOnly(pa) || !appendOnly(pb)) {
    warn('both sides changed existing entries; left for you to merge.');
    process.exit(1);
  }
  // The head is the title and the comment under it.
  const head = pa.head === po.head ? pb.head : pa.head;
  if (po.entries.some((e, i) => /^##\s*STATE\b/.test(e) && pa.entries[i] !== e && pb.entries[i] !== e && pa.entries[i] !== pb.entries[i])) warn('both sides rewrote the STATE block; kept yours.');
  const base = pa.entries.slice(0, po.entries.length).map((e, i) => (e !== po.entries[i] ? e : pb.entries[i] ?? e));
  const added = [...pa.entries.slice(po.entries.length), ...pb.entries.slice(po.entries.length).filter((e) => !pa.entries.includes(e))];
  const stamp = (e) => e.match(/^##\s*\S+(?:\s*\([A-Z]+\))?\s*·\s*(\d{4}-\d\d-\d\dT[\d:.]+Z)/)?.[1] ?? '';
  added.sort((x, y) => stamp(x).localeCompare(stamp(y)));
  done(`${head.replace(/\s*$/, '')}\n\n---\n\n${[...base, ...added].join('\n\n---\n\n')}\n`);
}

// ---------- board files ----------
let o, a, b;
try {
  [o, a, b] = [O ? JSON.parse(O) : {}, JSON.parse(A), JSON.parse(B)];
} catch (e) {
  warn(`not JSON on one side (${e.message}); left for you to merge.`);
  process.exit(1);
}
const conflicts = [];
const KEYS = { elements: 'id', decisions_pending: 'id', decisions_closed: 'id', design_sources: 'path', ...Object.fromEntries(Object.keys(GROUPS).map((g) => [g, 'id'])) };

// One value, three ways. newerB: when both changed it, B wins.
function merge3(ov, av, bv, where, newerB) {
  if (same(av, bv)) return av;
  if (same(ov, av)) return bv;
  if (same(ov, bv)) return av;
  const plain = (x) => Array.isArray(x) && x.every((y) => y === null || typeof y !== 'object');
  if (plain(av) && plain(bv)) {
    const gone = new Set((Array.isArray(ov) ? ov : []).filter((x) => !av.includes(x) || !bv.includes(x)));
    return [...new Set([...av, ...bv])].filter((x) => !gone.has(x));
  }
  if (av && bv && typeof av === 'object' && typeof bv === 'object' && !Array.isArray(av) && !Array.isArray(bv)) {
    const out = {};
    for (const k of new Set([...Object.keys(av), ...Object.keys(bv)])) {
      const v = merge3(ov?.[k], av[k], bv[k], `${where}.${k}`, newerB);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  conflicts.push(`${where}: both sides changed it; kept ${newerB ? 'theirs' : 'yours'} (the later change)`);
  return newerB ? bv : av;
}

// A list of records with an ID, merged by ID. Order: ours, then records only theirs has.
function mergeList(ol = [], al = [], bl = [], key, where) {
  const by = (l) => new Map((Array.isArray(l) ? l : []).filter((x) => x && x[key] !== undefined).map((x) => [x[key], x]));
  const [om, am, bm] = [by(ol), by(al), by(bl)];
  const ids = [...am.keys(), ...[...bm.keys()].filter((k) => !am.has(k))];
  const out = [];
  for (const k of ids) {
    const [ov, av, bv] = [om.get(k), am.get(k), bm.get(k)];
    if (ov !== undefined && (av === undefined || bv === undefined)) {
      // Removed on one side: removed, unless the other side changed it since.
      const kept = av ?? bv;
      if (same(kept, ov)) continue;
      conflicts.push(`${where} ${k}: removed on one side and changed on the other; kept the changed record`);
      out.push(kept);
      continue;
    }
    if (av === undefined) out.push(bv);
    else if (bv === undefined) out.push(av);
    else out.push(merge3(ov, av, bv, `${where} ${k}`, String(bv.updated_at ?? bv.outcome?.closed_at ?? '') > String(av.updated_at ?? av.outcome?.closed_at ?? '')));
  }
  return out;
}

// A card applied on one side moves from decisions_pending to decisions_closed: it is closed in the result.
const merged = {};
for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
  if (KEYS[k] && (Array.isArray(a[k]) || Array.isArray(b[k]))) merged[k] = mergeList(o[k], a[k], b[k], KEYS[k], k);
  else if (k === 'decisions_seq') merged[k] = Math.max(Number(a[k] ?? 0), Number(b[k] ?? 0));
  else {
    const v = merge3(o[k], a[k], b[k], k, false);
    if (v !== undefined) merged[k] = v;
  }
}
if (Array.isArray(merged.decisions_pending) && Array.isArray(merged.decisions_closed)) {
  const closed = new Set(merged.decisions_closed.map((d) => d.id));
  merged.decisions_pending = merged.decisions_pending.filter((d) => !closed.has(d.id));
}
if (Object.keys(GROUPS).some((g) => Array.isArray(merged[g]))) deriveContainers(merged);
for (const c of conflicts) warn(c);
const out = (JSON.stringify(merged, null, 2) + '\n').replace(/\n/g, eolOf(A));
fs.writeFileSync(aPath, out);
record(out);
// Tell the user when the merge made a choice they should look at.
if (conflicts.length) warn(`${conflicts.length} field${conflicts.length === 1 ? '' : 's'} changed on both sides; check them with: node scripts/kanban/ticket.mjs show <ID>`);
process.exit(0);
