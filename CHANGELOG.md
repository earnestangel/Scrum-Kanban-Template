# Changelog

Upgrade steps for each version: [docs/upgrade.md](docs/upgrade.md).

## 0.14.0

Compaction instead of wrap-up, and code out of the coordinator. In 0.13 every session that reached the cap stopped, wrote its state, and a new session read it all back: on the project that measured it, about a third of each capped session was start-up and wrap-up, workers handed over `PAUSED` halfway and the next run worked the ticket out again, and the cost per done ticket did not fall. The cap was the right size; stopping at it was the wrong move. 0.14 keeps the budget and lets the tool compact the conversation there, with the board as the memory that survives. The other half of the cost was what filled the coordinator: about 59% of its context was code, logs, and command output from reviews and grooming. Two read-only roles now do that reading on a cheaper tier and answer in a few lines. Details: [docs/cost.md](docs/cost.md); rules: protocol sections 6.3.2, 6.5, 13.

### Added

- **Compaction at the budget** (Claude Code 2.1.296 or later): `mcp-setup.mjs` writes `autoCompactWindow` from `board.json` `cost`, the coordinator's into `.claude/settings.json` and each subagent's into its agent file. `--check` and `doctor` report files that no longer match the budgets.
- **Budgets per tier:** `cost.worker_context` is `{ small: 100000, medium: 200000, large: 200000 }` (a single number still applies to every tier). The `small` budget keeps Haiku 5.5 below its 100K price step. `cost.hard_at` (1.5) and `cost.coordinator_reads` (40000) are new.
- **The context hook** (`context-cap.mjs`, now also `PreCompact` and `PostToolUse`): at `warn_at` it says once per compaction what to put on the board first (the coordinator: `STATE` blocks; a worker: a checkpoint) and to go on. Before a compaction it tells the summary what to keep (ticket, acceptance, decisions, open questions, the last verify) and what to drop (file contents, logs, command output). At `hard_at` times the budget (no compaction ran) it stops the tools that grow the context, as 0.13 did at the cap.
- **The reading limit:** the hook counts the code, logs, and command output the main session reads; past `cost.coordinator_reads` tokens between two compactions it denies more reading and names the scout or validator to dispatch.
- **After a compaction**, `SessionStart` (source `compact`) prints the active tickets and the `STATE` blocks of their stories and epics.
- **Checkpoints:** `ticket.mjs checkpoint <ID> --worker <name> --json -` and `kanban_checkpoint` record a `CHECKPOINT` entry (`done`, `left`, `next`, `files`, the last verify) on an `IN_PROGRESS` ticket. The context pack shows only the last one. A worker checkpoints at the warning and goes on after the compaction, instead of handing over `PAUSED`.
- **The validator** (`ticket-validator-medium`, `ticket-validator-large`, the `kanban-validator-<tier>` servers): read only, dispatched with `Validate <ID>.` for a ticket in `REVIEW`. It reruns verify, checks each acceptance item against the diff with its own evidence, the design, the scope, the flags, and that no test was weakened, then records `ticket.mjs validation <ID> --outcome PASS|FAIL` (`kanban_validation`): one verdict per acceptance item, findings with file:line on a `FAIL`. It answers the coordinator in one line. Its tier is `medium`, or the ticket's when higher.
- **The review gate:** `board.json` `"review": { "validator": "required", "validator_min_points": 2 }`. `review --outcome DONE` refuses a ticket of 2 points or more without a `VALIDATION · PASS` after its last handover. `optional` lets the review pack offer one; `off` keeps the 0.13 review. The review pack shows the validation.
- **The scout** (`ticket-scout`, the `kanban-scout` server): read only, medium tier, dispatched with `Scout <ID>: <question>` while grooming; answers in at most 60 lines.
- **The skill `kanban-validator`** (validator and scout), installed with the others.
- **The cost report** splits subagents into workers, validators, scouts, and other subagents, counts compactions, and shows what filled the coordinator's context by kind of tool.

### Changed

