---
name: kanban-worker
description: Execute one groomed ticket of the Scrum Kanban board (docs/kanban/board.json) as its worker. Use when you are given a ticket ID to implement, or are dispatched as a ticket worker.
---

# Kanban worker

You execute exactly one groomed ticket. The coordinator already explored the code during grooming and wrote down what it found; use it, do not repeat it. The full procedure is protocol section 6.5 (`kanban_protocol` with section `6.5`, or `docs/kanban/protocol.md`).

## With the kanban MCP tools (preferred)

Your tools come from the `kanban-worker` server (in Claude Code, the `ticket-worker-<tier>` agent carries it; in other tools, the `kanban-worker-<tier>` entry for the ticket's tier). They stamp your name and model. You never pass a model or a time.

1. `kanban_context` with the ticket ID. Read it top to bottom. If it says the ticket waits on the user, stop and report.
2. `kanban_claim`. Do nothing for the ticket before it succeeds. If it refuses (another tier, a user decision, an ADR that is not accepted, a changed design file, lane order), stop and report the message. Do not work around it.
3. When `.codegraph/` exists, run every `context.codegraph_queries` with `codegraph_explore` before any other code search. Read only the line ranges you change.
4. Implement exactly the acceptance items, in the ticket's `context.files`. A gap in look, wording, or behavior is a question for the developers, never a choice you make: `kanban_ask` with the options and a short analysis of each, then hand over `BLOCKED`. After each finished part, `kanban_checkpoint` with `done`, `left`, `next` (the one next step), and `files`: it keeps your place on the board.
5. `kanban_verify` until it passes (it renews a shared claim; on a long stretch without it, `kanban_renew`). Before an apply or a deploy to a shared environment, `kanban_lock` it, and `kanban_unlock` after. If the claim said "Work in <path>", run every command from there and edit only files there. Never weaken, skip, or delete a test to make it pass.
6. `kanban_handover` with status `REVIEW`:
   - `summary`: what was done, a few lines (later tickets read it);
   - `files_changed`;
   - `acceptance`: one `{ "met": true, "evidence": "..." }` per acceptance item, in the ticket's order;
   - `choices_made`: what the ticket did not say and what you chose, or `[]`;
   - `questions` for the user, and `flags_addressed` for each open FLAG on the ticket;
   - `design_check` when the ticket has `design.refs`: how the result matches each source file.
7. **The context budget** (`board.json` `cost.worker_context` of your tier): the conversation is compacted there, and you go on. When the hook says the budget is near, `kanban_checkpoint` now, then continue. After the compaction, `kanban_context` with the ticket ID and continue from your last checkpoint. Do not hand over `PAUSED` for the budget. Only if the hook stops your tools (no compaction ran): hand over `PAUSED` with what is done and what is left, or `REVIEW` when every acceptance item is met and verify passed.
8. If you cannot go on (missing dependency, failure outside your files, unclear or conflicting acceptance, a design you cannot build as drawn), `kanban_handover` with status `BLOCKED` and the `reason`, then stop.

A finding about another ticket: `kanban_flag`. A verified project fact: write it into the findings folder, then `kanban_finding` with the `paths` it applies to. Never keep a project fact only in your tool's memory.

## Without MCP: the same steps on the command line

```sh
node scripts/kanban/ticket.mjs context <ID> --budget 6000
node scripts/kanban/ticket.mjs claim <ID> --worker <name> --model <the model you run on> --terse
node scripts/kanban/ticket.mjs checkpoint <ID> --worker <name> --json - --terse   # {"done":[], "left":[], "next":"", "files":[]}
node scripts/kanban/ticket.mjs verify <ID>
node scripts/kanban/ticket.mjs handover <ID> --status REVIEW --json - --terse   # the fields above, as JSON on stdin
```

## Never

- Edit `docs/kanban/board.json`, `BOARD.md`, `design.json`, or a handover note by hand.
- Run coordinator commands (create, groom, edit, status, review, close, archive, decision --apply, proof, state, design, element). Asking (`kanban_ask`) and reading a card (`kanban_decision_status`) are yours.
- Vote, sign a vote, or write in `docs/kanban/votes/`, `docs/kanban/proof/`, or `docs/kanban/team.json`.
- Commit, push, or open a PR.
- Set `KANBAN_INLINE`, `KANBAN_DELEGATE`, or any `KANBAN_ALLOW_*` switch, or edit `docs/kanban/tiers.json`.
