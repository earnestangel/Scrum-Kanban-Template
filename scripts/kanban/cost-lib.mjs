// What the AI work on the board costs (protocol section 13): the context size of an agent's last model call,
// for the context budget hook, and the cost of past sessions from Claude Code's transcripts, for ticket.mjs cost
// and the session start. Plain Node, no dependencies.
//
// Every model call sends the whole conversation again. Its input cost is its context size times the price,
// so cost follows context size, not work. The budget keeps each call small (the conversation is compacted
// at it); the report shows where it was not, and what filled the context.
//
// board.json "cost" (optional; the defaults are COST_DEFAULTS):
//   { "coordinator_context": 200000,                   the coordinator's budget: Claude Code compacts there
//     "worker_context": { "small": 100000, "medium": 200000, "large": 200000 },   per tier, or one number
//     "warn_at": 0.8,                                  checkpoint now: what must survive goes on the board
//     "hard_at": 1.5,                                  times the budget: compaction did not run, so stop
//     "coordinator_reads": 40000,                      code, logs and command output the coordinator may read
//                                                      between compactions before it must dispatch a scout or
//                                                      a validator (0: no limit)
//     "prices": [ { "match": "opus", "input": 4, "output": 20, "cache_read": 0.2 }, ... ] }
// Prices are US dollars per million tokens. A cache write costs 1.25 times the input price, or 2 times for the
// 1-hour cache (Claude Code's main session uses it). "match" is a case-insensitive part of the model ID; the
// first price that matches wins. "long": { "above": <tokens>, ...prices } bills a call whose prompt is larger
// at those prices (Haiku 5.5 above 100K). A model without a price costs 0 in the report and is listed as
// unpriced (add it for gateway or other-provider models).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// A fresh session already reads 60K to 90K tokens (system prompt, tool definitions, instructions) before any
// work, so a budget leaves room above that. The small tier stops at 100K: Haiku 5.5 bills a larger prompt at
// five times the price. Claude Code compacts at 100K at the least.
export const COST_DEFAULTS = {
  coordinator_context: 200000,
  worker_context: { small: 100000, medium: 200000, large: 200000 },
  warn_at: 0.8,
  hard_at: 1.5,
  coordinator_reads: 40000,
};
// The 0.13 default for worker_context; migrate.mjs replaces it with the per-tier default.
export const OLD_WORKER_CONTEXT = 200000;
export const MIN_COMPACT_WINDOW = 100000;
// Anthropic list prices, US dollars per million tokens (2026-11).
export const DEFAULT_PRICES = [
  { match: 'fable', input: 8, output: 40, cache_read: 0.2 },
  { match: 'mythos', input: 8, output: 40, cache_read: 0.2 },
  { match: 'opus', input: 4, output: 20, cache_read: 0.2 },
  { match: 'sonnet', input: 2, output: 10, cache_read: 0.1 },
  { match: 'haiku', input: 0.1, output: 0.5, cache_read: 0.01, long: { above: 100000, input: 0.5, output: 2.5, cache_read: 0.05 } },
];
export const CACHE_WRITE = 1.25;
export const CACHE_WRITE_1H = 2;

export function costConfig(board) {
  const c = board?.cost && typeof board.cost === 'object' ? board.cost : {};
  const wc = c.worker_context;
  const worker_context = wc && typeof wc === 'object' ? { ...COST_DEFAULTS.worker_context, ...wc } : wc ?? COST_DEFAULTS.worker_context;
  return { ...COST_DEFAULTS, ...c, worker_context, prices: [...(Array.isArray(c.prices) ? c.prices : []), ...DEFAULT_PRICES] };
}

