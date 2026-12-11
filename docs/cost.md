# Cost: the framework against chat-coding

Since 0.13.0 the template measures what the AI work costs, caps how large a session may grow, and says which work belongs in a ticket and which in a short chat. Rules: [protocol section 13](kanban/protocol.md#13-cost).

## Why chat-coding costs more

Every model call sends the whole conversation again. Prompt caching makes the repeat cheaper, not free, and a conversation only grows: every file read, test log, and retry stays in it. A call's input cost is its context size times the price, so **cost follows context size, not work**.

| Context of one call | Large tier (Opus 5.5) | Medium tier (Sonnet 5.5) | Small tier (Haiku 5.5) |
|---|---|---|---|
| 40K tokens | $0.008 | $0.004 | $0.0004 |
| 100K | $0.020 | $0.010 | $0.001 |
| 300K | $0.060 | $0.030 | $0.003 |

Cached input, list prices. A call at 300K on the large tier costs 15 times a call at 40K on the medium tier, for the same work. A chat session drifts there by itself.

Measured on a long-running project (seven weeks, 467 tickets, 26,000 model calls): long coordinator sessions on the large tier, averaging 305K tokens per call, were **76% of the cost**. The ticket workers, on the medium tier at about 105K per call, did every ticket for the other **24%**: $0.76 per ticket at the median. The same coordinator calls at a 100K average context would have cost about a third.

## The rules

1. **Choose the lane before typing.** A one-file change of about 30 lines, or a question about the code: a new, short chat on a medium-tier model. Anything with acceptance criteria: a ticket. A ticket has a fixed cost (grooming and review); below that size, chat is cheaper.
2. **Keep the coordinator session small.** Start from `kanban_brief`, one story per session, no implementation, builds, or long log and code reading. Explore once at grooming and write it into the ticket.
3. **Workers run on their tier**, one ticket each, from the budgeted context pack.
4. **Stop at the cap.** The coordinator writes what is open into the `STATE` block and the next session starts from the brief; a worker hands over `PAUSED` and a fresh one continues from its note. Nothing is lost, because nothing lives only in a conversation.
5. **Measure.** `ticket.mjs cost`, before and after.

## The context cap

`board.json`:

```json
"cost": {
  "coordinator_context": 200000,
  "worker_context": 200000,
  "warn_at": 0.8
}
```

A fresh session already reads 60K to 90K tokens before any work (system prompt, tool definitions, instructions), so the defaults leave room above that. Lower them once your sessions start smaller.

In Claude Code, `scripts/hooks/context-cap.mjs` reads the size of the agent's last call from its transcript:
- at 80% of the cap it tells the agent once to finish its step and wrap up;
- at the cap it denies every tool that makes the context grow (reading, searching, editing, shell commands, subagents, other MCP tools). The board tools that record the wrap-up, `git status`, `git log`, and `git commit` stay allowed; a worker can still verify and hand over.

`KANBAN_CONTEXT_CAP=off` in the environment turns it off for one session (yours to set; agents never do). Other tools follow the same rule from the skills, without enforcement.

## What a cap guarantees

No call reads more than the cap, so no call costs more than the cap times the price: $0.04 of input on the large tier at 200K, $0.02 on the medium tier. What it cannot guarantee is the number of calls. A badly groomed ticket takes more calls than a chat would; that is why the report shows cost per done ticket, and why rework is the second number to watch.

## The report

```sh
node scripts/kanban/ticket.mjs cost               # the last 14 days
node scripts/kanban/ticket.mjs cost --days 30 --top 10
node scripts/kanban/ticket.mjs cost --json
```

MCP: `kanban_cost`. It reads Claude Code's transcripts of the project (`~/.claude/projects/<project path>/`, or `--transcripts <dir>`) and reports:

- coordinator sessions and worker runs: cost, calls, context per call (average and largest), and the calls above the cap with their cost;
- cost per ticket done in the period, split into coordinator and workers;
- the most expensive sessions and tickets;
- what a session and a worker read before any work, the cost every call carries (fewer MCP servers and shorter instructions lower it).

Each session start shows the previous session's cost.

Prices are Anthropic list prices. Add or override them in `board.json` `cost.prices` (US dollars per million tokens; `match` is part of the model ID), for example for models through a gateway:

```json
"cost": { "prices": [ { "match": "gpt-6-luna", "input": 1.25, "output": 10, "cache_read": 0.125 } ] }
```

Other AI tools keep their own logs; for them the report covers what the board tools returned (`.kanban/usage.jsonl`, in `ticket.mjs stats`).