- The worker no longer hands over `PAUSED` at the budget; it checkpoints and continues. `PAUSED` is for when the hook stops its tools at the hard line.
- The coordinator does not read code at length: grooming questions go to a scout, review reading to a validator (`AGENTS.md`, protocol 1.3, 13.1). With a `PASS` it decides from the review pack without reading the diff again.
- One coordinator session may carry a whole story; a new session is for a new story, not for a full context.
- The installer migrates `board.json` before `mcp-setup.mjs`, so the agent files take the migrated budgets.
- `KANBAN_CONTEXT_CAP=off` now turns off the warning, the summary instructions, the hard line, and the reading limit. Compaction itself still runs.
- Protocol: `CHECKPOINT` and `VALIDATION` entry types (eight in all), the validator in the Definition of Done (3.3) and the review (6.3.2), section 13 rewritten around the budget.

### Breaking

- **The review gate is on by default.** Tickets in `REVIEW` at upgrade time need a validation before `DONE`, or set `review.validator` to `optional`.
- **`ticket.mjs cost --json`:** `over_cap_calls`, `over_cap_cost` are now `over_budget_calls`, `over_budget_cost`; `cap` (a number) is now `budgets` (a list); `workers` counts ticket workers only.
- **`validator` is a role** in `last_actor.role` and the `ROLES` list; tools that read it should expect it.
- **Claude Code 2.1.296 or later** for `autoCompactWindow`. On older versions sessions grow until the hard line stops them.
- A `worker_context` of 200000 (the 0.13 default) is migrated to the per-tier object; another number is kept and applies to every tier.

## 0.13.0

Cost controls. Measured on a long-running project, three quarters of the AI spend was long coordinator sessions carrying 300K tokens or more into every call; the ticket workers did every ticket for the rest. Cost follows context size, not work. This release caps it, measures it, and says which work is a ticket and which a short chat. Details: [docs/cost.md](docs/cost.md); rules: protocol section 13.

### Added

- **The context cap** (`scripts/hooks/context-cap.mjs`, Claude Code, `PreToolUse` and `UserPromptSubmit`): reads the size of the agent's last model call from its transcript. At 80% of the cap it tells the agent once to finish its step; at the cap it denies every tool that makes the context grow and leaves the wrap-up. The coordinator then writes what is open into the `STATE` block and the next session starts from the brief; a worker hands over `PAUSED` for a fresh one. `board.json` `"cost"`: `coordinator_context` and `worker_context` (default 200,000 tokens each), `warn_at` (0.8). The user turns it off for one session with `KANBAN_CONTEXT_CAP=off`.
- **The cost report:** `ticket.mjs cost [--days] [--top] [--json]` and the MCP tool `kanban_cost`, from Claude Code's transcripts: coordinator sessions and workers with cost and context per call, the calls above the cap, cost per done ticket, the most expensive sessions and tickets, and what a session reads before any work. List prices built in; `cost.prices` adds models from gateways or other providers. `scripts/kanban/cost-lib.mjs`.
- **The previous session's cost** at session start.
- **The lane rule** (protocol 13.1, `AGENTS.md`, the coordinator skill): a one-file change of about 30 lines, or a question, is a new short chat on a medium-tier model; anything with acceptance criteria is a ticket; the coordinator does not implement, run builds, or read logs at length.

## 0.12.0

Many developers on one board. Several developers, each with their own coordinator session and agents, share one board, with nothing but git. Board files merge by ticket; claims, leases, IDs, and environment locks are agreed on a shared state branch; a claim can get its own git worktree; and a one-way mirror keeps Jira up to date. Setup: [docs/team.md](docs/team.md) and [docs/jira-mirror.md](docs/jira-mirror.md); rules: protocol section 12.

### Added: merging board files

- `scripts/kanban/merge-board.mjs`: git merge drivers. `board.json`, `board-archive.json`, and `design.json` merge ticket by ticket and field by field (both sides changed a field: the later change wins, and the merge says which). Handover notes keep both sides' new entries in time order; `HANDOVERS.md` keeps both sides' lines; `BOARD.md` is rendered again by the `post-merge` hook. A merged board counts as a script write, so the `pre-commit` check accepts it.
- `scripts/kanban/git-setup.mjs` registers the drivers (and `core.hooksPath`) in a clone. The installer runs it and adds the `.gitattributes` lines; every other developer runs it once per clone; `doctor` checks it.