// The context budget of an agent: the coordinator's, or a worker's (validator, scout) on its tier.
export function budgetOf(cfg, role, tier) {
  if (role === 'coordinator') return Number(cfg.coordinator_context) || 0;
  const wc = cfg.worker_context;
  if (typeof wc === 'number') return wc;
  return Number(wc?.[tier] ?? wc?.medium ?? COST_DEFAULTS.worker_context.medium) || 0;
}
// Claude Code's autoCompactWindow for a budget: at least 100K, the smallest window it takes.
export const compactWindow = (n) => (Number(n) > 0 ? Math.max(MIN_COMPACT_WINDOW, Math.round(Number(n))) : null);

export const priceOf = (cfg, model) => cfg.prices.find((p) => p?.match && String(model ?? '').toLowerCase().includes(String(p.match).toLowerCase())) ?? null;
// The tokens a call read: fresh input, cache writes, and cache reads. That is the context the next call starts from.
export const contextOf = (u) => (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
// Cache writes for the 1-hour cache, from usage.cache_creation when the API reports the split.
const writes1h = (u) => Math.min(u?.cache_creation_input_tokens ?? 0, u?.cache_creation?.ephemeral_1h_input_tokens ?? 0);
export function callCost(cfg, model, u) {
  const base = priceOf(cfg, model);
  if (!base) return null;
  const p = base.long && contextOf(u) > base.long.above ? { ...base, ...base.long } : base;
  const w1h = writes1h(u);
  const w5m = (u.cache_creation_input_tokens ?? 0) - w1h;
  return ((u.input_tokens ?? 0) * p.input + w5m * p.input * CACHE_WRITE + w1h * p.input * CACHE_WRITE_1H + (u.cache_read_input_tokens ?? 0) * p.cache_read + (u.output_tokens ?? 0) * p.output) / 1e6;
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

// What a tool's output adds to the context, in characters. An image counts as about 1,600 tokens, not as its
// base64 text.
export function textSize(content) {
  if (content == null) return 0;
  if (typeof content === 'string') return content.length;
  if (Array.isArray(content)) return content.reduce((n, b) => n + textSize(b), 0);
  if (typeof content === 'object') {
    if (content.type === 'image' || content.source?.type === 'base64') return 6400;
    if (typeof content.text === 'string') return content.text.length;
    if (content.content !== undefined) return textSize(content.content);
    return JSON.stringify(content).length;
  }
  return String(content).length;
}

// Groups of tools for the report: what filled the context.
export function toolBucket(name) {
  const n = String(name ?? '');
  if (/^mcp__kanban/.test(n)) return 'board tools';
  if (/^mcp__codegraph/.test(n)) return 'CodeGraph';
  if (/^(Agent|Task)$/.test(n)) return 'subagent reports';
  if (n === 'Read') return 'Read';
  if (/^(Grep|Glob)$/.test(n)) return 'Grep and Glob';
  if (/^(Bash|PowerShell)$/.test(n)) return 'shell';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n)) return 'edits';
  if (/^Web/.test(n)) return 'web';
  if (/^mcp__/.test(n)) return 'other MCP tools';
  return 'other';
}

// The kind of run a transcript is: the coordinator's session, or a subagent: a worker, a validator ("Validate
// <ID>."), a scout ("Scout <ID>: ..."), or another subagent.
export function runKind(file, prompt) {
  if (!/[\\/]subagents[\\/]/.test(file)) return 'coordinator';
  const p = String(prompt ?? '').trim();
  if (/^validate\b/i.test(p)) return 'validator';
  if (/^scout\b/i.test(p)) return 'scout';
  if (/\b[A-Z]+-\d+\b/.test(p)) return 'worker';
  return 'other';
}

