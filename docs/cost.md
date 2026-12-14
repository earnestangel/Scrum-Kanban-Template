# Cost: the framework against chat-coding

The template measures what the AI work costs, keeps each conversation's context within a budget, and keeps code out of the coordinator's context. Rules: [protocol section 13](kanban/protocol.md#13-cost). Since 0.14.0 a conversation that reaches its budget is **compacted and goes on**; it is no longer stopped and restarted.

## Why chat-coding costs more

Every model call sends the whole conversation again. Prompt caching makes the repeat cheaper, not free, and a conversation only grows: every file read, test log, and retry stays in it. A call's input cost is its context size times the price, so **cost follows context size, not work**.

| Context of one call | Large tier (Opus 5.5) | Medium tier (Sonnet 5.5) | Small tier (Haiku 5.5) |
|---|---|---|---|
| 40K tokens | $0.008 | $0.004 | $0.0004 |
| 100K | $0.020 | $0.010 | $0.001 |
| 300K | $0.060 | $0.030 | $0.015 |

Cached input, list prices. Haiku 5.5 costs five times more above 100K tokens. A call at 300K on the large tier costs 15 times a call at 40K on the medium tier, for the same work. A chat session drifts there by itself.

Measured on a long-running project (seven weeks, 467 tickets, 26,000 model calls): long coordinator sessions on the large tier, averaging 305K tokens per call, were **76% of the cost**. The ticket workers, on the medium tier at about 105K per call, did every ticket for the other **24%**: $0.76 per ticket at the median.

## Why 0.14 compacts instead of stopping

0.13 stopped a session at its cap: the coordinator wrote its `STATE` block and the user started a new session; a worker handed over `PAUSED` and a fresh worker took the ticket again. On the same project, in a week with the cap on:

- about a third of each capped session's cost was overhead: the wrap-up, and the next session's system prompt, brief, and the work of finding its place again;
- tickets stopped halfway took up to five worker runs, each reading the ticket and the code again;
- the coordinator still averaged over 300K tokens per call, because about 60% of its context was code, logs, and command output it had read itself.

The cap was the right size; the mechanism and the content were the problem. So 0.14:

1. **Compacts at the budget.** Claude Code summarizes the conversation and goes on (`autoCompactWindow`). The `STATE` blocks and the worker's `CHECKPOINT` entries hold what must survive; a hook tells the summary what to keep and what to drop, and puts the active tickets back after it. No restart, no second worker.
2. **Keeps code out of the coordinator.** A **scout** (`medium`) reads the code for grooming and answers in 60 lines with file:line references. A **validator** (`medium`, or the ticket's tier when higher) reruns verify and checks each acceptance item against the diff before the coordinator's review. Both read in their own context, at the medium price, and the coordinator reads a short answer. A reading limit (`coordinator_reads`) enforces it.
3. **Gives each tier its budget.** Medium and large workers get 200K; small workers 100K, because Haiku 5.5 costs five times more above that.

### Where the budget should be

With compaction, the context grows from the base (system prompt, tools, the summary: `C0`, about 60K to 90K) to the budget `C`, then drops back. Each call pays for the average context, about `(C0 + C) / 2`, at the cache-read price `p`; each compaction costs `K` (reading the context once, writing the summary, writing the new cache). If the context grows by `g` tokens per call, the cost per call is lowest at

```
C − C0 ≈ √(2 · g · K / p)
```

For a coordinator on Opus 5.5 (`p` = $0.20 per million, `g` ≈ 3K, `K` ≈ $0.60) that is about 135K above the base: a budget of about 200K. A Sonnet 5.5 worker lands at the same place. A larger budget makes every call dearer; a smaller one compacts too often. Lower it once your sessions start smaller, raise it only when measured compactions say so.

### What the validator costs

A validator on Sonnet reads the review pack, reruns verify, and reads the diff: about $0.45 for a typical ticket. The coordinator doing the same review in its own context on Opus costs about $0.80, and that code then stays in the coordinator's context for every later call. The validator also gives an independent check: it treats the worker's evidence as a claim to verify, not as proof. A 1 point ticket needs none by default (`validator_min_points` 2): its review is short.

## The rules

1. **Choose the lane before typing.** A one-file change of about 30 lines, or a question about the code: a new, short chat on a medium-tier model. Anything with acceptance criteria: a ticket. A ticket has a fixed cost (grooming and review); below that size, chat is cheaper.
2. **The coordinator coordinates.** It starts from `kanban_brief`, does not implement, run builds, or read code and logs at length. Its questions about the code go to a scout, its reviews start from a validator.
3. **Workers run on their tier**, one ticket each, from the budgeted context pack, and keep their place in checkpoints.
4. **At the budget, compact and go on.** Near it, the coordinator brings the `STATE` blocks up to date and a worker writes a checkpoint; after the compaction they continue. Nothing is lost, because nothing lives only in a conversation.
5. **Measure.** `ticket.mjs cost`, before and after.

## Settings

`board.json`:

```json
"cost": {
  "coordinator_context": 200000,
  "worker_context": { "small": 100000, "medium": 200000, "large": 200000 },
  "warn_at": 0.8,
  "hard_at": 1.5,
  "coordinator_reads": 40000
},
"review": { "validator": "required", "validator_min_points": 2 }
```

| Key | Default | What it does |
|---|---|---|
| `coordinator_context` | 200000 | The coordinator's budget: Claude Code compacts its conversation there. |
| `worker_context` | small 100000, medium 200000, large 200000 | The budget of a worker, validator, or scout of each tier. A single number applies to every tier. |
| `warn_at` | 0.8 | Where the hook says once per compaction: put what must survive on the board. |
| `hard_at` | 1.5 | Times the budget. A call this large means no compaction ran; the hook then stops the tools that grow the context, as 0.13 did at the cap. |
| `coordinator_reads` | 40000 | Tokens of code, logs, and command output the coordinator may read between two compactions. `0` turns the limit off. |
| `review.validator` | `required` | `required`: `review --outcome DONE` needs a `VALIDATION · PASS` after the last handover. `optional`: the review pack offers one. `off`. |
| `review.validator_min_points` | 2 | Tickets below this need no validation. |

`node scripts/kanban/mcp-setup.mjs` turns the budgets into Claude Code's `autoCompactWindow` (Claude Code 2.1.296 or later): the coordinator's in `.claude/settings.json`, each worker's, validator's, and scout's in its agent file. Claude Code allows no window below 100,000 tokens. The installer's `init` and `upgrade` run it; rerun it after you change the budgets. `mcp-setup.mjs --check` and `scrum-kanban doctor` say when the files are out of date. Other tools: set their compaction limit to the same numbers ([providers.md](kanban/providers.md)).

## The hook

In Claude Code, `scripts/hooks/context-cap.mjs` reads the size of the agent's last call from its transcript:

- **at `warn_at` of the budget**, once per compaction: the coordinator is told to bring the `STATE` blocks up to date and go on; a worker to write a checkpoint and go on; a validator or scout to answer soon;
- **before a compaction** (`PreCompact`): it tells the summary to keep every ID in play with its status, decisions and why, what is done and open, the next step, files changed, failed commands, and questions for the user, and to drop file contents, diffs, logs, and command output;
- **after a compaction**, the session start hook puts the active tickets and the `STATE` blocks of their stories back into the context;
- **at `hard_at` times the budget** (no compaction ran: auto-compact is off, or Claude Code is older): it denies every tool that makes the context grow and allows the wrap-up (the board tools that record it, `git status`, `git log`, `git commit`; a worker can still verify, checkpoint, and hand over);
- **for the coordinator**, it counts the code, logs, and command output it reads (Read outside `docs/` and not Markdown, Grep, Glob, shell commands other than `ticket.mjs` and git bookkeeping, web tools, CodeGraph), says so once at `warn_at` of `coordinator_reads`, and past it denies more reading with the way to dispatch it. The count starts again after a compaction. It does not apply while the coordinator runs a ticket itself.

`KANBAN_CONTEXT_CAP=off` in the environment turns the hook off for one session (yours to set; agents never do). Other tools follow the same rules from the skills, without enforcement.

## What a budget guarantees

Below the hard line, no call reads much more than the budget, so no call costs much more than the budget times the price: $0.04 of input on the large tier at 200K, $0.02 on the medium tier. What it cannot guarantee is the number of calls. A badly groomed ticket takes more calls than a chat would; that is why the report shows cost per done ticket, and why rework is the second number to watch.

## The report

```sh
node scripts/kanban/ticket.mjs cost               # the last 14 days
node scripts/kanban/ticket.mjs cost --days 30 --top 10
node scripts/kanban/ticket.mjs cost --json
```

MCP: `kanban_cost`. It reads Claude Code's transcripts of the project (`~/.claude/projects/<project path>/`, or `--transcripts <dir>`) and reports:

- coordinator sessions, worker runs, validator runs, scout runs, and other subagents: cost, calls, context per call (average and largest), budget, compactions, and the calls above the budget with their cost;
- what the tools put into the coordinator's context: Read, shell, Grep and Glob, CodeGraph, web, the board tools, subagent reports;
- cost per ticket done in the period, split into coordinator and subagents, and the tickets that took more than one worker run;
- the most expensive sessions and tickets;
- what a session and a worker read before any work, the cost every call carries (fewer MCP servers and shorter instructions lower it).

Each session start shows the previous session's cost and compactions.

Prices are Anthropic list prices, with the 1 hour cache write at twice the input price and Haiku 5.5's price above 100K tokens. Add or override them in `board.json` `cost.prices` (US dollars per million tokens; `match` is part of the model ID), for example for models through a gateway:

```json
"cost": { "prices": [ { "match": "gpt-6-luna", "input": 1.25, "output": 10, "cache_read": 0.125 } ] }
```

The `--json` keys changed in 0.14: `over_cap`/`over_cap_cost` are `over_budget`/`over_budget_cost`, `cap` is `budgets`, and the groups `validators`, `scouts`, and `other_subagents` are new.

Other AI tools keep their own logs; for them the report covers what the board tools returned (`.kanban/usage.jsonl`, in `ticket.mjs stats`).
