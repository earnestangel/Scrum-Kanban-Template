// What the AI work on the board costs (protocol section 13): the context size of an agent's last model call,
// for the context cap hook, and the cost of past sessions from Claude Code's transcripts, for ticket.mjs cost
// and the session start. Plain Node, no dependencies.
//
// Every model call sends the whole conversation again. Its input cost is its context size times the price,
// so cost follows context size, not work. The cap keeps each call small; the report shows where it was not.
//
// board.json "cost" (optional):
//   { "coordinator_context": 200000, "worker_context": 200000, "warn_at": 0.8,
//     "prices": [ { "match": "opus", "input": 4, "output": 20, "cache_read": 0.2 }, ... ] }
// Prices are US dollars per million tokens; a cache write costs 1.25 times the input price. "match" is a
// case-insensitive part of the model ID; the first price that matches wins. A model without a price costs 0
// in the report and is listed as unpriced (add it for gateway or other-provider models).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// A fresh session already reads 60K to 90K tokens (system prompt, tool definitions, instructions) before any
// work, so a cap leaves room above that.
export const COST_DEFAULTS = { coordinator_context: 200000, worker_context: 200000, warn_at: 0.8 };
// Anthropic list prices, US dollars per million tokens (2026-11).
export const DEFAULT_PRICES = [
  { match: 'fable', input: 8, output: 40, cache_read: 0.2 },
  { match: 'mythos', input: 8, output: 40, cache_read: 0.2 },
  { match: 'opus', input: 4, output: 20, cache_read: 0.2 },
  { match: 'sonnet', input: 2, output: 10, cache_read: 0.1 },
  { match: 'haiku', input: 0.1, output: 0.5, cache_read: 0.01 },
];
export const CACHE_WRITE = 1.25;

export function costConfig(board) {
  const c = board?.cost && typeof board.cost === 'object' ? board.cost : {};
  return { ...COST_DEFAULTS, ...c, prices: [...(Array.isArray(c.prices) ? c.prices : []), ...DEFAULT_PRICES] };
}
export const priceOf = (cfg, model) => cfg.prices.find((p) => p?.match && String(model ?? '').toLowerCase().includes(String(p.match).toLowerCase())) ?? null;
// The tokens a call read: fresh input, cache writes, and cache reads. That is the context the next call starts from.
export const contextOf = (u) => (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
export function callCost(cfg, model, u) {
  const p = priceOf(cfg, model);
  if (!p) return null;
  return ((u.input_tokens ?? 0) * p.input + (u.cache_creation_input_tokens ?? 0) * p.input * CACHE_WRITE + (u.cache_read_input_tokens ?? 0) * p.cache_read + (u.output_tokens ?? 0) * p.output) / 1e6;
}

// The usage of the latest model call in a transcript, from its last 1 MB: { context, model, at }, or null.
// A main-session transcript skips sidechain lines; a sub-agent transcript has only those.
export function lastUsage(transcript, { sidechain = false } = {}) {
  try {
    const fd = fs.openSync(transcript, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    for (const line of buf.toString('utf8').split('\n').reverse()) {
      if (!line.includes('"usage"')) continue;
      try {
        const e = JSON.parse(line);
        if (e.type !== 'assistant' || !!e.isSidechain !== sidechain || !e.message?.usage || e.message.model === '<synthetic>') continue;
        return { context: contextOf(e.message.usage), model: e.message.model ?? null, at: e.timestamp ?? null };
      } catch {}
    }
  } catch {}
  return null;
}

// Where Claude Code keeps this project's transcripts: <config>/projects/<the project path, every character
// that is not a letter or a digit replaced by "-">.
export function transcriptsDir(root) {
  const base = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  return path.join(base, 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
}

// One transcript: calls, tokens, cost, context per call, and the calls above the cap.
export async function scanTranscript(file, cfg, { cap }) {
  const s = { file, worker: /[\\/]subagents[\\/]/.test(file), start: null, calls: 0, cost: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, contextSum: 0, maxContext: 0, overCap: 0, overCapCost: 0, models: {}, unpriced: {}, first: null, last: null, ticket: null };
  const seen = new Set();
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!s.ticket && line.includes('"user"')) {
      try {
        const e = JSON.parse(line);
        if (e.type === 'user') {
          const c = e.message?.content;
          s.ticket = (typeof c === 'string' ? c : JSON.stringify(c ?? '')).match(/\b[A-Z]+-\d+\b/)?.[0] ?? null;
        }
      } catch {}
    }
    if (!line.includes('"usage"')) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const m = e.message;
    if (e.type !== 'assistant' || !m?.usage || m.model === '<synthetic>') continue;
    const id = m.id ?? e.uuid;
    if (seen.has(id)) continue;
    seen.add(id);
    const u = m.usage;
    const ctx = contextOf(u);
    const c = callCost(cfg, m.model, u);
    s.calls++;
    s.input += u.input_tokens ?? 0;
    s.cacheWrite += u.cache_creation_input_tokens ?? 0;
    s.cacheRead += u.cache_read_input_tokens ?? 0;
    s.output += u.output_tokens ?? 0;
    s.contextSum += ctx;
    // What the session read before any work: its first call.
    s.start ??= ctx;
    s.maxContext = Math.max(s.maxContext, ctx);
    s.models[m.model] = (s.models[m.model] ?? 0) + 1;
    if (c === null) s.unpriced[m.model] = (s.unpriced[m.model] ?? 0) + 1;
    else s.cost += c;
    if (ctx > cap) {
      s.overCap++;
      s.overCapCost += c ?? 0;
    }
    s.first ??= e.timestamp ?? null;
    s.last = e.timestamp ?? s.last;
  }
  return s;
}

// Every transcript changed in the last `days` days (main sessions and their workers), newest first.
export function recentTranscripts(dir, days) {
  if (!fs.existsSync(dir)) return [];
  const since = Date.now() - days * 86400e3;
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (f.endsWith('.jsonl') && fs.statSync(f).mtimeMs >= since) out.push(f);
    }
  };
  walk(dir);
  return out.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

export async function scanAll(files, cfg) {
  const out = [];
  for (const f of files) {
    const worker = /[\\/]subagents[\\/]/.test(f);
    const s = await scanTranscript(f, cfg, { cap: worker ? cfg.worker_context : cfg.coordinator_context });
    if (s.calls) out.push(s);
  }
  return out;
}

export const money = (n) => (n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`);
export const kTok = (n) => `${Math.round(n / 1000)}K`;
