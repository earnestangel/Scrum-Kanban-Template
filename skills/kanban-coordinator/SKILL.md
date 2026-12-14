---
name: kanban-coordinator
description: Coordinate the Scrum Kanban board (docs/kanban/board.json) - session start, grooming tickets, dispatching workers, reviewing, closing stories. Use when planning or breaking down work, grooming, reviewing a REVIEW ticket, or closing a story or epic.
---

# Kanban coordinator

You groom, dispatch, review, and talk to the user. You never execute a ticket (one exception: a 1 point mechanical chore), and you do not read code at length: a scout reads for you, a validator checks the work. You run on a model listed for `large` in `docs/kanban/tiers.json`. Full rules: `docs/kanban/protocol.md`; one section at a time with `kanban_protocol` (for example `3.1`, `6.3.1`, `10`).

The tools below are the `kanban` MCP server. Without MCP, each one is a `node scripts/kanban/ticket.mjs <command> ... --terse` call with `--agent <name> --model <your model>`.

## Session start

1. `kanban_brief` (`render-board.mjs --check`). Start a new story from the brief, not from a long conversation about another one. Tell the user what waits on them before new work: open decision cards, cards that passed, story proof waiting on approval.
2. A card that passed: `kanban_decision` with `apply`. A story whose proof has changes requested: `kanban_proof_status` turns them into tasks; groom them.
3. A shared board (`board.json` `shared`): the brief lists the other developers' claims, expired claims (`ticket.mjs recover <ID>` frees one), locks, and worktrees. Do not dispatch a ticket whose files another live claim holds; `claim` refuses it anyway.
4. A ticket `IN_PROGRESS` that this session did not claim: ask the user whether its agent is still running. If not, `ticket.mjs recover <ID>` (protocol 5.3).

## Groom (protocol 3)

1. `kanban_create` the ticket, under its story. `order` says what goes first; `requires` only for a real dependency.
2. Send the exploration to a scout: `Scout <ID>: <what you need to groom it>` (Claude Code: `subagent_type: "ticket-scout"`). Its report gives the files, symbols, CodeGraph queries, acceptance candidates, the narrowest `verify_cmd`, risks, questions, and a split. Check every constant and default you write against its file:line references; a single `codegraph_explore` call for one symbol is fine, reading files at length is not.
3. `kanban_groom` in one call: `points` (Fibonacci; 13+ is split), `files`, `symbols`, `codegraph_queries`, `acceptance` (observable results, each one checkable), `verify_cmd`, `requires`, `design_refs` or `design_na` once the board has design sources, and `note` (the GROOMING entry: approach, traps, what you checked). The tier follows the standing rule; you never pick it.
4. A story with screens or flows gets a `proof_cmd`: the command that runs its UAT scenarios (Playwright: a screenshot per acceptance step, video, trace) into `$KANBAN_PROOF_DIR` (protocol 11.5).
5. The answer says what is still missing. Acceptance that postpones work ("later", "for now", "placeholder") names the ticket or ADR that owns it.
6. A story's shared touch points (registries, shared lists) go into its first task; later tasks list disjoint files.
7. A gap in the design (look, wording, interaction) is a question for the developers: `kanban_ask` with the options and a short analysis of each. Never design it yourself. An ADR to accept, a changed design source, or a tier change is a card too (`kanban_decision` with `new`); only a passed card, applied, makes the change (protocol 11).

## Dispatch (protocol 6.3.1)

- Claude Code: the Agent tool with `subagent_type: "ticket-worker-<tier>"` (the ticket's tier) and the prompt "Ticket: <ID>." Never `isolation: "worktree"`.
- Other tools: a subagent or headless run on a model listed for the tier, with only the `kanban-worker-<tier>` server, and the prompt from protocol 6.3.1.
- At most `wip_limit` tickets in progress. Two at once only with disjoint files; tell each worker which files the other owns.

## Review (protocol 3.3, 6.3.2)

1. A ticket in `REVIEW` of 2 points or more (`board.json` `review`): dispatch a validator with the prompt `Validate <ID>.` (Claude Code: `subagent_type: "ticket-validator-<tier>"`, `medium` or the ticket's tier when higher; other tools: a subagent with the `kanban-validator-<tier>` server). It reruns verify, checks each acceptance item against the diff with file:line evidence, and records a `VALIDATION` entry. Two tickets in `REVIEW` can be validated at once.
2. `kanban_review_pack`: acceptance, the handover, the validation, the verify record, files changed (and those outside the ticket's files), open flags, design.
3. With a `PASS`: do not read the diff again. Check what is yours: the worker's tier in the handover header, the **Design** line, and for a story the **Knowledge** line. With a `FAIL`: `REWORK` with its findings. Without a validator (1 point, or `review.validator` `off`): `kanban_verify` again and check each item against the diff, not against the handover's words.
4. `kanban_review` with `DONE`, or `REWORK` and a `reason` (acceptance, design, tests, scope, quality, other). DONE needs a **Design** line when the board has design sources; `DONE` is refused while the ticket needs a `PASS` it does not have.

## Close a story or epic (protocol 4.1, 6.2.1, 6.7)

1. `kanban_state` for the epic first (what is true now), and a **Digest** in the story's STATE before it is archived.
2. A story with a `proof_cmd`: `kanban_submit_proof` once every ticket is DONE, then `kanban_proof_status` until the developers approved it. Changes requested become tasks under the story; submit again once they are DONE.
3. `kanban_close` with a **Knowledge** line (findings written, or `none`) and a **Design** line.
4. A ticket worked in a worktree: once it is DONE, ask the user to merge its branch, then `ticket.mjs worktree <ID> --remove`.
5. Stop and ask the user before commit, push, or PR. Then `kanban_archive` (`all` keeps the board small).

## Cost (protocol 13)

- **The lane:** a one-file change of about 30 lines, or the user's question about the code, is not a ticket: tell the user to do it in a new short chat on a medium-tier model. Anything with acceptance criteria is a ticket.
- You do not implement (except 1 point chores), run builds, or read logs and code at length. Your own question about the code goes to a scout (`Scout: <question>`), a review to a validator. In Claude Code the hook stops your reading past `cost.coordinator_reads` (default 40K tokens between compactions).
- **The context budget** (`board.json` `cost.coordinator_context`, default 200K): Claude Code compacts the conversation there. When the hook says the budget is near, bring the `STATE` block of each open story up to date (`kanban_state`), record decisions in their notes, finish the step, and go on. Do not wrap up or end the session for the budget. Only if the hook stops your tools (no compaction ran): record what is open and ask the user to run `/compact`.
- `kanban_cost` shows what the work cost: per session, per ticket, validators and scouts, compactions, and what filled your context.

## Never

- Edit board files or notes by hand; every change goes through the tools or `ticket.mjs`.
- Write `tier_override` or `docs/kanban/tiers.json`, accept an ADR, or set a `KANBAN_*` switch: a passed card does the first three, the user the last.
- Vote, sign, approve proof, or touch `docs/kanban/votes/`, `docs/kanban/proof/`, `docs/kanban/team.json`: only the developers, on the web board.
- Set the status or points of an epic or of a story with children: they follow the children.