// One transcript: calls, tokens, cost, context per call, the calls above the budget, compactions, and what the
// tools put into the context. Without a cap, the budget of the run's kind and main model (budgetForRun).
export async function scanTranscript(file, cfg, { cap } = {}) {
  const s = {
    file, worker: /[\\/]subagents[\\/]/.test(file), kind: null, prompt: null, start: null, calls: 0, cost: 0, input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0,
    contextSum: 0, maxContext: 0, overCap: 0, overCapCost: 0, compactions: 0, toolOut: {}, toolIn: {}, models: {}, unpriced: {}, first: null, last: null, ticket: null,
  };
  const seen = new Set();
  const toolNames = new Map();
  const perCall = [];
  let boundaries = 0;
  let summaries = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.includes('"compact_boundary"')) boundaries++;
    if (line.includes('"isCompactSummary":true')) summaries++;
    const user = line.includes('"user"');
    const toolResult = user && line.includes('"tool_result"');
    const usage = line.includes('"usage"');
    if (!(usage || toolResult || (user && s.prompt === null))) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'user') {
      const c = e.message?.content;
      if (s.prompt === null && !e.isCompactSummary) {
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
        if (text.trim()) {
          s.prompt = text.slice(0, 300);
          s.ticket = text.match(/\b[A-Z]+-\d+\b/)?.[0] ?? null;
        }
      }
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b?.type !== 'tool_result') continue;
          const k = toolBucket(toolNames.get(b.tool_use_id));
          s.toolOut[k] = (s.toolOut[k] ?? 0) + Math.round(textSize(b.content) / 4);
        }
      }
      continue;
    }
    const m = e.message;
    if (e.type !== 'assistant' || !m?.usage || m.model === '<synthetic>') continue;
    // A reply with several content blocks is written as several lines with the same message ID.
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b?.type !== 'tool_use' || toolNames.has(b.id)) continue;
      toolNames.set(b.id, b.name);
      const k = toolBucket(b.name);
      s.toolIn[k] = (s.toolIn[k] ?? 0) + Math.round(JSON.stringify(b.input ?? {}).length / 4);
    }
    const id = m.id ?? e.uuid;
    if (seen.has(id)) continue;
    seen.add(id);
    const u = m.usage;
    const ctx = contextOf(u);
    const c = callCost(cfg, m.model, u);
    s.calls++;
    s.input += u.input_tokens ?? 0;
    s.cacheWrite += u.cache_creation_input_tokens ?? 0;
    s.cacheWrite1h += writes1h(u);
    s.cacheRead += u.cache_read_input_tokens ?? 0;
    s.output += u.output_tokens ?? 0;
    s.contextSum += ctx;
    // What the session read before any work: its first call.
    s.start ??= ctx;
    s.maxContext = Math.max(s.maxContext, ctx);
    s.models[m.model] = (s.models[m.model] ?? 0) + 1;
    if (c === null) s.unpriced[m.model] = (s.unpriced[m.model] ?? 0) + 1;
    else s.cost += c;
    perCall.push([ctx, c ?? 0]);
    s.first ??= e.timestamp ?? null;
    s.last = e.timestamp ?? s.last;
  }
  s.compactions = Math.max(boundaries, summaries);
  s.kind = runKind(file, s.prompt);
  s.cap = cap ?? budgetForRun(cfg, file, Object.entries(s.models).sort((a, b) => b[1] - a[1])[0]?.[0]);
  for (const [ctx, c] of perCall) {
    if (ctx <= s.cap) continue;
    s.overCap++;
    s.overCapCost += c;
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

// The budget a transcript is measured against: the coordinator's, or the medium tier's for a subagent (the
// report cannot tell a worker's tier from its transcript; its model can, roughly).
export function budgetForRun(cfg, file, model) {
  if (!/[\\/]subagents[\\/]/.test(file)) return budgetOf(cfg, 'coordinator');
  const m = String(model ?? '').toLowerCase();
  const tier = /haiku/.test(m) ? 'small' : /opus|fable|mythos/.test(m) ? 'large' : 'medium';
  return budgetOf(cfg, 'worker', tier);
}

export async function scanAll(files, cfg) {
  const out = [];
  for (const f of files) {
    const s = await scanTranscript(f, cfg);
    if (s.calls) out.push(s);
  }
  return out;
}

export const money = (n) => (n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`);
export const kTok = (n) => `${Math.round(n / 1000)}K`;
