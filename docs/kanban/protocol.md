# Scrum Kanban & Sub-Agent Knowledge Transfer Protocol

## 1. System Overview & Standing Rules
This document defines the **Scrum Kanban Governance & Handover Protocol** for this project.
These rules are standing operating procedures for all engineering sessions, the coordinator agent, and all sub-agents.

The protocol is **provider-agnostic**. Claude Code, Gemini CLI, Codex, opencode, and any other agent that reads `AGENTS.md` follow the same steps. Nothing in the core flow needs worktrees or a specific model family. Each provider runs the worker on the ticket's tier with the mechanism it has (section 6.3.1). Provider-specific extras, such as Claude Code hooks, enforce the rules where the provider allows it.

### 1.1. Roles
| Role | Tier | Job |
|---|---|---|
| **Coordinator** | `large` (main session) | Grooms tickets, writes grooming handovers, dispatches the worker, reviews results, talks to the user. Never executes a ticket itself (section 6.3.1). |
| **Worker** | `ticket.model` | Executes one groomed ticket with the Worker Procedure (section 6.5). Does not groom, re-scope, or start other tickets. |
| **Validator** | `medium`, or the ticket's tier when higher | Checks one `REVIEW` ticket before the coordinator's review: reruns `verify_cmd`, reads the diff against each acceptance item, the design, the scope, and the flags, and records a `VALIDATION` entry, `PASS` or `FAIL` (section 6.3.2). Changes no file. |
| **Scout** | `medium` | Answers one question about the code for the coordinator, for grooming or a decision, with file:line references in 60 lines or fewer (section 13.1). Changes no file and no ticket. |

The saving comes from doing the expensive exploration **once**, during grooming, and handing the result to the worker. The worker can run on a cheaper tier. A worker that has to rediscover the code wastes that saving. Sections 3 and 6 exist to prevent this.

The validator and the scout keep code out of the coordinator's context. Everything the coordinator reads stays in its conversation and is paid again, at the `large` price, on every later call. A validator or a scout reads the code in its own context, on the `medium` tier, and the coordinator reads only its short answer (section 13).

### 1.2. Model Tiers
Tickets name a tier, not a model. Model names change often, so the tier is the contract. The model columns below are a guide. **`docs/kanban/tiers.json`** is the project's binding map: it lists the model IDs that count as each tier (patterns, for example `"medium": ["*sonnet*", "*gpt-6-luna*"]`). Without the file, Claude models only: `*opus*`, `*sonnet*`, `*haiku*`. **Only the user** edits `tiers.json`. Setup per tool and gateway (LiteLLM, Bedrock, Codex, Gemini, opencode, others): [providers.md](providers.md).

**Standing tier rule.** The tier follows from the ticket. Grooming does not choose it, and no agent may negotiate it, for any provider:

| Tier | Ticket | Claude | Gemini | OpenAI / Codex |
|---|---|---|---|---|
| `large` | Every Story and Epic (grooming them, and executing a Story that has no Tasks). Also the coordinator. | Opus | Pro | top reasoning models |
| `medium` | Every Task, Bug, and Chore of 2 or more points | Sonnet | Pro or Flash | standard models |
| `small` | Every Task, Bug, and Chore of 1 point | Haiku | Flash / Flash-Lite | mini models |

Design risk, security impact, or difficulty never raise a ticket's tier. If a Task feels too hard for its tier, split it or groom it with more context. **Only the user** may set another tier, for one ticket, by adding `"tier_override": { "tier": "<tier>", "reason": "<the user's words>" }` to its record. An agent may propose an override in chat, but never writes one. `scripts/kanban/tier-policy.mjs` holds the rule; `render-board.mjs` rejects a ticket whose `model` breaks it.

The worker runs on the ticket's tier, not on the coordinator's model. A `large` coordinator that executes a `small` ticket spends the most expensive tokens on the cheapest work, and fills its own context with code it does not need for review. Section 6.3.1 lists how each provider runs a worker on the right tier.

### 1.3. Agent Invariants
These are hard lines. `AGENTS.md` repeats them, so every provider loads them.