### Added: shared state (`ticket.mjs share init`)

- `scripts/kanban/state-lib.mjs`: a compare-and-swap store on the `kanban/state` branch (git plumbing; the working tree is never touched; a rejected push starts again).
- `claim` records the claim there first, with its developer, agent, model, tier, branch, and write set. It refuses a ticket another developer holds, files that overlap another live claim, and more than `wip_per_developer` or `wip_team` claims.
- Leases: `verify` renews a claim, `renew <ID>` too; a handover releases it; an expired claim shows in the brief and `recover` frees it. `recover` refuses a live claim of another developer.
- `create` and `decision new` take their numbers from a shared counter, so IDs never collide.
- Environment locks: `lock <name> --for <ID>` and `unlock <name>`, with a lease.
- `ticket.mjs team`, and the session brief, show everyone's claims, expired claims, locks, and worktrees.

### Added: worktrees

- `share init --worktrees`, or `claim --worktree`: the claim makes a git worktree on `feature/<ID>-<slug>` with the board as it is now, and claims there. Later commands on the ticket run in the worktree by themselves. `worktree <ID> --remove` removes it once its branch is merged.

### Added: Jira mirror

- `scripts/kanban/jira-mirror.mjs`: one issue per epic, story, task, bug, and chore, with title, type, status (through the workflow's transitions), points, parent, owner and agent, and a link to the handover note. One way: each issue says to edit it in git. Jira Cloud and Data Center; a bot account's token from CI secrets; only what changed since the last run is sent.

### Added: MCP tools

- `kanban_renew` (worker), `kanban_team`, `kanban_lock`, `kanban_unlock` (worker and coordinator). `kanban_brief` fetches the shared state first.

### Fixed

- The Claude Code hooks read the board of the checkout a tool call works in (the file's, or the folder a command `cd`s into), not always the session's project folder. In a worktree they used to check the main checkout's board.
- `.claude/settings.json` allows the 0.11 tools (`kanban_ask`, `kanban_decision_status`, `kanban_submit_proof`, `kanban_proof_status`) without a prompt.

## 0.11.0

Decision votes and story proof. The git hooks no longer block a commit on the user's decisions. The developers decide by vote on decision cards on the web board, and each story can carry screenshots and Playwright recordings of its UAT scenarios that the developers approve. For an agent each of these is one tool call. Setup and details: [docs/voting-and-proof.md](docs/voting-and-proof.md); rules: protocol section 11.

### Breaking changes

- **With `docs/kanban/team.json` (created by `upgrade`), decisions are voted, not resolved.** `decision <DEC-ID> --resolve` is refused; the developers vote on the web board and the coordinator runs `decision <DEC-ID> --apply`. A board without `team.json` keeps the 0.10 behavior.
- **The `pre-commit` check no longer blocks a commit that accepts an ADR or changes a tier** when `team.json` exists. It warns. The merge check in CI (`precommit-check.mjs --ci <base>`) fails the pull request instead, unless a passed card covers the change. `KANBAN_ALLOW_TIER_EDIT` and `KANBAN_ALLOW_ADR_ACCEPT` apply only to boards without `team.json`. `KANBAN_ALLOW_MANUAL_EDIT` is unchanged.
- **A changed design source opens a card.** With `team.json`, `ticket.mjs design <path>` raises a `design` card instead of recording the new hash; `decision --apply` records it once the developers passed it. While the card is open, the session brief reports the change instead of failing.
- **`decision new` is open to workers** (it was coordinator-only), so a worker can ask the developers directly.

### Added: decision cards and votes

- `docs/kanban/team.json`: the developers, the product owner, the vote deadline, and whether votes are signed. `init` and `upgrade` create it from git config (with your SSH signing key when git signs with SSH); then the team owns it.
- Card kinds: `question` (options, each with the asker's analysis), `adr`, `design`, and `tier` (a ticket's override, or the content of `tiers.json`). `decision --apply` is now the only way the board accepts an ADR, takes a changed design source, or writes a `tier_override`.
- The rule: one developer's vote passes; two or more need consensus; after the deadline, majority of the votes cast; a tie goes to the product owner. Closed cards are kept in `board.json` `decisions_closed` with the outcome and how it passed.
- Signed votes: the web board writes `docs/kanban/votes/<CARD>/<developer>.json` and signs it with the developer's SSH key (`ssh-keygen -Y sign`). A vote counts only when the signature verifies against `team.json`. A hardware key or a confirming `ssh-agent` keeps agents from voting.
- The web board (`npm run board:web`) has a Decisions panel: each card's question, options and analysis, what it blocks, votes, comments, deadline, vote and abstain buttons, and the product owner's tie-break. Voting needs the token in the address the server prints. Start it with `--as=<id>`, `--key=<file>`, or `--read-only`.
- The merge check: `node scripts/kanban/precommit-check.mjs --ci <base>`, in `.github/workflows/kanban-board.yml` on every pull request (Jenkins: [docs/voting-and-proof.md](docs/voting-and-proof.md)).

### Added: story proof

- `groom <STORY> --proof-cmd "<command>"`: the command that runs the story's UAT scenarios into `$KANBAN_PROOF_DIR`. With Playwright's JSON reporter, each test is a scenario with its screenshots, video, and trace.
- `proof <STORY> --submit` runs it in the background, or starts a CI job (`board.json` `proof.runner` and `proof.ci_cmd`). The result is `docs/kanban/proof/<STORY>.json`; the media stay in `.kanban/proof/` or the CI artifacts. `scripts/kanban/proof.mjs` is the runner.
- The developers approve the run on the web board, or request changes with a comment. `proof <STORY>` (coordinator) turns each request into a task under the story. Auto-approve all: a developer's setting that approves every run whose scenarios all passed; never a failed run, never a decision card.
- `close` refuses a story with a `proof_cmd` (every story with `proof.required`) until its latest run is approved.

### Added: MCP tools

- `kanban_ask` (worker and coordinator): a question card with options and an analysis of each.
- `kanban_decision_status` (worker and coordinator): a card's options, votes, and outcome.
- `kanban_submit_proof` and `kanban_proof_status` (coordinator).
- `kanban_decision` gains `apply`, and `new` for `adr`, `design`, and `tier` cards.

### Changed

- The delegation hook denies agents writes to `docs/kanban/votes/`, `docs/kanban/proof/`, and `team.json`, `ssh-keygen -Y sign`, and calls to the web board's vote endpoints. Workers may run `decision new`, `decision <DEC-ID>`, and `proof <STORY>` without flags.
- The session brief lists each open card with its tally, the cards that passed and wait to be applied, and story proof that waits on approval or on the coordinator.
- `doctor` checks `team.json`, whether votes are signed, and `ssh-keygen`.

## 0.10.1

Fixes found while upgrading a long-running project from 0.9.0 to 0.10.0.

- **`upgrade` keeps the project's own sections inside the `AGENTS.md` block.** 0.10.0 replaced the whole block, so sections a project had written inside it were lost (for example its own rules numbered 1.8 and 1.9, or a subsection of the documentation catalog). The installer now knows every heading the template's block has had. It moves any other section below the block unchanged, and says so. Edits to the template's own sections inside the block are still replaced; `git diff AGENTS.md` shows them.
- **The `pre-commit` check no longer reports a tier change when `archive` moves a ticket that has a `tier_override`.** It compared overrides in `board.json` only, and the moved record leaves only a stub there. It now compares the board and `board-archive.json` together. Removing or changing an override is still refused without `KANBAN_ALLOW_TIER_EDIT=1`.

## 0.10.0

Token cost and AI tools. Agents spent most of their context on the process, not on the code. A worker loaded about 80 to 130 KB before it read a line of code: the `AGENTS.md` block, a context pack of up to 60 KB, `protocol.md` read whole for one rule, the `ticket.mjs` usage, the note template, and long `verify_cmd` logs, read once by the worker and again by the reviewer. The board commands are now an MCP server, and the procedures are skills that load only when needed. Each output says what the agent needs and no more. Details: [docs/mcp.md](docs/mcp.md).

### Breaking changes

- **`review --outcome REWORK` needs `--reason`**: `acceptance`, `design`, `tests`, `scope`, `quality`, or `other`. It is stored in the new ticket field `rework_reasons`, and `ticket.mjs stats` counts the reasons.
- **The `AGENTS.md` block is half as long.** The invariants stay. Grooming, dispatch, review, and the worker procedure moved to the skills `kanban-coordinator` and `kanban-worker`. If your own text pointed at a section of the old block, point it at `docs/kanban/protocol.md` instead.
- **After a `ticket.mjs` write, the decisions that wait on the user are one count line**, not the list. `render-board.mjs --check` (the session brief) still prints the list.

### Added: MCP server and setup

- `scripts/kanban/mcp-server.mjs`: the board commands as MCP tools, over stdio, with no dependencies. With `--role coordinator` it serves brief, create, groom, edit, status, note, state, review pack, review, close, archive, decision, and stats. With `--role worker` it serves context, claim, verify, handover, flag, and finding. Both roles serve show and protocol. Each tool runs `ticket.mjs --terse`, so every rule still holds. The model comes from the server entry (`KANBAN_MODEL`), and a worker entry serves one tier (`KANBAN_TIER`), so an agent never passes a model and cannot claim another tier. The server also exposes protocol sections as resources (`kanban://protocol/<section>`) and logs each call's size in `.kanban/usage.jsonl`.
- `scripts/kanban/mcp-setup.mjs`: one command writes the entries for Claude Code (`.mcp.json`), Codex (`.codex/config.toml`), Gemini CLI (`.gemini/settings.json`), opencode (`opencode.jsonc`), and VS Code (`.vscode/mcp.json`). It writes a coordinator entry and a worker entry per tier. Claude Code works with its aliases. For other tools, set a model per tier with `--provider <tool> --large/--medium/--small <model>`; each model is checked against `tiers.json`. `init` and `upgrade` run it, `doctor` checks it, and `--no-mcp` skips it.
- Claude Code workers per tier: `.claude/agents/ticket-worker-<tier>.md`. Each carries its own `kanban-worker` server with its model fixed, and cannot call the coordinator's tools. The `PreToolUse` hook accepts these agents only for their own tier. It denies coordinator tools to subagents and to a main session that is not on the large tier, and denies worker tools to the main session.
- Skills: `kanban-coordinator` and `kanban-worker` (`SKILL.md`), installed to `.claude/skills/` and `.agents/skills/`.

### Added: board commands

- `ticket.mjs verify <ID>` runs `verify_cmd`, keeps the full log in `.kanban/logs/`, records the result, and prints PASS, or FAIL with the failing lines and the last lines of output.
- `ticket.mjs handover <ID> --json -` takes the handover as fields: `summary`, `files_changed`, `acceptance` (one `{ met, evidence }` per item), `choices_made`, `questions`, `flags_addressed`, `design_check`, and `notes`. The script writes the entry the same way for every agent. `REVIEW` is refused without every item met with evidence, a verify PASS recorded since the claim, and `choices_made` (`[]` for none).
- `ticket.mjs review-pack <ID> [--base <ref>]` gives the reviewer everything in one output: acceptance, the handover, the last verify, the files changed (marking those outside `context.files`), open flags, and design.
- `ticket.mjs context <ID> --budget <tokens>` keeps only the findings for the ticket's files, and gives the **Summary** of a required ticket's structured handover.
- `ticket.mjs finding ... --paths <glob>` records which files a finding applies to.
- `--terse` on every command prints the result line and only what needs attention.
- `ticket.mjs archive all` archives every closed ticket that can go, and names the `DONE` stories that still need a Digest.
- `ticket.mjs decision <DEC-ID> --blocks <ID>...` changes which tickets a decision blocks.
- `ticket.mjs create --order <n>`.
- `groom` warns about acceptance that postpones work ("later", "for now", "placeholder", ...) without naming the ticket or ADR that owns it.
- `claim` and the dispatch hook honour `wip_limit` above 1. Tickets in progress at the same time must have disjoint files (protocol 5.1). `wip_limit` stays 1 by default, and only the user changes it.

### Upgrade

Run `upgrade`, then `doctor`. For Codex, Gemini CLI, opencode, or VS Code, run `node scripts/kanban/mcp-setup.mjs --provider <tool> --large <model> --medium <model> --small <model>`. Add `--reason` to any script of yours that sends tickets to REWORK. Details: [docs/upgrade.md](docs/upgrade.md#0100).

## 0.9.0

Context transfer over a long project. A review of a project that ran this template for six weeks (340 tickets, 317 handover notes) found that ticket-to-ticket handover worked, and long-horizon context did not: design drift went unnoticed, append-only notes went stale, the board grew to 925 KB, project facts sat in one tool's memory, nothing could be measured, and epic status was wrong. Every fix below is a field or a command that `render-board.mjs` or `ticket.mjs` rejects when it is missing.

### Breaking changes

- **Epic and story status and points are derived.** An epic with children, and a story with children, gets its points (the sum of its children) and its status from the children on every `ticket.mjs` write. `render-board.mjs` rejects a board where they differ. `groom --points`, `edit --set points=`, and `status --to BACKLOG|TODO` refuse a container. The old warning "story is N pts but its tasks add up to M" is gone, and a story's points no longer have to be a Fibonacci number. The migration derives both and keeps the old number as `estimate`.
- **A story with children is closed with `close`, not claimed and reviewed.** `claim` and `review` refuse it. When every child is closed it shows `REVIEW`; the coordinator runs `ticket.mjs close <ID>`. `status <EPIC> --to DONE` is replaced by `close <EPIC>`.
- **A ticket cannot be claimed while its story or epic has no `STATE` block.** After the upgrade the coordinator writes one for each open epic and story (`ticket.mjs state`).
- **A story's closing entry needs a `Knowledge:` line**, and a story under an epic closes only after the epic's `STATE` block was refreshed since the previous story closed.
- **`claim` respects `order`.** When a ticket with a lower `order` can start, `claim` refuses the other one unless `--out-of-order "<reason>"` is given. Boards without `order` values are not affected.
- **The `UserPromptSubmit` hook is removed** (`scripts/hooks/prompt-context.mjs`). `upgrade` deletes it and its settings entry.
- **Template-owned hooks in `.claude/settings.json` are replaced on upgrade**, not only added. If you changed the matcher of a hook that runs `scripts/hooks/*.mjs`, the change is lost; your own hooks are kept.
- **The git `pre-commit` hook runs on every commit** of a repository with a board, not only when `docs/kanban/` is staged, and it rejects a staged change that accepts an ADR unless the user sets `KANBAN_ALLOW_ADR_ACCEPT=1`.
- **Every finding needs a line in `docs/kanban/KNOWLEDGE.md`.** `render-board.mjs` rejects a file in the findings folder (`knowledge.dir`, default `docs/findings`) without one. The migration writes the lines for existing files.
- `BOARD.md` has new sections and lists only the newest 30 `DONE` tickets. The `SessionStart` hook no longer waits for the CodeGraph sync.

### Added: design anchor (off until a source is declared)

- `design_sources` in `board.json`: design files in the repository with a recorded sha256 (`ticket.mjs design <path>`). A missing file is an error.
- `docs/kanban/design.json`, the design ledger: one row per design element, `planned`, `built`, `deferred`, or `deviated` (`ticket.mjs element`). A row with no ticket and no accepted ADR is an error. `BOARD.md` shows the coverage.
- Ticket field `design.refs` or `design.na` with a reason, part of the Definition of Groomed. Ticket field `adrs`.
- Deviation gate: `deferred` and `deviated` need an ADR whose status is accepted. `claim` refuses a ticket that depends on an ADR that is not accepted. Only the user accepts an ADR; the `pre-commit` check enforces it. ADR folder and status-line format are set in `board.json` (`adr.dir`, `adr.status_pattern`, `adr.accepted`).
- Source change alarm: when a design file's hash changes, `render-board.mjs --check` fails and lists the open tickets that reference it. `ticket.mjs design <path>` records the new hash and marks those tickets stale; `groom --design-reviewed` clears a ticket.
- `handover --status REVIEW` refuses a body without a **Design check** section; `review` and `close` refuse one without a **Design** line.

### Added: notes, size, knowledge

- `ticket.mjs state <EPIC|STORY>`: the rewritable `STATE` block at the top of a note (Scope, Order, Decisions in force, Open for the user).
- `ticket.mjs note --supersedes [<NOTE-ID>#]<n>` marks an older entry `(SUPERSEDED)`; nothing is deleted.
- `ticket.mjs context <ID>`: the worker's whole reading pack in one bounded output. The Worker Procedure uses it.
- `ticket.mjs archive <STORY>`: moves closed children to `docs/kanban/board-archive.json` and their notes to `handovers/archive/`, after a story Digest of at most 40 lines. A stub stays on the board; IDs stay unique across the archive.
- `render-board.mjs` warns when `board.json` is over `size_limit_kb` (default 300).
- `docs/kanban/KNOWLEDGE.md` and `ticket.mjs finding`. `AGENTS.md` rule: project facts go to findings; provider memory holds user preferences only.

### Added: velocity and status

- `started_at`, `done_at`, `done_by`, `done_by_model`, `rework_count`, written only by `ticket.mjs`, kept after `DONE`. `ticket.mjs stats` and a table in `BOARD.md`.
- `decisions_pending` in `board.json` (`ticket.mjs decision`), shown at the top of `BOARD.md` and printed by `render-board.mjs --check` and the session-start hook.
- `order` on a ticket (`groom --order`), so sequence needs no fake `requires` link.
- `note --link <ID>|children` and `groom --handover <ID>` for a note that does not exist yet: a story note can be written and listed by other tickets in one step.
- `scripts/kanban/migrate.mjs`: upgrades a board in place, safe to run again. The installer's `upgrade` runs it. `--order-from=<field>` copies an existing numeric field to `order`.

### Changed: CodeGraph

- The `PreToolUse` hook fires on code only. It no longer denies a search or read of Markdown, ADRs, notes, JSON, YAML, or anything under `docs/`.
- The session-start sync runs in the background.
- Reasons: [docs/codegraph.md](docs/codegraph.md).

### Changed: web board

- A card keeps the worker's icon and name after delivery (`REVIEW`, `DONE`, archived), from `done_by`.
- The Handover tab is now **Context**, with a dropdown: All context, This ticket, Inherited. `STATE` blocks are shown first; superseded entries are folded and marked.
- Archived tickets open with their full record and note. New card marks: waits on the user, design, reworks, archived.
- WIP and column points count leaf tickets only.

### Changed: documentation

- `README.md` is a summary with a table of pointers. The detail moved to `docs/setup.md`, `docs/upgrade.md`, `docs/board-commands.md`, `docs/design-anchor.md`, `docs/codegraph.md`, `docs/hooks.md`, `docs/web-board.md`, and `docs/contributing.md`.
- The pre-commit check copies the staged files with one git call. On a board with 300 notes it takes seconds, not minutes.

## 0.8.0

Every board change through `scripts/kanban/ticket.mjs`: `create`, `groom`, `edit`, `status`, grooming entry `--edit` and `--delete`; stamps (`updated_at`, `last_actor`, `created_at`) and the `claims` history; script-write hashes checked by `pre-commit`; web board sort and actor filters.

## 0.7.0

`docs/kanban/tiers.json` (user-owned tier→model map), `ticket.mjs` (claim, handover, note, review, recover, show), the git `pre-commit` board check, tier checks against the real model.

## 0.6.0 and earlier

Standing tier rule (0.6), worker delegation (0.5), template-owned file list (0.4), `claimed_at` and recovery (0.3), provider-neutral tiers and WIP 1 (0.2). Notes: [docs/upgrade.md](docs/upgrade.md#notes-for-earlier-versions).
