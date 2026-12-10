# Changelog

Upgrade steps for each version: [docs/upgrade.md](docs/upgrade.md).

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
