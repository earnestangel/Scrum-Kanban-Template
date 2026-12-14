# Hooks and checks

Back to the [README](../README.md). What is enforced where, for every tool: [providers.md section 12](kanban/providers.md#12-what-is-enforced-where).

The rules do not depend on Claude Code hooks. Every rule that can be checked is checked by `scripts/kanban/ticket.mjs` (when an agent changes the board) and by `scripts/kanban/render-board.mjs` (at session start, at commit, in CI). The Claude Code hooks stop a mistake earlier, in the tool; they are a safety net.

## Claude Code hooks (`.claude/settings.json`)

| Hook | Script | Purpose |
|---|---|---|
| `SessionStart` | `scripts/hooks/session-sync.mjs` | Starts a CodeGraph sync in the background. Prints the session brief: the active ticket, blocked tickets, the result of `render-board.mjs --check` (what waits on the user, ADRs that are not accepted, stories and epics ready to close, design files that changed, board errors), the tier map, open handover flags, and the previous session's cost and compactions (from its transcript). After a compaction (source `compact`) it prints a short brief instead: the active tickets and the `STATE` blocks of their stories and epics. |
| `PreToolUse` (Agent, Edit, Write, NotebookEdit, Bash, PowerShell, `mcp__kanban__*`, `mcp__kanban-worker__*`, `mcp__kanban-validator__*`, `mcp__kanban-scout__*`) | `scripts/hooks/worker-delegation.mjs` | Enforces the standing tier rule (Story `large`, 1 pt `small`, else `medium`) against `docs/kanban/tiers.json`. Since 0.10 it also checks the board's MCP tools: a `ticket-worker-<tier>` dispatch only for a ticket of that tier (its model from the agent file); coordinator tools (`mcp__kanban__*`, other than show, context, protocol, stats, review pack, verify) only from a main session on the `large` tier, never from a subagent; worker tools (`mcp__kanban-worker__*`) only from a worker subagent, unless `KANBAN_INLINE` is set; and dispatch up to `wip_limit` tickets. Since 0.14: a `ticket-validator-<tier>` dispatch only for a named ticket in `REVIEW`, on `medium` or the ticket's tier when higher, never in a worktree; a `ticket-scout` dispatch always; validator and scout tools only from those subagents; `ticket.mjs validation` only from a validator; and no file edits from a validator or a scout. Works with any model Claude Code runs, including LiteLLM and Bedrock. It denies: a `ticket-worker` dispatch whose model, after resolving `ANTHROPIC_DEFAULT_*_MODEL` and `CLAUDE_CODE_SUBAGENT_MODEL`, is not listed for the ticket's tier; a ticket whose tier breaks the rule; a worktree; a claim from an agent whose real model (from its transcript) is not listed for the tier; coordinator commands (`create`, `groom`, `edit`, `status`, grooming notes, `note --supersedes`, `state`, `review`, `close`, `archive`, `recover`, `decision`, `design`, `element`) from a subagent or a main session whose model is not listed for `large`; agent edits of `tiers.json`; and Edit, Write, or shell writes on `board.json`, `board-archive.json`, `design.json`, `BOARD.md`, and `handovers/` from any agent, the coordinator included (it names the `ticket.mjs` command to use). While a ticket is `IN_PROGRESS`, it denies main-session edits outside `docs/kanban/`, the findings folder, the ADR folder, and the `coordinator_paths` globs in `board.json` (for example `["CHANGELOG.md", "notes/"]`). A story or epic that is `IN_PROGRESS` because its children are worked does not count. Installed with or without CodeGraph. `KANBAN_INLINE=<ID>` lets you approve inline work for one ticket; `KANBAN_DELEGATE=off` disables the hook. |
| `PreToolUse` (every tool), `PostToolUse` (Read, Grep, Glob, Bash, PowerShell, web, CodeGraph), `UserPromptSubmit`, and `PreCompact` | `scripts/hooks/context-cap.mjs` | The context budget and the coordinator's reading limit (protocol 13.1, 13.2, [cost.md](cost.md)). Reads the size of the agent's last model call from its transcript. The budget is `board.json` `cost.coordinator_context` for the main session, `cost.worker_context` of the tier for a worker, validator, or scout (default 200K; 100K for `small`); Claude Code compacts there (`autoCompactWindow`, written by `mcp-setup.mjs`). At `warn_at` (80%) it says once per compaction what to put on the board (the coordinator: `STATE` blocks; a worker: a checkpoint) and to go on. Before a compaction it tells the summary what to keep and drop. At `hard_at` (1.5 times the budget: no compaction ran) it denies the tools that make the context grow (Read, Grep, Glob, Edit, Write, Bash, PowerShell, Agent, web and other MCP tools) and allows the wrap-up: the board tools that record state, a worker's verify, checkpoint, and handover, a validator's validation, `git status`, `git log`, `git commit`. For the main session it counts the code, logs, and command output read (`PostToolUse`) and past `cost.coordinator_reads` (40K tokens between compactions) denies more reading, naming the scout and validator to dispatch. `KANBAN_CONTEXT_CAP=off` disables it for a session. |
| `PreToolUse` (Grep, Glob, Read, Bash, PowerShell) | `scripts/hooks/codegraph-first.mjs` | Denies the first **code** search per agent (Grep or Glob over code, whole-file Read of source, shell `grep`/`rg`/`find`/`cat`/`Select-String` on code) until `codegraph_explore` is used. It does not fire on Markdown, ADRs, notes, JSON, YAML, or anything under `docs/`. Ranged Reads always pass. `CODEGRAPH_FIRST=strict` denies until CodeGraph is used; `off` disables. Reasons: [codegraph.md](codegraph.md). |

There is no `UserPromptSubmit` hook since 0.9 ([codegraph.md](codegraph.md)).

The hook matches the text of a shell command. A command that only mentions `ticket.mjs <command>` or a board file path, for example inside a here-document, can be denied by mistake. Put such text in a file and run the file.

## Git hooks (`scripts/git-hooks/`)

`pre-commit` runs `scripts/kanban/precommit-check.mjs` on every commit of a repository that has a board. It reads only staged content. It:
- validates the staged board and checks that the staged `BOARD.md` is up to date. With the design anchor on, a design source whose staged content differs from its recorded hash fails the commit, and so does a ledger row with no ticket and no accepted ADR;
- warns when a staged change sets an ADR to accepted, changes a `tier_override` or `tiers.json`, or records a new design hash without a decision card the developers passed. It never blocks the commit for that: the merge check in CI does ([voting-and-proof.md](voting-and-proof.md) section 5). On a board without `docs/kanban/team.json` it rejects these changes instead, unless the user commits with the switches below;
- rejects a staged `board.json`, `board-archive.json`, `design.json`, or note that `ticket.mjs` did not write (it compares a hash that `ticket.mjs` records in the git-ignored `docs/kanban/.script-writes.json`);

It is the one local check that every tool gets, because every tool commits through git. The user's switches, for a commit the user makes:

| You did this yourself | Commit with |
|---|---|
| Changed a `tier_override` or `tiers.json` (board without `team.json`) | `KANBAN_ALLOW_TIER_EDIT=1 git commit ...` |
| Edited a board file by hand on purpose, such as a resolved merge conflict | `KANBAN_ALLOW_MANUAL_EDIT=1 git commit ...` |
| Accepted an ADR (board without `team.json`) | `KANBAN_ALLOW_ADR_ACCEPT=1 git commit ...` |

Agents never set them. With `team.json` the developers decide ADRs and tiers by vote instead (protocol section 11).

The Claude Code `PreToolUse` hook also keeps agents out of the developers' decisions: it denies writes to `docs/kanban/votes/`, `docs/kanban/proof/`, and `docs/kanban/team.json`, `ssh-keygen -Y sign`, and calls to the web board's vote endpoints.

`post-merge` also renders `BOARD.md` again when a merge changed `board.json` (the merge drivers keep your `BOARD.md` during the merge; [team.md](team.md)). `post-checkout`, `post-merge`, and `post-rewrite` run `codegraph sync -q` in the background, so the index stays current even when no agent session is open. They exit at once if CodeGraph or the index is missing.

If you use Husky or another hook manager, call them from your own hooks, for example in `.husky/pre-commit` and `.husky/post-merge`:

```sh
sh scripts/git-hooks/pre-commit
sh scripts/git-hooks/post-merge "$@"
```

## CI (`.github/workflows/kanban-board.yml`)

Runs `node scripts/kanban/render-board.mjs --check` on changes under `docs/kanban/`. It fails when `board.json` is invalid or `BOARD.md` is out of date. If you turn on the design anchor, add the paths of your design sources and your ADR folder to the workflow's `paths`, so a change to a design file runs the check too. The file is yours after the install; `upgrade` does not overwrite it.