**Every agent MUST NOT:**
- Start a ticket that is not a groomed `TODO` (section 3.1) with every `requires` ticket `DONE`, or one that `ticket.mjs claim` refuses (an ADR that is not accepted, an open user decision, a changed design file, a missing `STATE` block, a lower `order` that can start).
- Let more than `wip_limit` tickets be `IN_PROGRESS` (section 5.1).
- Read code, edit files, or run commands for a ticket before claiming it on the board (section 6.1).
- Delete handover entries (section 6.2).
- Weaken, skip, or delete tests to make `verify_cmd` pass.
- Search code before running the ticket's `context.codegraph_queries`, when `.codegraph/` exists (section 7).
- Commit, push, or open PRs without the user's confirmation. Workers never do.
- Execute a ticket on a model tier other than the ticket's `model`, unless the user approved it for that ticket (section 6.3.1).
- Set a ticket's `model` to a tier other than the standing tier rule requires, write a `tier_override`, or edit `docs/kanban/tiers.json` (section 1.2). A tier changes only by a tier card the developers passed (section 11.2), or by the user on a board without `team.json`.
- Pass a `--model` to `ticket.mjs` other than the model it really runs on, or set the user switches `KANBAN_INLINE`, `KANBAN_ALLOW_TIER_EDIT`, `KANBAN_ALLOW_MANUAL_EDIT`, `KANBAN_DELEGATE`, or `KANBAN_CONTEXT_CAP` ([providers.md section 11](providers.md#11-user-switches)).
- Edit `board.json`, `board-archive.json`, `design.json`, `BOARD.md`, or a handover note by hand, with any tool or shell command. Every board change goes through `scripts/kanban/ticket.mjs`, which stamps it with the time, agent, role, model, and tier (section 6.1).
- Write a time into the board or a note. All times come from `ticket.mjs`, which reads the machine clock (section 6.1).
- Groom, review, or update the board as coordinator on a model not listed for `large` in `tiers.json` (section 1.1).
- Set the status or the points of an epic, or of a story that has children. They are derived (section 4.1).
- Build something other than the design, or leave part of it out, without an accepted ADR (section 10.4). Set an ADR to accepted, or set `KANBAN_ALLOW_ADR_ACCEPT`. An ADR is accepted by the developers' vote (section 11), or by the user on a board without `team.json`.
- Vote, sign a vote, or write in `docs/kanban/votes/`, `docs/kanban/proof/`, or `docs/kanban/team.json`. Only the developers vote, on the web board (section 11.4). A gap in a ticket or the design is a question for them (`kanban_ask`), never a choice.
- Keep a project fact only in a provider's private memory. Project facts go into the findings folder and `KNOWLEDGE.md` (section 6.7). Provider memory holds the user's preferences only.
- Keep working past its context budget when the conversation was not compacted (section 13.2). Below the budget, put what must survive on the board (the coordinator: the `STATE` block; a worker: a `CHECKPOINT` entry) and go on; a compaction is not a reason to wrap up or to hand over `PAUSED`.
- Write a `VALIDATION` entry unless it is the validator of that ticket, or change a file as a validator or a scout (section 6.3.2).

**The coordinator MUST NOT:**
- Execute a ticket itself. It dispatches a worker on the ticket's tier (section 6.3.1). The one exception is a 1 point mechanical chore (section 6.3.1).
- Edit files outside `docs/kanban/` and `coordinator_paths` (section 6.1) while a ticket is `IN_PROGRESS`. That ticket's worker owns the checkout.
- Read code, logs, or command output at length. A question about the code goes to a scout, a review to a validator (section 13.1); past `cost.coordinator_reads` the Claude Code hook stops the reading.

**The coordinator MUST:**
- Keep `board.json` authoritative and `BOARD.md` rendered.
- Groom a ticket before it enters `TODO`.
- Reconcile orphaned claims at session start (section 5.3).
- Resolve or escalate every `BLOCKED` ticket.
- Check the Definition of Done (section 3.3) before it sets `DONE`, after a validator's `PASS` when `board.json` `review` requires one (section 6.3.2).
- Keep the `STATE` block of every open epic and story true (section 6.2.1), and refresh the epic's `STATE` before each story under it closes.
- Record everything that waits on the user with `ticket.mjs decision` (section 5.4), not in a note.
- Check every ticket against the design sources when it grooms and when it reviews (section 10), once the project has declared them.
- Stop and ask the user when an Epic or Story completes (section 8.2).

---

## 2. Ticket Hierarchy & Taxonomy

Every unit of work is classified into one of five ticket types:

```text
Epic (EPIC-XXX)
  └── Story (STORY-XXX)
        └── Task (TASK-XXX)

Chore (CHORE-XXX)
Bug (BUG-XXX)
```

1. **Epic (`EPIC-XXX`)**: Major architectural milestone or subsystem.
2. **Story (`STORY-XXX`)**: Deliverable feature or vertical capability under an Epic.
3. **Task (`TASK-XXX`)**: Concrete technical step required to complete a Story.
4. **Chore (`CHORE-XXX`)**: Tooling, maintenance, dependency management, or refactoring without behavior changes.
5. **Bug (`BUG-XXX`)**: Defects, broken invariants, test failures, or regressions.

---

## 3. Estimation & Grooming Rules

1. **Fibonacci Sequence**: Estimate every ticket a worker executes (Task, Chore, Bug, and a Story without children) in story points: **1, 2, 3, 5, 8, 13, 21**. An Epic, and a Story that has children, is not estimated: its points are the sum of its children (section 4.1).
   - **1–2 pts**: Configuration tweak, small documentation update, single isolated test.
   - **3–5 pts**: One service method or endpoint, a schema migration with its repository functions.
   - **8 pts**: Cross-cutting component that touches several modules.
   - **13+ pts**: Too large for one unit of work. Split it before `TODO`. The limit applies to each Task, Chore, Bug, and to a Story that has no Tasks. A Story split into Tasks is their sum, whatever that number is.
2. **Pre-Start Estimation Invariant**: No ticket leaves `BACKLOG` without an approved Fibonacci estimate.
3. **Grooming in Batches**: Groom tickets in clusters by parent Epic or Story.
4. **Check every constant against the code.** Every constant, default, limit, path, or name that a grooming entry or an `acceptance` item states is checked against the code before the ticket enters `TODO`, with the file and line it came from. A worker that finds a stated value wrong stops and sets `BLOCKED`; it does not guess.
5. **Shared touch points go in the first task.** When the Tasks of a Story touch the same shared file (a registry, an index, a list in a test, a config map), the first Task makes that change for all of them. Later Tasks list disjoint `context.files`, so a rework of one Task never collides with another.

The coordinator creates and grooms tickets with `ticket.mjs` (section 6.1): `create` adds a `BACKLOG` ticket with the next free ID, and `groom` sets the fields below and the tier the rule requires, writes the `GROOMING` entry, and moves the ticket to `TODO` once the Definition of Groomed passes. Until then it stays in `BACKLOG` and the command lists what is missing.

### 3.1. Definition of Groomed
A ticket may enter `TODO` only when its `board.json` record has all of these fields and its own note has a dated `## GROOMING ·` entry. `scripts/kanban/render-board.mjs` rejects the board otherwise.

| Field | Content |
|---|---|
| `points` | Fibonacci estimate. |
| `model` | Worker tier from the standing tier rule (section 1.2): `large` for a Story, `small` for 1 pt, `medium` otherwise. Only a user-written `tier_override` changes it. |
| `context.files` | Files the worker will read or change. |
| `context.symbols` | Functions, classes, or methods involved. (`files` or `symbols` required.) |
| `context.entry_points` | Where the flow starts (route, command, handler). Optional. |
| `context.codegraph_queries` | Ready-made `codegraph_explore` queries that return the relevant source. Required when the repository has a CodeGraph index. |
| `acceptance` | Observable results that prove the ticket is done. |
| `verify_cmd` | Command the worker runs to self-check (tests, typecheck, lint). |
| `handovers` | Handover note IDs the worker must read (see section 6). Must include the ticket's own ID. |
| `design` | `{ "refs": ["D-001"] }`: the design ledger elements the ticket implements, or `{ "na": "<reason>" }` when it implements none. Required once the board declares design sources (section 10.3). A Story with children needs it too. |
| `adrs` | ADR IDs the ticket depends on. Optional. The ticket cannot be claimed until the user accepted each one (section 10.4). |
| `order` | Position in the lane, a number. Optional. The lowest `order` that can start goes first (section 4.2). |

The coordinator gets `context` from the CodeGraph calls it makes during grooming. It records the queries that worked so the worker can repeat them instead of searching again.

### 3.2. Ready for Review
The worker sets `REVIEW` only when all of these are true:
- `verify_cmd` passes, run with `ticket.mjs verify <ID>` (MCP: `kanban_verify`) after the claim. It keeps the full log in `.kanban/logs/` and records the result; the `PROGRESS` entry gives the result.
- Every `acceptance` item is met. The `PROGRESS` entry says how, with evidence.
- The `PROGRESS` entry lists the **Choices I made**: what the ticket did not say and what the worker chose, or none. A gap in look, wording, or behavior is a question for the user, not a choice.
- Changes stay inside `context.files`, or each extra file is added to `context.files` and explained.
- Every `FLAG` entry that targets **this** ticket is addressed in the `PROGRESS` entry.
- When the board declares design sources: the `PROGRESS` entry has a **Design check** section (section 10.6). `ticket.mjs handover --status REVIEW` refuses a body without it.
- A `## PROGRESS · <date> · <worker> · REVIEW` entry is written and `BOARD.md` is rendered.

A structured handover (`ticket.mjs handover --json`, MCP: `kanban_handover`) checks these: it refuses `REVIEW` without one met item with evidence per acceptance item, a verify PASS recorded since the claim, the choices made, and the design check when the board declares design sources. If any item cannot be met, the ticket is `BLOCKED` (section 5), not `REVIEW`. `render-board.mjs` rejects a `REVIEW` ticket without the `PROGRESS · … · REVIEW` entry.

### 3.3. Definition of Done
The coordinator sets `DONE` only when all of these are true:
- `verify_cmd` passes, rerun after the worker's handover: by the validator (its `VALIDATION` entry cannot be written without that run), or by the coordinator itself on a ticket without a validation.
- Each `acceptance` item was checked against the diff: by the validator, whose `VALIDATION · … · PASS` entry gives the evidence per item, or by the coordinator.
- When `board.json` `review.validator` is `required` (the default) and the ticket has `review.validator_min_points` points or more (default 2): the last `VALIDATION` entry after the last handover is `PASS` (section 6.3.2). `ticket.mjs review --outcome DONE` refuses it before.
- When the board declares design sources: it compared the result with the design sources of the ticket's `design.refs`, and its `REVIEW` entry has a **Design** line that says what it compared and the result (section 10.6). `ticket.mjs review` refuses a `DONE` body without it.
- For a Story, and when it closes a Story or an Epic with `ticket.mjs close`: the entry has a **Knowledge** line that names the findings written for it, or says `none` (section 6.7), and the epic's `STATE` block was refreshed since the last Story under it closed (section 6.2.1).
- For a Story with a `proof_cmd` (every Story when `proof.required` is on): the developers approved its latest proof run (section 11.5). `ticket.mjs close` refuses it before.
- It appended a `## REVIEW · <date> · <coordinator> · DONE` entry (section 6.2).
- It removed this ticket's rows from `HANDOVERS.md`.
- `BOARD.md` is rendered.

If review fails, the coordinator appends a `REVIEW · … · REWORK` entry that lists the issues, with a reason (`review --outcome REWORK --reason acceptance|design|tests|scope|quality|other`), and sets the ticket back to `TODO`. `ticket.mjs stats` counts the reasons, so grooming can fix the most common cause. `render-board.mjs` warns about a `DONE` ticket without a `REVIEW · … · DONE` entry, and about `HANDOVERS.md` rows that target closed tickets. `review` stamps `done_at`; a `REWORK` adds 1 to `rework_count` (section 6.1).

---

## 4. Ticket Relationships & Dependencies

Every ticket defines its relational graph:
- **`parent`**: The parent Story or Epic ID. Tasks use `parent`, not `story`.
- **`children`**: Sub-tickets belonging to this ticket.
- **`requires`**: Prerequisites that **must be `DONE`** before this ticket enters `IN_PROGRESS`.
- **`blocks`**: Dependent tickets that cannot start until this ticket is `DONE`.

### 4.1. Containers: derived status and points
An Epic that has children, and a Story that has children, is a **container**. Nobody sets its status or its points. `ticket.mjs` derives both from the children on every write, and `render-board.mjs` rejects a board where they differ.

| Field | Rule |
|---|---|
| `points` | The sum of the points of its children that are not `ABANDONED`. It is a sum, so it need not be a Fibonacci number. |
| `status` | `BACKLOG` while no child is groomed. `TODO` when a child is `TODO` and none has started. `IN_PROGRESS` once any child has started (`IN_PROGRESS`, `PAUSED`, `BLOCKED`, `REVIEW`, or `DONE`). `REVIEW` when every child is `DONE` or `ABANDONED`: it is ready to close. |
| `DONE` | Only the coordinator sets it, with `ticket.mjs close <ID>`, when the status is `REVIEW` (section 8.2). A new open child reopens the container. |
| `ABANDONED` | `ticket.mjs status <ID> --to ABANDONED --reason`, when every child is closed. |

- A container is never claimed and never holds the WIP slot. Its Tasks are claimed.
- A container needs no `context`, `acceptance`, or `verify_cmd`: its children carry them. Its note starts with a `STATE` block (section 6.2.1).
- A Story without children is a normal ticket: it has a Fibonacci estimate, a worker executes it, and `review` closes it.
- `estimate` is an optional number on a container: the estimate it had before it was split. It is information only.

### 4.2. Order
`order` is a number on a ticket. It says where the ticket stands in the lane. Use it to say "do these later". Do not add a `requires` link for that: `requires` is for a real dependency.

- Among the tickets that can start (`TODO` or `PAUSED`, every `requires` ticket `DONE`), the one with the lowest `order` goes first. Tickets without an `order` come after every ticket that has one.
- `ticket.mjs claim` refuses a ticket when another one with a lower `order` can start. The user may approve an exception: `claim --out-of-order "<the user's reason>"` records the reason in the claim.
- The coordinator sets it with `groom <ID> --order <n>` (`--order none` clears it). `BOARD.md` lists To Do in this order.

---

## 5. Board Statuses & WIP Limits

The board has 8 lifecycle states:
1. `BACKLOG`: Not yet groomed.
2. `TODO`: Groomed (section 3.1), estimated, ready to pick up once `requires` are `DONE`.
3. `IN_PROGRESS`: A worker is executing it. `assignee` and `claimed_at` are set. (A container is `IN_PROGRESS` while its children are worked; it has no assignee. See section 4.1.)
4. `PAUSED`: On hold by choice (section 5.2) or recovered from an orphaned claim (section 5.3). It can resume at any time. The handover note explains the current state.
5. `BLOCKED`: The worker cannot go on until something outside the ticket changes (see below).
6. `REVIEW`: Ready for Review (section 3.2). The coordinator reviews it. (A container is `REVIEW` when every child is closed: the coordinator asks the user, then closes it.)
7. `DONE`: Definition of Done met (section 3.3).
8. `ABANDONED`: Permanently closed. Effort spent and the reason are recorded.

**When a ticket is `BLOCKED`.** A worker sets `BLOCKED` instead of guessing or pushing on when:
- a dependency (service, library, credential, another ticket's output) is missing or broken;
- `verify_cmd` fails for a reason outside `context.files`;
- the acceptance criteria are unclear or conflict with each other or with the code;
- the ticket is wrong or too large (for example, 13+ points of work) and needs regrooming.

The worker appends a `PROGRESS · … · BLOCKED` entry with the unblock condition, sets `status: BLOCKED` and a one-line `blocked_reason`, clears `assignee` and `claimed_at`, renders the board, and stops. A `BLOCKED` ticket no longer counts against the WIP limit, so the board keeps moving.

The coordinator owns every `BLOCKED` ticket. It resolves the cause or asks the user. Then it moves the ticket with `ticket.mjs status <ID> --to TODO` (regroomed with `groom` if needed) or `--to ABANDONED --reason "<why>"`. Both clear `blocked_reason` and append an `AMEND` entry.

### 5.1. WIP Invariant
- **At most `wip_limit` tickets are `IN_PROGRESS` on the whole board** (default 1; only the user changes it), whichever agents hold them. Containers do not count (section 4.1). `assignee` names the agent (for example `claude`, `gemini`, `codex`).
- All work happens in the main checkout, unless the shared state makes a worktree per claim (section 12.4). With `wip_limit` above 1, tickets in progress at the same time must be independent: every `requires` ticket `DONE` and no file in common. The coordinator tells each worker which files the other owns; a worker that needs one of them hands over `BLOCKED`.
- WIP 1 is the default because serial work in one checkout is the one model that every AI provider supports: no subagents, no worktree isolation, and no file-locking between agents. It also lets different providers take turns on the same board.
- `render-board.mjs` enforces the limit and requires `assignee` and `claimed_at` on the active ticket.

### 5.2. Interruption & Task-Switching Protocol
If a worker, the coordinator, or the user wants to start a new ticket while another ticket is `IN_PROGRESS`:
1. **Stop.** Do not start the new ticket.
2. **Ask the user** what happens to the active ticket:
   - **`PAUSED`**: Put on hold. Write a `PROGRESS` handover note (section 6).
   - **`ABANDONED`**: Permanently retired with a recorded reason.
3. Only after that transition may the new ticket enter `IN_PROGRESS`.

### 5.3. Session Start & Recovery
A worker can die while it holds the only `IN_PROGRESS` slot: a crash, a closed terminal, a context reset, or a subagent that never returns. Under WIP 1 this stops the whole board. So at the start of every session, before it claims anything, the coordinator:
1. Runs `node scripts/kanban/render-board.mjs --check`. Its output names the active ticket, its `assignee` and `claimed_at`, and the count of `BLOCKED` tickets. It warns when a claim is more than 24 hours old. Then it prints the **session brief**: every entry of `decisions_pending` (section 5.4), every ADR that is not accepted and the tickets that wait for it (section 10.4), the containers that are ready to close, and every design source that changed (section 10.5). A changed design source is an error here: fix it before any other work.
2. If a ticket is `IN_PROGRESS` and this session did not claim it, **asks the user** whether that agent is still running. It does not decide from the timestamp alone.
3. If the claim is orphaned:
   - Runs `git status` and `git diff --stat` to see what the dead worker left.
   - Runs `node scripts/kanban/ticket.mjs recover <ID> --coordinator <name> --model <model-id>`. It appends a `## PROGRESS · <date> · <coordinator> · PAUSED` entry that starts with "Recovered from orphaned claim by `<assignee>`" and lists the uncommitted edits under **Files changed**, sets `status: PAUSED`, clears `assignee`, `claimed_at`, and `worker_model`, and renders the board.
   - Never discards or reverts the dead worker's edits. The next worker resumes from them and the `PROGRESS` entry.
4. Reviews `BLOCKED` tickets (section 5) before it starts new work.
5. Tells the user what the brief lists as waiting on them, before it starts new work.

### 5.4. What waits on the user
`decisions_pending` in `board.json` is the one list of open questions for the user. A question in a handover note is not on the list, so nobody finds it later. With `docs/kanban/team.json`, each entry is a decision card the developers vote on, and the rules of section 11 replace the answer steps below.

- The coordinator adds an entry with `ticket.mjs decision new --question "<text>" --blocks <ID>... [--adr <ADR-ID>]`. Every entry names at least one ticket it blocks.
- `ticket.mjs claim` refuses a ticket that an entry blocks. An entry that blocks a Story or an Epic blocks every ticket under it.
- When the user answers, the coordinator runs `ticket.mjs decision <DEC-ID> --resolve "<the user's answer>"`. The entry leaves the list, and a `DECISION · … · RESOLVED` entry with the question and the answer goes into the note of each blocked ticket.
- `BOARD.md` shows the list at the top, under **Waiting on the user**, together with the ADRs that are not accepted and the containers that are ready to close. The session brief prints it (section 5.3).

---

## 6. Handover Notes & Knowledge Transfer

### 6.1. Canonical State Files
- `docs/kanban/board.json`: The only source of truth for tickets, states, estimates, dependencies, and context.
- `docs/kanban/board-archive.json` and `docs/kanban/handovers/archive/`: the full records and the notes of archived tickets (section 6.6). Written by `ticket.mjs archive` only.
- `docs/kanban/design.json`: the design ledger (section 10.2). Written by `ticket.mjs element` only.
- `docs/kanban/KNOWLEDGE.md`: one line per finding in the project's findings folder (section 6.7).
- `design_sources`, `adr`, `knowledge`, `decisions_pending`, and `size_limit_kb` in `board.json`: the design files and their hashes (section 10.1), where ADRs are and how their status line reads (section 10.4), where findings are (section 6.7), what waits on the user (section 5.4), and the size at which the board asks to be archived (section 6.6).
- `coordinator_paths` in `board.json`: path globs the coordinator may edit while a ticket is `IN_PROGRESS`, in addition to `docs/kanban/`. Example: `["CHANGELOG.md", "docs/adr/**", "notes/"]`. `**` spans directories, `*` and `?` stay inside one directory, and a trailing `/` covers a whole directory. Default `[]`. Add a path only with the user's agreement, and never a path that tickets change. The Claude Code hook reads this list; other providers follow it as a rule.
- `docs/kanban/BOARD.md`: **Generated** from `board.json`. Never edit it by hand. Every `ticket.mjs` command renders it; `node scripts/kanban/render-board.mjs` regenerates it.
- `scripts/kanban/board-server.mjs`: Read-only web view of `board.json` and the handover notes, for humans. It never changes the board.
- `scripts/kanban/ticket.mjs`: **the only way to change the board**, for every agent on every provider, and for humans too. Workers use `context`, `claim`, `handover`, `note --type FLAG`, and `finding`. The coordinator uses `create`, `groom`, `edit` (any field that is not state, with `--reason`), `status` (moves no other command makes, such as `ABANDONED` with `--reason`), `note --type GROOMING` (with `--edit <n>` or `--delete <n> --reason` to fix an entry, and `--supersedes` to mark an entry that no longer holds), `state`, `review`, `close`, `archive`, `recover`, `decision`, `design`, and `element`. `show` prints a ticket and `stats` prints the velocity. The commands change ticket state, write canonical entry headers, check the tier against `tiers.json`, and render the board, or change nothing if the board does not validate. Nobody edits `board.json`, `BOARD.md`, or a note by hand, or with a shell redirect. Commands: [providers.md section 3](providers.md#3-board-commands-ticketmjs).
- **Who touched what.** Every `ticket.mjs` write stamps the ticket: `updated_at`, `last_actor` `{ name, role: worker|coordinator, model, tier }`, and `created_at` on `create`. `claim` appends `{ worker, model, tier, claimed_at }` to `claims`; `handover` and `recover` close it with `released_at` and `outcome` (the new status). `render-board.mjs` validates these fields. The web board sorts and filters by them.
- **Velocity fields.** They stay on the ticket after it is `DONE`, and only `ticket.mjs` writes them: `started_at` (the first claim), `done_by` and `done_by_model` (the worker whose handover delivered it to `REVIEW`; for a container, the coordinator that closed it), `done_at` (the `DONE` review or the close), and `rework_count` (the number of `REWORK` reviews). `ticket.mjs stats [--days <n>] [--json]` reports points per day, median cycle time, and rework rate, in total and by tier; `BOARD.md` has a short table. Only leaf tickets count. A ticket migrated from an older board has `stamps_backfilled`: its start came from a note, not a claim, so it is left out of cycle time.
- **All times come from `ticket.mjs`.** It reads the machine clock and stores ISO 8601 UTC (`2026-10-23T15:52:42Z`), so times sort and compare. No agent passes a time or writes one by hand. The web board shows local time; `BOARD.md` shows UTC, so it renders the same on every machine.
- **Script writes are checked.** `ticket.mjs` records a hash of each board file it writes in `docs/kanban/.script-writes.json` (local, git-ignored). The git `pre-commit` hook fails on a staged `board.json` or note that differs from the last script write, unless the user commits with `KANBAN_ALLOW_MANUAL_EDIT=1`. Agents never set it.
- `docs/kanban/tiers.json`: which model IDs count as each tier (section 1.2). User-owned.
- **Board first, work second.** Every agent and subagent claims its ticket (`status: IN_PROGRESS`, `assignee` and `claimed_at` set) and regenerates `BOARD.md` **before** it reads code, edits files, or runs commands for that ticket. `BOARD.md` must show what agents are working on while the work happens, not after it finishes. Every later status change (`PAUSED`, `BLOCKED`, `REVIEW`, `DONE`, `ABANDONED`) is rendered the moment it happens.
- `docs/kanban/handovers/<ID>.md`: One note file per ticket, epic, or story. Template: `docs/kanban/handovers/_TEMPLATE.md`.

### 6.2. Note Entry Types
A note file is a log under one rewritable `STATE` block (section 6.2.1). Agents **append** dated entries with `ticket.mjs`; they never delete earlier entries. One correction is `note --type GROOMING --edit <n> | --delete <n> --reason "<why>"`: it rewrites grooming entry `n` (numbered 1..n in file order; `show` lists them) and appends an `AMEND` entry that keeps the old text. An entry that no longer holds is not deleted and not edited: a newer entry supersedes it (below). There are eight entry types:

| Entry | Written by | When | Content |
|---|---|---|---|
| `GROOMING` | Coordinator | When the ticket enters `TODO` | Approach, relevant code found, pitfalls, what is out of scope. |
| `PROGRESS` | Worker (coordinator on recovery) | On `PAUSED`, `BLOCKED`, `REVIEW`, `ABANDONED` | Files changed, verification results, decisions, next steps. `BLOCKED` adds the unblock condition. |
| `CHECKPOINT` | Worker, through `ticket.mjs checkpoint` (`kanban_checkpoint`) | While the ticket is `IN_PROGRESS`, after a step, and when the context nears its budget (section 13.2) | **Done**, **Left**, **Next** (the one next step), **Files**, and the last verify result. The ticket stays `IN_PROGRESS`. The context pack shows only the last one. |
| `VALIDATION` | Validator, through `ticket.mjs validation` (`kanban_validation`) | On a `REVIEW` ticket, after it reran verify (section 6.3.2) | Summary, one verdict with file:line evidence per acceptance item, the design check, the scope, the flags, and the findings. The header ends in `PASS` or `FAIL`. |
| `REVIEW` | Coordinator | When it reviews a `REVIEW` ticket | `verify_cmd` rerun result, acceptance checklist, and the outcome `DONE` or `REWORK` with issues. |
| `FLAG` | Any agent | Any time it finds something that affects **another** ticket | What was found, where (file:line), and why it matters to that ticket. |
| `AMEND` | Coordinator, through `ticket.mjs` | On `edit`, `status`, and a grooming entry `--edit` or `--delete` | What changed (old and new values, or the old entry text), and the reason. The header ends in `EDITED`, `DELETED`, or the new status. |
| `DECISION` | Coordinator, through `ticket.mjs decision --apply` (`--resolve` on a board without `team.json`) | When a decision card passed (section 11), or the user answered an entry of `decisions_pending` | The question, the outcome and how it passed, the votes and comments. The header ends in `RESOLVED`. |

**Superseding an entry.** When a later decision makes a `GROOMING` or `FLAG` entry wrong (for example an ADR brings into scope what the epic's first entry put out of scope), the coordinator writes the new entry with `ticket.mjs note <ID> --type GROOMING --supersedes [<NOTE-ID>#]<n>`. `<n>` is the entry's number in its note (`show <ID>` lists them); `<NOTE-ID>#` names another note. The old entry keeps its text; its header becomes `## GROOMING (SUPERSEDED) · …` and a line under it names the entry that replaced it. `PROGRESS`, `CHECKPOINT`, `VALIDATION`, `REVIEW`, and `AMEND` entries are history and are never superseded.

`FLAG` entries go into the **target** ticket's note file, not the author's. Example: while working on TASK-042, a worker finds that `UserRepo.save` has no transaction and TASK-050 will depend on it. The worker appends a `FLAG` entry to `handovers/TASK-050.md` (creating it from the template if needed) and adds a line to `HANDOVERS.md`. TASK-050 already lists its own note in `handovers`, so no `board.json` change is needed. If a finding applies to a whole story or epic, append it to that story's or epic's note file instead, and add that ID to the `handovers` field of every affected unstarted ticket. `--link <ID>` (repeatable) or `--link children` on the `note` command does that in the same step. `groom --handover <ID>` may name a ticket whose note does not exist yet; the command creates the empty note.

### 6.2.1. The STATE block
An append-only log goes stale: its first entry may say the opposite of its last. So the note of every Epic and Story starts with one `## STATE · <date> · <agent>` block. It says what is true **now**. It is the only part of a note that is rewritten.

- The coordinator writes it with `ticket.mjs state <EPIC|STORY> --body <file|->`. The command replaces the whole block; git keeps the earlier versions.
- It has four sections, and the command refuses a body without them: **Scope** (what is in and out now), **Order** (what comes next and why), **Decisions in force** (ADRs and user decisions that apply, by ID), **Open for the user** (a pointer to the `decisions_pending` entries; nothing else waits here).
- A Story adds a **Digest** section before its children are archived (section 6.6).
- `ticket.mjs claim` refuses a ticket while its Story or its Epic has no `STATE` block. `render-board.mjs` warns about every open container without one.
- A Story is closed (`review` for a Story without children, `close` for one with children) only when its Epic's `STATE` block is newer than the last Story that closed under that Epic. So the coordinator rereads and rewrites the Epic's `STATE` once per Story, while it still knows what changed.

### 6.3. Required Reading Before Work
Before starting a ticket, a worker runs `node scripts/kanban/ticket.mjs context <ID>` and reads its output from top to bottom. It is the whole reading pack in one bounded output (`--max-chars`, default 60000), in this order:
1. The ticket record.
2. What waits on the user for this ticket (section 5.4, 10.4). If this part is there, the ticket cannot be claimed.
3. The design elements in `design.refs`, with the path of each design source (section 10). The worker opens those files.
4. The knowledge index, `KNOWLEDGE.md` (section 6.7). The worker opens a finding when its line touches the work.
5. The `STATE` block of the Epic, then of the Story (section 6.2.1).
6. The entries that are not superseded or deleted: `GROOMING`, `FLAG`, and `DECISION` entries of the Epic's note, the Story's note, and every note in the ticket's `handovers` field, then every entry of the ticket's own note, of its `CHECKPOINT` entries only the last.
7. The last `PROGRESS` entry of every ticket in `requires`.

With `--budget <tokens>` (MCP: `kanban_context`, default 6000), the pack keeps only the findings whose line names the ticket's files, symbols, or tickets, or whose `(paths: ...)` covers its files (`finding --paths`), and counts the others; for a required ticket with a structured handover it gives the **Summary** and the path of the full entry.

`STATE` comes before the entries, and superseded entries are left out, so a worker never has to work out which of two entries still holds. When the pack is over the size limit, the oldest inherited entries are left out first, and the pack says which note to open for them. Archived notes are read from `handovers/archive/`.

### 6.3.1. Running the Worker
The coordinator never runs the Worker Procedure (section 6.5) itself. It starts a separate worker on the model that the ticket's `model` tier maps to (section 1.2), up to `wip_limit` at once on independent tickets, in the main checkout. This holds for every tier, `large` included: the worker gets a fresh context, and the coordinator keeps its context for grooming and review.

**Worker prompt.** Every provider uses the same prompt, so workers behave the same:

```text
Ticket: <TICKET-ID>. Worker name: <provider>-<tier>. Model ID: <model-id>.
You are the worker. Follow the Worker Procedure in docs/kanban/protocol.md section 6.5 and the Agent Invariants in section 1.3.
Change the board only with the kanban-worker MCP tools (kanban_context, kanban_claim, kanban_verify, kanban_checkpoint, kanban_handover, kanban_flag, kanban_finding), or with node scripts/kanban/ticket.mjs and --terse. Never edit board.json, BOARD.md, or a note by hand.
```

The worker name (for example `claude-small`, `gemini-medium`, `codex-large`) goes into `assignee` and the `PROGRESS` entry header, so the review can check the tier.

**How to start the worker**, in order of preference:

| Provider | Mechanism |
|---|---|
| Claude Code | Agent tool, `subagent_type: "ticket-worker-<tier>"` for the ticket's tier: the agent carries its own `kanban-worker` MCP server with its model fixed (`node scripts/kanban/mcp-setup.mjs` writes `.claude/agents/ticket-worker-<tier>.md`), and cannot call the coordinator's `kanban` tools. Without MCP: `subagent_type: "ticket-worker"`, `model` = an alias that resolves to a model listed for the tier (by default `small`→`haiku`, `medium`→`sonnet`, `large`→`opus`; with LiteLLM or another gateway, see [providers.md section 5](providers.md#5-claude-code-with-other-models-litellm-bedrock-vertex-gateways)). Never `isolation: "worktree"`. **Required.** A `PreToolUse` hook (`scripts/hooks/worker-delegation.mjs`) resolves the alias through `ANTHROPIC_DEFAULT_*_MODEL` and `CLAUDE_CODE_SUBAGENT_MODEL`, and denies a dispatch whose model is not listed for the ticket's tier. It also denies: a claim from an agent whose real model (from its transcript) is not listed for the tier; coordinator commands (`create`, `groom`, `edit`, `status`, grooming notes, `review`, `recover`) from a subagent or from a main session whose model is not listed for `large`; a claim by the coordinator, except of a 1 point chore; any agent edit of `tiers.json`; hand edits and shell writes to `board.json`, `BOARD.md`, and the notes, for every agent; and coordinator edits outside `docs/kanban/` and `coordinator_paths` while a ticket is `IN_PROGRESS`. |
| Provider with subagents that take a model (for example opencode agents with `mode: "subagent"`) | Dispatch a subagent on the tier's model with the worker prompt. |
| Provider with a headless CLI (for example `gemini -m <model> -p "<prompt>"`, `codex exec -m <model> "<prompt>"`, `opencode run -m <provider/model> "<prompt>"`) | Run the CLI in the repository root on the tier's model with the worker prompt, with the `kanban-worker-<tier>` MCP server of the ticket's tier (providers.md). The user decides which approval or sandbox flags the worker gets; ask before the first run. |
| Any other provider | **Hand off.** Stop. Tell the user the tier's model and the worker prompt, and ask them to run it in a new session on that model. Resume at review when they report back. |

**Inline execution** on the coordinator's model, or on any model not listed for the ticket's tier, is allowed only when the user approves it for that ticket, after being told the tier mismatch. The user grants it by starting the session with `KANBAN_INLINE=<TICKET-ID>`; `ticket.mjs claim` and the Claude Code hooks then accept the mismatch for that ticket only. Record the approval in the `PROGRESS` entry. Grooming, review, `tier_override`, and `tiers.json` stay protected. Resuming a ticket on another model: [providers.md section 10](providers.md#10-resuming-a-ticket-on-another-model).

**1 point mechanical chores** are the standing exception. A 1 point Chore whose work is mechanical (a version bump, a regenerated file, a rename, running a script) may be done by a script, or inline by the coordinator on its `large` model, without a worker. It is still recorded with `ticket.mjs`: the coordinator claims it (`claim <ID> --worker <its name> --model <its model>`; `claim` accepts a `large` model for a 1 point chore), does the work, and hands it over with a `PROGRESS` entry. The claim and `last_actor` record the role `coordinator`. Anything that needs judgment is not mechanical and goes to a worker.

### 6.3.2. Review
Review has two steps: a **validator** checks the work against the ticket, and the **coordinator** decides.

**The validator.** When a ticket reaches `REVIEW`, the coordinator dispatches a validator with the prompt `Validate <ID>.`. In Claude Code that is `subagent_type: "ticket-validator-<tier>"`, written by `mcp-setup.mjs` with its own `kanban-validator` MCP server; other tools run a subagent or a headless run with the `kanban-validator-<tier>` server ([providers.md](providers.md)). The validator's tier is `medium`, or the ticket's tier when that is higher; a validator on a higher tier may check a lower ticket. It runs in the main checkout, never in a worktree, and changes no file. It:
1. reads `kanban_review_pack`;
2. reruns verify (`kanban_verify`) after the worker's handover. `ticket.mjs validation` refuses a validation without that run, and a `PASS` without a passing one;
3. reads the change (`git diff` of the files changed, `git status` for new files, CodeGraph for what the change calls), only as far as the acceptance items need;
4. gives each acceptance item a verdict, met or not, with evidence it checked itself (file:line, a test and its result, a command and its output). The worker's evidence is a claim to check, not proof;
5. checks the design (each `design.refs` element against its source), the scope (files outside `context.files`), each open flag, and that no test was weakened, skipped, or deleted;
6. records a `VALIDATION` entry with `kanban_validation` (`ticket.mjs validation <ID> --outcome PASS|FAIL --agent <name> --model <id> --json -`): `PASS` when every item is met with evidence and verify passed, otherwise `FAIL` with findings, each with file:line, that a worker can fix. The command checks the fields: one verdict per acceptance item, the design check when the board declares design sources, findings on a `FAIL`;
7. answers the coordinator in one line: `<ID> PASS` or `<ID> FAIL: <the main finding>`.

`board.json` `"review"` says when a validation is needed: `validator` is `required` (the default: `review --outcome DONE` refuses a ticket of `validator_min_points` points or more, default 2, without a `PASS` after its last handover), `optional` (the review pack offers one), or `off`. A 1 point ticket needs none by default: its review is short, and a validator would cost more than it saves. Only the user changes `review`, like `wip_limit` and `cost`.

**The coordinator** reads `kanban_review_pack`: the handover, the validation, the verify record, the files changed. With a `PASS` it does not read the diff again. It checks what the validator cannot decide: that the `PROGRESS` entry header names a worker and model listed for the ticket's tier in `tiers.json` (a mismatch without recorded user approval goes into the `REVIEW` entry under **Worker tier**), the design line, and, for a story, the Knowledge line. It records the result in a `REVIEW` entry: `DONE` when the Definition of Done (section 3.3) is met, otherwise `REWORK` with a reason, and the ticket goes back to `TODO`. A `FAIL` goes back as `REWORK` with the validator's findings; the next worker reads them in the context pack. Without a validator (a 1 point ticket, or `review.validator` `off`), the coordinator reruns verify and checks each item against the diff itself. It does not re-explore the code.

### 6.4. Handover Index
`docs/kanban/handovers/HANDOVERS.md` lists every `FLAG` entry that is still open, one line each: target ID, source ID, one-line summary. The coordinator removes a line when the target ticket is `DONE` or `ABANDONED`.

### 6.5. Worker Procedure
Any agent that executes a ticket follows these steps, whatever its provider. The coordinator already explored the code during grooming and wrote down what it found. The worker uses that work and does not repeat it.

With the `kanban-worker` MCP server, each board step is one tool: `kanban_context` (step 1), `kanban_claim` (4), `kanban_checkpoint` (6), `kanban_verify` (7), `kanban_flag` and `kanban_finding` (8), `kanban_handover` (9). The tools stamp the worker's name and model from the server entry. On the command line, add `--terse` to every `ticket.mjs` call.

1. **Load the ticket.** Run `node scripts/kanban/ticket.mjs context <ID>`. If `context`, `acceptance`, or `model` is missing in the record, stop and report "ticket is not groomed". Do not groom it.
2. **Check prerequisites.** Every ID in `requires` must be `DONE`. If not, stop and report which ones are not.
3. **Read the context pack** from step 1, top to bottom (section 6.3). Follow `FLAG` entries: they are warnings from other agents about this ticket. Open each design source the pack names (section 10.6). If the pack says the ticket waits on the user, stop and report it.
4. **Claim the ticket.** Run `node scripts/kanban/ticket.mjs claim <ID> --worker <worker name> --model <the model ID you run on>`. It sets `status` to `IN_PROGRESS`, `assignee`, `claimed_at` (ISO 8601 UTC), and `worker_model`, appends your claim to `claims`, stamps `last_actor`, and renders the board. It refuses when the WIP slot is taken, a `requires` ticket is not `DONE`, your model is not listed for the ticket's tier, an ADR it depends on is not accepted, a user decision blocks it, its design source changed, its Story or Epic has no `STATE` block, or a ticket with a lower `order` can start. On a refusal, stop and report it; do not work around it.
5. **Load the code with CodeGraph first** (section 7). Run **all** queries in `context.codegraph_queries` before any other code search, with the `codegraph_explore` MCP tool, or with `codegraph explore "<query>"` in the shell when MCP is not available. Treat the returned source as already read. Before an edit, read only the line range you change. If there is no `.codegraph/` directory, start from `context.files`.
6. **Implement.** Change only what the acceptance criteria need. Stay inside `context.files` where possible. If you must change a file that is not listed, add it to `context.files` and say why in the `PROGRESS` entry.
   **Checkpoint** after each finished part, and when the context hook says the budget is near: `node scripts/kanban/ticket.mjs checkpoint <ID> --worker <worker name> --json -` with `done`, `left`, `next` (the one next step), and `files`. The ticket stays `IN_PROGRESS`. When the conversation is compacted (section 13.2), call `kanban_context` with the ticket ID and continue from the last checkpoint: do not hand over `PAUSED` for the budget, and do not start the ticket again.
7. **Verify.** Run `node scripts/kanban/ticket.mjs verify <ID>`: it runs `verify_cmd`, keeps the log, and prints the result and the failing lines. Check every item in `acceptance`. Fix failures inside the ticket's scope. Do not weaken or skip tests. If a failure is outside the ticket's scope, the ticket is `BLOCKED` (step 9).
   When the ticket has `design.refs`, compare the result with each design source and write the **Design check** section (section 10.6). If the design cannot be built as drawn, the ticket is `BLOCKED`: do not build something else.
8. **Flag other tickets.** If you find something that affects a different ticket, story, or epic, run `node scripts/kanban/ticket.mjs note <TARGET-ID> --type FLAG --from <ID> --agent <worker name> --model <model ID> --summary "<one line>" --body <file|->`. It appends the `FLAG` entry to that note file (section 6.2) and the line to `HANDOVERS.md`. Do not work on the other ticket. If you learn a fact about the project that later tickets need (a trap, a path, a setup step), write it as a finding and index it: `node scripts/kanban/ticket.mjs finding <file> --summary "<one line>" --agent <worker name>` (section 6.7). Do not keep it in your provider's memory.
9. **Hand over.** Give the handover as fields: `node scripts/kanban/ticket.mjs handover <ID> --status <STATUS> --json -` with `summary`, `files_changed`, `acceptance` (one `{ met, evidence }` per item, in order), `choices_made`, `questions`, `flags_addressed`, and `design_check` (see `_TEMPLATE.md`); the script writes the entry (add `--reason "<text>"` for `BLOCKED`). A free-form body (`--body <file|->`) is still accepted. Include any new CodeGraph queries that helped. Pick the status:
   - `REVIEW` when every Ready for Review item (section 3.2) is true;
   - `BLOCKED` when a blocker from section 5 stops you. Set `blocked_reason` and write the unblock condition;
   - `PAUSED` when you must stop for another reason and the work can resume as is (in Claude Code: also when the context hook stops your tools, past the hard line of section 13.2).

   The command clears `assignee`, `claimed_at`, and `worker_model`, closes your claim, records you as `done_by` on a `REVIEW` handover, and renders the board.
10. **Report** to the coordinator or the user in 10 lines or fewer: status, files changed, `verify_cmd` result, flags raised, open questions.

The Agent Invariants (section 1.3) apply throughout. In addition: work on one ticket only, never groom or re-estimate another ticket, and never edit `board.json`, `BOARD.md`, or a note by hand; `context`, `claim`, `checkpoint`, `verify`, `handover`, `note --type FLAG`, `finding`, and `show` are the worker's commands. If the ticket is wrong or too large, set it to `BLOCKED` and stop.

### 6.6. Archive
A board that keeps every closed ticket grows until agents cannot read it. `render-board.mjs` warns when `board.json` is larger than `size_limit_kb` (default 300) and names the Stories whose children can be archived.

1. The Story is `DONE` (closed with `close`).
2. The coordinator writes the **Digest** into the Story's `STATE` block with `ticket.mjs state <STORY>`: at most 40 lines that say what was built, which decisions were made, and which traps the next person must know. `archive` refuses a Story without it. The Digest is what stays in everyone's reading; the children's notes are still there, but nobody reads them by default.
3. `node scripts/kanban/ticket.mjs archive <STORY>` moves every `DONE` or `ABANDONED` child: the full record to `docs/kanban/board-archive.json`, the note to `docs/kanban/handovers/archive/`. A **stub** stays on the board with `"archived": true`: ID, title, status, points, parent, tier, order, design link, and the dates and velocity fields. So the Story still sums its children, `requires` links still resolve, and `stats` still counts them.
4. A closed Chore, Bug, or Story without children that is not under a Story is archived by its own ID.
5. `ticket.mjs archive all` archives everything that can go in one command, and names the `DONE` Stories that still need a Digest.

An archived ticket does not change. `show`, `context`, and the web board still read it. Its ID stays taken (section 9.1).

### 6.7. Project knowledge
A fact about the project that the next ticket needs (how changes are applied, how identity is set up, a trap in the pipeline, a rule from the user about the design) lives in the repository, where every provider's agent reads it. It does not live in one provider's private memory on one machine. Provider memory holds the user's preferences only.

- Findings are Markdown files in the project's findings folder (`knowledge.dir` in `board.json`, default `docs/findings`), one topic per file.
- `docs/kanban/KNOWLEDGE.md` is the index: one line per finding, with a one-line summary. Any agent adds or replaces a line with `node scripts/kanban/ticket.mjs finding <file> --summary "<one line>" [--paths <glob>]... --agent <name>`. `--paths` names the files the finding applies to, so a budgeted context pack (section 6.3) gives it to the workers on those files.
- `render-board.mjs` rejects the board when a finding has no line in the index, or the index links a file that does not exist.
- The index is part of the required reading: `ticket.mjs context` prints it (section 6.3). The coordinator reads it before it grooms.
- The `REVIEW` entry that closes a Story or an Epic has a **Knowledge** line: the findings files written for it, or `Knowledge: none`. `ticket.mjs` refuses the entry without it, and refuses a file name that is not in the index.

---

## 7. Code Exploration: CodeGraph First

Agents use CodeGraph before Grep, Glob, or reading whole files, when the repository has a `.codegraph/` index.

1. **Start from the ticket.** Run **all** of the ticket's `context.codegraph_queries` before any other code search. They were checked during grooming. This rule applies on every provider. The Claude Code hook in step 3 is only a safety net.
2. **Then explore.** Call `codegraph_explore` with `projectPath` set to the repository root, naming the symbols or files from `context`.
3. **Grep, Glob, and shell search are a fallback for code.** Use them on code only when CodeGraph returns nothing. Text that is not code (Markdown, ADRs, handover notes, JSON, YAML, logs, anything under `docs/`) is read directly: CodeGraph indexes symbols and has nothing to say about it. In Claude Code, a `PreToolUse` hook denies the first **code** search per agent (Grep or Glob over code, whole-file Read of source, `grep`/`rg`/`find`/`cat`/`Select-String`/`Get-Content` on code in Bash or PowerShell) until CodeGraph is used. It does not fire on text that is not code.
4. **Ranged Read before Edit.** Edit needs a prior Read. Read only the lines you change, using the line numbers CodeGraph returned.
5. **Freshness.** A daemon file watcher re-indexes saved files within about 1 second while a session is open (it stops after 5 idle minutes). The Claude Code `SessionStart` hook and the git hooks start `codegraph sync -q` in the background to cover pulls, branch switches, and offline edits. If results look stale, run `codegraph sync` and retry.
6. **Record new queries.** If a worker needed a query that grooming did not provide, add it to the `PROGRESS` entry so later tickets can reuse it.
7. **No prompt injection.** The template installs no `UserPromptSubmit` hook. Code context reaches a worker through the ticket's `codegraph_queries`, which grooming checked, not through a guess from the prompt text.

If there is no `.codegraph/` directory, use the built-in tools. Indexing is the user's decision.

---

## 8. Git Operations & Pull Request (PR) Governance

### 8.1. Branching Strategy
- **Base Integration Branch**: `develop`
- **Feature Branches**:
  - Epics / Stories: `feature/<TICKET-ID>-<slug>` (e.g. `feature/EPIC-001-monorepo-foundation`)
  - Bugs: `fix/<TICKET-ID>-<slug>` (e.g. `fix/BUG-004-null-session`)
  - Chores: `chore/<TICKET-ID>-<slug>` (e.g. `chore/CHORE-002-upgrade-deps`)
- **Target Branch**: PRs **always** target `develop`. Never open PRs against any other branch.

### 8.2. Anti-Runaway Session Boundary
- Sessions must **never** silently complete multiple epics without user checkpoints.
- Group commits and PRs by **Epic** or **Story**.
- When an Epic or Story reaches `REVIEW` (every child is closed, section 4.1; `BOARD.md` and the session brief list it as ready to close), **stop and ask the user**:
  > *"Epic [EPIC-XXX: Title] is complete with all tests passing. Would you like me to commit, push the branch, and create a Pull Request to `develop` before we proceed to the next Epic?"*
- Wait for explicit confirmation before starting the next Epic.
- Close it with `node scripts/kanban/ticket.mjs close <ID> --body <file|->`. The body is a `REVIEW` entry: the rerun of the Story's checks, a **Design** line when the board declares design sources (section 10.6), and a **Knowledge** line (section 6.7). For a Story under an Epic, refresh the Epic's `STATE` block first (section 6.2.1).
- Workers never commit, push, or open PRs. The coordinator does this after user confirmation.

---

## 9. Board Rules & Ticket IDs

### 9.1. Ticket IDs Are Unique
- `ticket.mjs create <type>` picks the next free number for the type, in the width the board already uses (`TASK-007`, `BUG-0054`). `create <ID>` takes a full ID for projects with their own scheme (for example tasks numbered after their story) and refuses an ID that is on the board, in the archive, or has a note in `handovers/` or `handovers/archive/`. IDs are never reused, including IDs of `ABANDONED` tickets.
- `board.json` holds one record per ID. When a ticket is regroomed, change its record with `groom` or `edit` instead of creating a new one.
- Handover notes are named after the ticket ID, so a reused ID would overwrite another ticket's note.

### 9.2. Verifying the Board
Every `ticket.mjs` command validates and renders the board. To check it yourself, run:
```bash
node scripts/kanban/render-board.mjs          # validate and regenerate BOARD.md
node scripts/kanban/render-board.mjs --check  # validate only; fails if BOARD.md is stale
```
The script checks: duplicate IDs, unknown references, Fibonacci points, the Definition of Groomed (3.1, including `codegraph_queries`, `verify_cmd`, and the `GROOMING` entry), missing handover files, prerequisites, model tiers and `tiers.json` (1.2), the WIP limit and `claimed_at` (5.1, 5.3), `BLOCKED` reasons and entries (5), the Ready for Review entry (3.2), the stamps and claims (6.1: ISO 8601 UTC times, `last_actor` role and tier, one open claim only on an `IN_PROGRESS` ticket), the derived status and points of every container (4.1), `order` (4.2), `decisions_pending` (5.4), the `STATE` block sections (6.2.1), archive stubs against the archive file (6.6), the knowledge index against the findings folder (6.7), and, once design sources are declared, the design anchor (10): source files and hashes, the ledger, each ticket's design link, and the ADRs that tickets and ledger rows name. It warns about a board over its size limit (6.6), open containers without a `STATE` block, tickets whose design link is missing or stale, a ticket claimed out of order, stale claims, an in-progress `worker_model` not listed for the ticket's tier, `DONE` tickets without a `REVIEW · … · DONE` entry (3.3), and `HANDOVERS.md` rows that target closed tickets. Entry headers may use `·`, `-`, `|`, or `•` as separators; `ticket.mjs` writes `·`.

The git `pre-commit` hook (`scripts/git-hooks/pre-commit`, enabled with `git config core.hooksPath scripts/git-hooks`) runs the same check on the staged files for every provider. It runs on every commit, because a design file or an ADR outside `docs/kanban/` can break the board too. It also rejects a staged change to a `tier_override` or to `tiers.json` unless the user commits with `KANBAN_ALLOW_TIER_EDIT=1`; a staged `board.json`, `board-archive.json`, `design.json`, or note that `ticket.mjs` did not write (section 6.1) unless the user commits with `KANBAN_ALLOW_MANUAL_EDIT=1`; and a staged change that sets an ADR to an accepted status unless the user commits with `KANBAN_ALLOW_ADR_ACCEPT=1` (section 10.4).

---

## 10. Design Anchor

A ticket can pass its own acceptance criteria and still build the wrong thing, when it was groomed from a plan and nobody opened the design. The ticket-to-ticket checks do not see this, because every step agrees with the step before it. The design anchor ties each ticket to the design itself, and makes every way of leaving the design visible and approved.

The anchor is **opt-in per board**. It is off until `design_sources` in `board.json` lists a file. A project without a design yet works as before. Once a source is declared, every rule in this section is a hard error in `render-board.mjs` or a refusal in `ticket.mjs`. Setup guide: the template's `docs/design-anchor.md`.

### 10.1. Design sources
- A design source is a **file in the repository**: an export of the solution diagram, a contract page, an API description. A design that lives only in a drawing tool or a wiki cannot be checked, so export it and commit the export.
- The coordinator declares it, on the user's word, with `node scripts/kanban/ticket.mjs design <path>`. The command records the file's sha256 in `design_sources`. `render-board.mjs` rejects a source whose file is missing.
- Text files are hashed with LF line endings, so a line-ending conversion is not a design change.

### 10.2. Design ledger
`docs/kanban/design.json` has one row per design element: a component, a flow, a contract, a rule that the design shows. `ticket.mjs element new --title "<text>" --source <path> [--ticket <ID>]...` adds a row; `element <D-ID> --state ... --adr ...` changes one; `element new --json <file>` adds many.

| State | Meaning | What the validator needs |
|---|---|---|
| `planned` | A ticket will build it. | At least one ticket whose `design.refs` names it. |
| `built` | It is built. | Every ticket that names it is closed, and at least one is `DONE`. `ticket.mjs` sets this state itself when the last ticket is reviewed. |
| `deferred` | It will not be built now. | An ADR whose status is accepted (`adr` on the row). |
| `deviated` | Something else is built in its place. | An ADR whose status is accepted. |

- `render-board.mjs` rejects a row with no ticket and no ADR. So every element of the design is planned, built, or left out on purpose with the user's agreement.
- The tickets of a row are not stored in the row: they are the tickets whose `design.refs` name it. `element --ticket <ID>` adds the reference to the ticket.
- `BOARD.md` shows the coverage: the count per state, and every row that is not `built`.

### 10.3. Design link on the ticket
- Part of the Definition of Groomed (section 3.1): `design.refs` (ledger IDs the ticket implements; `groom --design-ref <D-ID>`) or `design.na` with the reason (`groom --design-na "<reason>"`), for example tooling or a test-only change.
- Grooming reads the design source, not only the plan. The `GROOMING` entry says which part of the source the ticket builds.
- When the anchor is turned on for a board that has groomed tickets, they are marked `design.pending`. They do not break the board, but `claim`, `review`, and `close` refuse them until the coordinator gives each one its link.

### 10.4. Deviation gate and ADRs
- Not building the design as drawn needs an **ADR** (architecture decision record) whose status is accepted. **Only the developers accept an ADR**, by an `adr` card (section 11.2); on a board without `team.json`, only the user. An agent writes it with the status Proposed and raises the card: `ticket.mjs decision new --kind adr --adr <ADR-ID>`.
- While the ADR is Proposed, the ledger row stays `planned`. `render-board.mjs` rejects a `deferred` or `deviated` row whose ADR is not accepted.
- A ticket depends on an ADR when its `adrs` field names it (`groom --adr <ADR-ID>`) or a ledger row in its `design.refs` names it. `ticket.mjs claim` refuses the ticket until every such ADR is accepted. This check works with or without declared design sources.
- `board.json` says where ADRs are and how to read them: `"adr": { "dir": "docs/adr", "status_pattern": "<regular expression with one capture group>", "accepted": ["Accepted"] }`. Without `status_pattern`, the first word of these forms is read: `| Status | Accepted |`, `Status: Accepted`, `**Status:** Accepted`, and a `## Status` heading with the word on the next line. An ADR ID is the number or name at the start of the file name: `0016`, `ADR-0016`, and `16` all name `0016-lambda-relays.md`.
- A passed `adr` card, applied, sets the status. An ADR set to accepted without one fails the merge check (section 11.6). On a board without `team.json`, the git `pre-commit` check rejects a staged change that sets an ADR to an accepted status, unless the user commits with `KANBAN_ALLOW_ADR_ACCEPT=1`. Agents never set it.
- The session brief and `BOARD.md` list every ADR that is not accepted and the tickets that wait for it.

### 10.5. Source change alarm
- When a design file changes, its hash no longer matches. `render-board.mjs --check` (session start, `pre-commit`, CI) fails and lists every open ticket that references the file through the ledger. Inside a `ticket.mjs` command the same finding is a warning, so a worker can still hand over; but `claim` refuses a ticket that references the changed file.
- The coordinator reads what changed, then runs `node scripts/kanban/ticket.mjs design <path>` (or `design all`). With `team.json` this raises a `design` card, and while it is open the changed file is not an error in the session brief; once the developers passed it, `decision <DEC-ID> --apply` records the new hash. Without `team.json` the command records it at once. Either way, every open ticket that references the file is marked `design.stale`.
- A stale ticket cannot be claimed, reviewed `DONE`, or closed. The coordinator regrooms it against the new version, then clears the mark with `ticket.mjs groom <ID> --design-reviewed "<what changed for this ticket, or why nothing did>"`. The text goes into an `AMEND` entry.

### 10.6. Design check at handover and review
- **Worker.** The `PROGRESS · … · REVIEW` body has a **Design check** section: for each element in `design.refs`, the source file it opened and how the result matches it; or "not applicable" with the `design.na` reason. `ticket.mjs handover --status REVIEW` refuses a body without the section.
- **Coordinator.** The `REVIEW · … · DONE` body, and the body of `close`, has a **Design** line: what it compared with which source, and the result. `ticket.mjs review` and `close` refuse a body without it.
- A mismatch is not accepted in review. It is `REWORK`, or a Proposed ADR and an entry in `decisions_pending`.

---

## 11. Decisions and Story Proof

The developers decide what no agent decides: the answer to a question, an ADR, a changed design source, a tier, and whether a story is accepted. They decide on the web board, by vote. For an agent each of these is one tool call: it asks, or submits, and reads the outcome. It never votes, signs, or handles the proof run itself.

### 11.1. The team
`docs/kanban/team.json` lists the developers who vote. Only the developers edit it; agents never do.

```json
{
  "developers": [
    { "id": "alice", "name": "Alice", "email": "alice@example.com", "key": "ssh-ed25519 AAAA..." },
    { "id": "bob", "name": "Bob", "email": "bob@example.com", "key": "ssh-ed25519 AAAA..." }
  ],
  "product_owner": "alice",
  "vote_deadline_hours": 72,
  "signing": "ssh"
}
```

- `id` names the developer in votes. `email` (or `name`) matches their `git config user.email` (or `user.name`), so the web board knows who votes.
- `key` is the developer's SSH public key. With `"signing": "ssh"` a vote counts only when it is signed by that key (section 11.4). `"signing": "none"` is for a trial: any vote file counts.
- `product_owner` breaks ties (section 11.3). With one developer it is that developer.
- Without `team.json` the board has no votes: the user answers `decisions_pending` as in section 5.4, and the ADR and tier checks of section 11.6 use the user switches, as before 0.11.

### 11.2. Decision cards
A decision card is an entry of `decisions_pending` with a `kind`:

| Kind | Raised with | A passed card, applied, does |
|---|---|---|
| `question` | `kanban_ask`, or `ticket.mjs decision new --question "<text>" --option "<label> :: <analysis>"... --blocks <ID>...` | Records the chosen option (or the answers, for a question without options) in the note of each ticket it blocks. |
| `adr` | `decision new --kind adr --adr <ADR-ID>` | Sets the ADR's status to the first `adr.accepted` word (section 10.4). |
| `design` | `ticket.mjs design <path>`, when the file changed since its hash was recorded | Records the new hash and marks the open tickets that build its elements `design.stale` (section 10.5). |
| `tier` | `decision new --kind tier --ticket <ID> --tier small\|medium\|large\|none`, or `--tiers` for the content of `tiers.json` | Writes the ticket's `tier_override`, or approves that `tiers.json` content. |

- Anyone raises a card: a worker, the coordinator, or a developer. Agents never vote.
- A card has the question, its options with a short analysis of each (cost, risk, what it changes), the tickets it blocks, its voters (every developer, unless `--voter` names some), and a deadline (`vote_deadline_hours` after it was raised). A card of kind `adr`, `design`, or `tier` has the options `accept` and `reject`.
- `ticket.mjs claim` refuses a ticket that a card blocks. A card that blocks a Story or an Epic blocks every ticket under it.
- Once a card passed, the coordinator applies it: `ticket.mjs decision <DEC-ID> --apply` (`kanban_decision` with `apply`). Apply counts the votes again, signatures included, makes the change, writes a `DECISION · … · RESOLVED` entry into the note of each blocked ticket (the outcome, how it passed, the votes, the comments), and moves the card to `decisions_closed`.
- A closed card is not voted again. Changing its outcome is a new card.
- `ticket.mjs decision <DEC-ID>` (`kanban_decision_status`) shows a card: its options, who voted what, and whether it passed.

### 11.3. The rule
- **One voter.** Their vote passes the card.
- **Two or more: consensus.** The card passes when every voter has voted or abstained, at least one chose an option, and everyone who chose chose the same one. A vote can be changed until the card is applied.
- **No consensus by the deadline: majority.** The option with more than half of the votes cast passes. The card records that it passed by majority vote, not by consensus.
- **A tie, or no vote by the deadline: the product owner.** The product owner chooses among the options with the most votes (any option, when nobody voted). The card records that it passed by product owner tie-break.

### 11.4. A vote is the developer's own act
- The developers vote on the web board (`npm run board:web`), which shows each card with its analysis, what it blocks, who voted, the comments, and the deadline. The board server writes the vote to `docs/kanban/votes/<CARD>/<developer>.json` and, with `"signing": "ssh"`, signs it with the developer's key (`ssh-keygen -Y sign`, namespace `scrum-kanban-vote`).
- A vote counts only when its signature verifies against the developer's key in `team.json`. An agent runs with the developer's files and credentials, so for a strong guarantee the key needs a human for each use: a hardware key (`sk-ssh-ed25519`), or an `ssh-agent` that asks before each signature (`ssh-add -c`).
- Agents never write in `docs/kanban/votes/`, `docs/kanban/proof/`, or `team.json`, never run `ssh-keygen -Y sign`, and never call the web board's vote endpoints. In Claude Code a hook denies all of it.
- The vote files are committed with the next change. They are the record of the decision, and the merge check reads them (section 11.6).

### 11.5. Story proof
Every story with a `proof_cmd` carries proof of its acceptance: screenshots and recordings of its UAT scenarios, approved by the developers.

- The coordinator sets it at grooming: `ticket.mjs groom <STORY> --proof-cmd "<command>"`. The command runs the story's scenarios, usually Playwright specs, with a screenshot at each acceptance step, a video, and a trace. It writes its media to `$KANBAN_PROOF_DIR`, and a Playwright JSON report to `$KANBAN_PROOF_DIR/report.json` for one scenario per test.
- When every ticket of the story is closed, the coordinator submits it: `ticket.mjs proof <STORY> --submit` (`kanban_submit_proof`). It returns at once. The run is local in the background, or a CI job (`board.json` `proof.runner` and `proof.ci_cmd`). The result is `docs/kanban/proof/<STORY>.json`: the run, its status, and each scenario with its media and their hashes. Media stay out of git (`.kanban/proof/`, or the CI job's artifacts).
- The developers look at the run on the web board and approve it, or request changes with a comment. Every developer approves (one developer: their approval). One request for changes stops it. Votes on an older run do not count.
- `ticket.mjs proof <STORY>` (`kanban_proof_status`) says where it stands: running, failed, waiting on approval, approved, or changes requested. Run by the coordinator, it turns each request for changes into a task under the story with the comment and the screenshots. The coordinator grooms it; once it is `DONE`, the proof is submitted again.
- **Auto-approve all** is a setting of each developer on the web board, recorded like a vote. With it on, that developer's approval is cast for every run whose scenarios all passed. It never applies to a failed run, and never to a decision card.
- `ticket.mjs close` refuses a story with a `proof_cmd`, or every story when `board.json` `proof.required` is true, until its latest run is approved.

### 11.6. Where the gate is
- **The commit is never blocked by a decision.** The git `pre-commit` check warns when a staged change sets an ADR to accepted, changes a `tier_override` or `tiers.json`, or records a new design hash without a passed card. The commit goes ahead.
- **The writer.** `ticket.mjs` makes these changes only from a passed card (`decision --apply`).
- **The merge.** `node scripts/kanban/precommit-check.mjs --ci <base>` runs on every pull request (the `kanban-board.yml` workflow; any CI). It fails when the change has one of the changes above without a passed card, a card recorded as passed that its signed votes do not pass, or a design file that differs from its recorded hash. Make it a required check, so the pull request cannot merge.

---

## 12. Many Developers

Several developers, each with a coordinator session and workers, share one board. git carries everything; there is no service to run. A board shared by one developer works the same, and a board without shared state works as before.

### 12.1. Merging board files
- `board.json`, `board-archive.json`, and `design.json` merge ticket by ticket (`scripts/kanban/merge-board.mjs`, registered by `.gitattributes` and `node scripts/kanban/git-setup.mjs`). A field one side changed takes that side; a field both sides changed takes the side whose ticket changed later, and the merge says so.
- Handover notes keep both sides' new entries, in time order. `HANDOVERS.md` keeps both sides' lines. `BOARD.md` keeps your side during the merge, and the `post-merge` hook renders it again: commit it.
- Every developer runs `node scripts/kanban/git-setup.mjs` once per clone. git does not take merge drivers from the repository.

### 12.2. Shared state
`ticket.mjs share init` (the coordinator, once per board) turns it on: `board.json` `"shared"` names the branch (default `kanban/state`) and the remote (default `origin`; `--local` for one machine). The branch holds no code: live claims, environment locks, worktrees, the last number used per ID prefix, and the Jira map.

- Every write is a compare-and-swap: fetch the branch, check the rule on its tip, commit on that tip, push without force. A rejected push means someone wrote first; the command starts again.
- New ticket numbers (`create`) and decision numbers (`decision new`) are taken from the shared counter, so two developers never get the same ID.
- The branch must be pushable by every developer, protected against force pushes, and excluded from CI builds (a claim is a push).

### 12.3. Claims and leases
- `claim` records the claim on the shared branch before the board changes: the developer (owner), the agent (assignee), its model and tier, its branch, and its write set (`context.files`).
- `claim` refuses a ticket another developer's agent holds, a ticket whose files overlap the files of another live claim, and more than `wip_per_developer` (default `wip_limit`) claims of one developer, or `wip_team` for the team.
- A claim has a lease (`lease_hours`, default 2). Each `verify` renews it when less than half is left; `renew` (MCP `kanban_renew`) renews it on a long stretch without verify. A handover releases it.
- An expired lease is an orphan: the brief lists it, and `recover` frees it. `recover` refuses a claim whose lease is still live and that belongs to another developer.
- `ticket.mjs team` (MCP `kanban_team`) shows everyone's claims, expired claims, locks, and worktrees. The session brief (`kanban_brief`) shows them too.
- Lease times come from each machine's clock. The lease is long enough that small clock differences do not matter.

### 12.4. Worktrees
- With `"worktrees": true` in `"shared"` (`share init --worktrees`), or `claim --worktree`, a claim makes a git worktree on `feature/<ID>-<slug>` (`fix/` for a bug, `chore/` for a chore), next to the checkout in `<checkout>.worktrees/<ID>`, with the board and scripts as they are in the checkout. The claim is made there.
- The worker runs every command from the worktree and edits only files in it. `context`, `show`, `verify`, `handover`, `review-pack`, `review`, `renew`, `recover`, and a new `claim` of that ticket, run from the main checkout, run in its worktree by themselves.
- The Claude Code hooks check a file against the board of the checkout it is in.
- Once the ticket is `DONE`, the user merges its branch (the merge drivers handle the board files), then the coordinator removes the worktree: `ticket.mjs worktree <ID> --remove`. The branch stays.

### 12.5. Environment locks
- Before an apply, a deploy, or anything else only one ticket may do at a time, the agent takes a lock: `ticket.mjs lock <name> --for <ID>` (MCP `kanban_lock`), and releases it after: `unlock <name>` (`kanban_unlock`).
- A lock has a lease like a claim (`--hours`). Only its owner unlocks it, or someone with `--force` and the owner's agreement.

### 12.6. Jira mirror
- `node scripts/kanban/jira-mirror.mjs` keeps one Jira issue per epic, story, task, bug, and chore: title, type, status, points, parent, owner and agent, and a link to the handover note. It never copies handover text or anything secret.
- It is one way. git is the source of truth; each issue says "edit it in git", and the next run overwrites edits made in Jira.
- CI runs it on pushes to the main branch and to the shared branch, and on a timer, with a bot account's token from CI secrets. Settings: `board.json` `"jira"` (site, project, issue types, the status map, the points field).

---

## 13. Cost

Every model call sends the whole conversation again, so a call's input cost is its context size times the model's price. Cost follows context size and model, not the amount of work. Measured on a long-running project, three quarters of the spend was long coordinator sessions on the large tier carrying 300K tokens or more into every call; the ticket workers did all the tickets for the other quarter.

Two things make a context large: how long a conversation runs, and what goes into it. Code, logs, diffs, and command output are most of it, and the coordinator, on the most expensive tier, is where they cost most. Stopping a session at a size and starting a new one (0.13) bounds the first, but each restart pays again for the system prompt, the brief, and the work of finding the place again, and a worker stopped halfway hands its ticket to a fresh worker that reads it all again. Version 0.14 bounds the size by **compaction** instead (section 13.2), and keeps code out of the coordinator's context by giving the reading to the **scout** and the **validator** (section 13.1).

### 13.1. The lane
| The change | Lane |
|---|---|
| One file, about 30 lines or fewer, no new requirement (a typo, a config value, a one-line fix) | A new, short chat session on a medium-tier model. No ticket. Ended when done. |
| A question about the code from the user | A new chat session on a medium-tier model, with CodeGraph. |
| A question about the code that the coordinator needs (grooming, a decision, a `BLOCKED` ticket) | A **scout**: `Scout <ID>: <question>` or `Scout: <question>`, to `ticket-scout` in Claude Code (a `medium` subagent with the `kanban-scout` server elsewhere). It reads the code in its own context and answers in 60 lines or fewer, with file:line references, never file contents. For grooming it returns the files, symbols, CodeGraph queries, acceptance candidates, the narrowest `verify_cmd`, the risks and questions, and a split when the work is more than 5 points. |
| Checking a `REVIEW` ticket against its acceptance | A **validator** (section 6.3.2). |
| Anything with acceptance criteria, more than one file, or a design or mockup behind it | A ticket. |

A ticket has a fixed cost: grooming and review on the coordinator. Below that size a chat is cheaper; above it the ticket is.

The coordinator coordinates: it reads the board, the notes, the docs, and the short answers of its subagents. Code, logs, and command output it reads stay in its context and are paid again, at the `large` price, on every later call. `board.json` `cost.coordinator_reads` (default 40,000 tokens) is how much of that it may read between two compactions. In Claude Code the context hook counts it (Read of a file outside `docs/` and not Markdown, Grep, Glob, shell commands other than `ticket.mjs` and git bookkeeping, web tools, CodeGraph), says so once at `warn_at`, and past the limit denies more reading with the way to dispatch it instead. The limit does not apply while the coordinator runs a ticket itself (a 1 point chore, or `KANBAN_INLINE`).

### 13.2. The context budget
- `board.json` `"cost"`: `coordinator_context` (default 200,000 tokens) and `worker_context`, one per tier (default `small` 100,000, `medium` 200,000, `large` 200,000), are the budgets; validators and scouts take the budget of their tier. `warn_at` (default 0.8) is where the agent is told to put its state on the board; `hard_at` (default 1.5) is the hard line. A fresh session already reads 60K to 90K tokens before any work.
- **At the budget the conversation is compacted, and the agent goes on.** In Claude Code, `node scripts/kanban/mcp-setup.mjs` writes `autoCompactWindow` (Claude Code 2.1.296 or later) from these numbers: the coordinator's into `.claude/settings.json`, each agent's into its agent file. Claude Code allows no window below 100,000 tokens. Other tools: set their own compaction limit to the same number ([providers.md](providers.md)).
- At the warning line, once per compaction:
  - **The coordinator** brings the `STATE` block of each open story up to date and records decisions in their notes, finishes the current step, and goes on. It does not wrap up or end the session.
  - **A worker** writes a `CHECKPOINT` (section 6.5 step 6) and goes on; after the compaction it calls `kanban_context` and continues from the checkpoint. It does not hand over `PAUSED` for the budget.
  - **A validator** or **a scout** records its validation or returns its answer soon.
- Before a compaction, the hook tells the summary what to keep (every ID in play with its status, decisions and why, what is done and open, the next step, files changed, failed commands, questions for the user) and what to drop (file contents, diffs, logs, command output: the board and git hold them). After it, the session start hook puts the active tickets (`IN_PROGRESS`, `REVIEW`, `BLOCKED`) and the `STATE` blocks of their stories and epics back into the context.
- **The hard line.** A call that reads `hard_at` times the budget means no compaction ran (auto-compact is off, or Claude Code is older). Then the hook does what 0.13 did at the cap: it denies every tool that makes the context grow and allows the wrap-up. The coordinator records what is open in the `STATE` block and asks the user to run `/compact` or start a new session; a worker hands over `PAUSED` (or `REVIEW`); a validator records a `FAIL` with what it could not check; a scout answers with what it has.
- One session may now carry a whole story: the `STATE` blocks and the checkpoints keep the record, and the compaction keeps the context small. Still start a new session from `kanban_brief` for a new story, or when the user changes the subject.
- The user lifts the hook for one session with `KANBAN_CONTEXT_CAP=off`; agents never set it. Other tools follow the rule from the skills.

### 13.3. Keeping calls small
- The coordinator session starts from `kanban_brief`, never from a long conversation.
- The coordinator does not implement (except 1 point chores), run builds, or read logs and code at length (section 13.1). It grooms from a scout's report and its own CodeGraph calls, and writes what it found into the ticket, so the worker starts from a small context pack instead of exploring again.
- A worker runs one ticket, on its tier, from `kanban_context` with the default budget, reads `verify` failures, not whole logs, and keeps its place in `CHECKPOINT` entries.
- Review starts from the validator's `VALIDATION` entry and `kanban_review_pack`; with a `PASS` the coordinator does not read the diff.
- What later work needs goes into the handover, a checkpoint, the `STATE` block, or a finding, never only into a conversation, so a compaction loses nothing.

### 13.4. Measuring
`ticket.mjs cost` (MCP `kanban_cost`) reads Claude Code's transcripts of the project and reports, for the last 14 days (`--days`): the coordinator sessions, worker runs, validator runs, scout runs, and other subagents, each with their cost, context per call, budget, compactions, and the calls above the budget and their cost; what the tools put into the coordinator's context (Read, shell, Grep and Glob, CodeGraph, web, the board tools, subagent reports); cost per done ticket; the tickets that took more than one worker run; the most expensive sessions and tickets; and how much a session reads before any work. The session start shows the previous session's cost. Prices are list prices, with the 1 hour cache write at twice the input price and Haiku 5.5 above 100K tokens at its long-context price; `board.json` `cost.prices` adds or overrides them (models from other providers or gateways have none by default).
