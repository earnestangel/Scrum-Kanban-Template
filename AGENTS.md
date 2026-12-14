<!-- scrum-kanban:start -->
## Scrum Kanban Governance & Standing Operating Rules
Every agent and subagent follows the **Scrum Kanban Protocol**, [docs/kanban/protocol.md](docs/kanban/protocol.md). The procedures are skills that load when needed: **kanban-coordinator** (session start, grooming, dispatch, review, closing) and **kanban-worker** (one ticket). Read one protocol section at a time with the `kanban_protocol` tool, or in the file.

### 1.1. Agent Invariants
Hard lines for every agent, on every provider (protocol section 1.3).

**Every agent MUST NOT:**
- Start a ticket that is not a groomed `TODO` with every `requires` ticket `DONE`, or one that `claim` refuses.
- Let more than `wip_limit` tickets be `IN_PROGRESS` (`board.json`, set by the user).
- Read code, edit files, or run commands for a ticket before claiming it.
- Edit `board.json`, `board-archive.json`, `design.json`, `BOARD.md`, or a handover note by hand, or delete handover entries. Every board change goes through the `kanban` MCP tools or `node scripts/kanban/ticket.mjs`, which stamp the time, agent, role, model, and tier (protocol section 6.1). No agent passes or writes a time.
- Weaken, skip, or delete tests to make `verify_cmd` pass.
- Search code before running the ticket's `context.codegraph_queries`, when `.codegraph/` exists.
- Commit, push, or open PRs without the user's confirmation. Workers never do.
- Execute a ticket on a model tier other than the ticket's `model`, unless the user approved it for that ticket.
- Pick a tier by judgment. The standing rule decides: Story or Epic `large`, 1 pt `small`, every other ticket `medium` (protocol section 1.2). A `tier_override` or a `docs/kanban/tiers.json` change comes only from a tier card the developers passed.
- Groom, review, or update the board as coordinator on a model not listed for `large` in `docs/kanban/tiers.json`.
- Pass a `--model` other than the model it really runs on, or set the user switches `KANBAN_INLINE`, `KANBAN_ALLOW_TIER_EDIT`, `KANBAN_ALLOW_MANUAL_EDIT`, `KANBAN_ALLOW_ADR_ACCEPT`, `KANBAN_DELEGATE`, `KANBAN_CONTEXT_CAP`.
- Set the status or points of an epic, or of a story that has children. They follow the children (protocol section 4.1).
- Build something other than the design, or leave part of it out, without an accepted ADR. Only the developers accept an ADR, by vote (protocol sections 10.4, 11). A gap in the ticket or the design is a question for them (`kanban_ask`), never a choice.
- Vote, sign a vote, or write in `docs/kanban/votes/`, `docs/kanban/proof/`, or `docs/kanban/team.json`. Only the developers vote, on the web board (protocol section 11.4).
- Lose work to a compaction (`board.json` `cost`, protocol section 13.2). Near the context budget, put what must survive on the board (the coordinator: the `STATE` block; a worker: `kanban_checkpoint`) and go on after the compaction. Wrap up (the coordinator) or hand over `PAUSED` (a worker) only when the hook stops the tools because no compaction ran.
- Write a `VALIDATION` entry unless you are that ticket's validator, or change a file as a validator or a scout (protocol section 6.3.2).
- Keep a project fact only in a provider's private memory. Project facts go into the findings folder, indexed in `docs/kanban/KNOWLEDGE.md` (`kanban_finding`). Provider memory holds the user's preferences only (protocol section 6.7).

**The coordinator MUST NOT** execute a ticket itself (exception: a 1 point mechanical chore, recorded with claim and handover), edit files outside `docs/kanban/` and the `coordinator_paths` globs while a ticket is `IN_PROGRESS`, or read code, logs, or command output at length: a scout reads for it, a validator checks the work (protocol section 13.1).

**The coordinator MUST** keep `BOARD.md` rendered, groom before `TODO`, reconcile orphaned claims at session start, resolve or escalate every `BLOCKED` ticket, have a validator check every `REVIEW` ticket that `board.json` `review` requires (default: 2 points or more), check the Definition of Done before `DONE`, keep every open epic and story `STATE` true, raise what waits on the developers as a decision card (`kanban_ask`) and apply the cards they passed, submit a story's proof once its tickets are done, check tickets against the design sources at grooming and review, and stop and ask the user when an Epic or Story completes.

### 1.2. Roles and tools
The workflow is provider-agnostic: Claude Code, Codex, Gemini CLI, opencode, and any agent that reads `AGENTS.md` run the same steps.

- **Coordinator** (main session, a `large` model): the `kanban` MCP server, skill **kanban-coordinator**.
- **Worker** (one ticket, a model listed for the ticket's tier, the main checkout, or the worktree its claim made): skill **kanban-worker**.
  - Claude Code: Agent tool, `subagent_type: "ticket-worker-<tier>"`. The agent carries its own `kanban-worker` server with its model fixed (`node scripts/kanban/mcp-setup.mjs` writes it). A hook denies other dispatches.
  - Other tools: a subagent or headless run on a model listed for the tier, with the `kanban-worker-<tier>` server ([docs/kanban/providers.md](docs/kanban/providers.md)).
  - No way to run the tier: stop and ask the user. Run it inline only when the user sets `KANBAN_INLINE=<ID>`.
- **Validator** (one `REVIEW` ticket, `medium` or the ticket's tier when higher, read only): prompt `Validate <ID>.`, skill **kanban-validator**. Claude Code: `subagent_type: "ticket-validator-<tier>"`; other tools: the `kanban-validator-<tier>` server.
- **Scout** (one question about the code for the coordinator, `medium`, read only): prompt `Scout <ID>: <question>` or `Scout: <question>`, skill **kanban-validator**. Claude Code: `subagent_type: "ticket-scout"`; other tools: the `kanban-scout` server.
- Without MCP, the same commands are `node scripts/kanban/ticket.mjs <command> --terse` (run it without arguments for the list).

### 1.3. WIP, escalation, session start
- Several developers share the board through the `kanban/state` branch when `board.json` has `shared` (protocol section 12): claims, leases, locks, IDs. `kanban_team` shows the others' work; take `kanban_lock` before an apply or a deploy.
- To start a ticket while `wip_limit` tickets are active: **stop and ask the user** whether to `PAUSE` or `ABANDON` one. Parallel tickets need disjoint files.
- A worker that cannot go on hands over `BLOCKED` with the reason and stops. The coordinator resolves it or asks the user.
- **The lane** (protocol section 13.1): a one-file change of about 30 lines, or the user's question about the code, is a new short chat on a medium-tier model; anything with acceptance criteria is a ticket. The coordinator does not implement, run builds, or read logs at length; its own questions about the code go to a scout.
- Every session starts with `kanban_brief` (`node scripts/kanban/render-board.mjs --check`). Tell the user what waits on them before new work (protocol sections 5.3, 5.4).

### 1.4. Definitions (protocol section 3)
- **Groomed** (`TODO`): Fibonacci points, `model`, `context`, `acceptance`, `verify_cmd`, a `GROOMING` entry, and a design link once the board declares design sources.
- **Review**: `verify` passed since the claim, every acceptance item met with evidence, every `FLAG` addressed, choices made listed, a **Design check** with design sources.
- **Done**: `verify` rerun after the handover and acceptance checked against the diff, by the validator (a `VALIDATION · PASS` entry, required from 2 points by default) or by the coordinator, and the coordinator wrote the review (`REWORK` needs a reason). A story or epic closes with `close` and a **Knowledge** line; a story with a `proof_cmd`, once the developers approved its proof run (protocol section 11.5).

### 1.5. Board files
- `docs/kanban/board.json` is the only source of truth; `BOARD.md` is generated. Notes in `docs/kanban/handovers/` are append-only, except the `STATE` block of epics and stories.
- Branches `feature/|fix/|chore/<TICKET-ID>-<slug>`, PRs target `develop`.
- Reference: `docs/kanban/providers.md` (tools, models, switches), `docs/kanban/tiers.json` (user-owned), `docs/kanban/team.json` (the developers who vote), `docs/kanban/KNOWLEDGE.md` (findings), `docs/kanban/design.json` (design ledger), [README](https://github.com/earnestangel/Scrum-Kanban-Template#readme).

<!-- scrum-kanban:end -->

<!-- CODEGRAPH_START -->
## 3. CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. Pass `projectPath` = repository root. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.
- On a ticket, run **all** of its `context.codegraph_queries` before any other code search. This applies on every provider. Use Grep/Glob/shell search on code only when CodeGraph returns nothing. In Claude Code, a hook also denies the first code search per agent until CodeGraph is used, as a safety net.
- Text that is not code (Markdown, ADRs, handover notes, JSON, YAML, anything under `docs/`) is read directly. CodeGraph indexes symbols; it does not help there, and the hook does not fire on it.
- Before Edit, Read only the needed line range (`offset`/`limit`), not the whole file.
- The index re-syncs on save while a daemon runs; hooks sync at session start and after git checkout/merge/rebase. If results look stale, run `codegraph sync` and retry.

If there is no `.codegraph/` directory, skip CodeGraph entirely — indexing is the user's decision.
<!-- CODEGRAPH_END -->
