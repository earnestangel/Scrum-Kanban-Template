# Providers, Models, and Tiers

This guide covers how to run the Scrum Kanban workflow with any AI coding tool and any model, without
weakening the model-tier rule. The rule itself is in [protocol.md section 1.2](protocol.md). This guide
covers the setup for each tool.

- [1. Concepts](#1-concepts)
- [2. The tier map: `tiers.json`](#2-the-tier-map-tiersjson)
- [3. Board commands: `ticket.mjs`](#3-board-commands-ticketmjs)
- [4. Claude Code](#4-claude-code)
- [5. Claude Code with other models (LiteLLM, Bedrock, Vertex, gateways)](#5-claude-code-with-other-models-litellm-bedrock-vertex-gateways)
- [6. Codex CLI](#6-codex-cli)
- [7. Gemini CLI](#7-gemini-cli)
- [8. opencode](#8-opencode)
- [9. Any other agent (Oh My Pi, Aider, Cursor, Copilot, ...)](#9-any-other-agent-oh-my-pi-aider-cursor-copilot-)
- [10. Resuming a ticket on another model](#10-resuming-a-ticket-on-another-model)
- [11. User switches](#11-user-switches)
- [12. What is enforced where](#12-what-is-enforced-where)

## 1. Concepts

| Term | Meaning |
|---|---|
| **Tier** | `small`, `medium`, or `large`. A ticket's `model` field names a tier, never a model. The standing tier rule sets it: Story or Epic `large`, 1 pt `small`, everything else `medium`. Only the user overrides it, with `tier_override`. |
| **Tier map** | `docs/kanban/tiers.json`. It lists which concrete model IDs count as each tier in this project. Only the user edits it. |
| **Coordinator** | The main session. It grooms, dispatches, and reviews, and it must run a model listed for `large`. |
| **Worker** | A separate run that executes one ticket. It must run a model listed for the ticket's tier. |
| **Worker name** | `<provider-or-model>-<tier>`, for example `claude-medium`, `codex-small`, `gpt-6-luna-medium`. It goes into `assignee` and the `PROGRESS` header. |

The tier is the contract between grooming and execution. The tier map is how each project decides which
models meet that contract. So a team on Bedrock, a team on OpenAI, and a team on Claude all run the same
board, the same tickets, and the same protections.

## 2. The tier map: `tiers.json`

```json
{
  "tiers": {
    "large":  ["*opus*"],
    "medium": ["*sonnet*"],
    "small":  ["*haiku*"]
  }
}
```

- Each entry is a pattern for the **full model ID as your tool reports it**. Matching ignores case. `*` matches any characters, `/` included. `?` matches one character.
- A model may appear under several tiers. For example, a strong model may be listed for both `large` and `medium`.
- Without the file, the defaults above apply (Claude only).
- An invalid file fails `render-board.mjs`, and the hooks fall back to the defaults. A broken edit never widens a tier.
- Agents never edit this file. In Claude Code a hook denies the edit. With `docs/kanban/team.json`, a change needs a tier card the developers passed (`decision new --kind tier --tiers`), or the merge check fails (protocol 11.6). Without it, the git `pre-commit` hook rejects a staged change unless you commit with `KANBAN_ALLOW_TIER_EDIT=1`.

Examples:

```json
{
  "tiers": {
    "large":  ["*opus*", "bedrock/global.openai.gpt-6", "gpt-6", "gemini-*-pro*"],
    "medium": ["*sonnet*", "*gpt-6-luna*", "gemini-*-flash", "o*-mini"],
    "small":  ["*haiku*", "*gpt-6-nano*", "gemini-*-flash-lite"]
  }
}
```

To find the ID your tool reports:
- **Claude Code:** the `model` field of assistant lines in the session transcript (`~/.claude/projects/<project>/<session>.jsonl`). `/model` shows the alias. The transcript shows what the API answered with, including LiteLLM routing.
- **Other tools:** the model flag you pass (`-m`), or the model name the tool prints.
- **A gateway:** the model name your gateway logs.

`node scripts/kanban/ticket.mjs show <ID>` prints the ticket's tier and the models listed for it. `npx github:earnestangel/Scrum-Kanban-Template doctor` prints the whole map and checks what the Claude Code aliases resolve to.

## 3. Board commands: `ticket.mjs`

Every board change, by every agent on every tool, goes through one script. So the board, the headers,
the stamps, and the tier checks are the same everywhere. Nobody edits `board.json`, `BOARD.md`, or a
handover note by hand (protocol 6.1). Run `node scripts/kanban/ticket.mjs` without arguments for the full usage.

| Step | Command | Who |
|---|---|---|
| Create a ticket | `node scripts/kanban/ticket.mjs create task --title "Add login" --parent STORY-001 --points 3 --agent claude-large --model claude-opus-5-5` | coordinator |
| Groom it (protocol 3.1) | `node scripts/kanban/ticket.mjs groom TASK-001 --file src/auth.ts --query "AuthService login" --acceptance "login works" --verify-cmd "npm test" --body groom.md --agent claude-large --model claude-opus-5-5` | coordinator |
| Change a field | `node scripts/kanban/ticket.mjs edit TASK-001 --set title="Add OAuth login" --reason "user renamed it" --agent claude-large --model claude-opus-5-5` | coordinator |
| Move outside the flow | `node scripts/kanban/ticket.mjs status TASK-001 --to ABANDONED --reason "replaced by TASK-009" --agent claude-large --model claude-opus-5-5` | coordinator |
| Claim (protocol 6.5 step 4) | `node scripts/kanban/ticket.mjs claim TASK-001 --worker codex-medium --model gpt-6-luna` | worker |
| Hand over (step 9) | `node scripts/kanban/ticket.mjs handover TASK-001 --status REVIEW --body progress.md` | worker |
| Block | `... handover TASK-001 --status BLOCKED --reason "API key missing" --body -` | worker |
| Grooming entry | `node scripts/kanban/ticket.mjs note TASK-001 --type GROOMING --agent claude-large --model claude-opus-5-5 --body groom.md` | coordinator |
| Fix a grooming entry | `... note TASK-001 --type GROOMING --edit 2 --body fixed.md --reason "wrong default"` or `--delete 2 --reason "duplicate"` | coordinator |
| Flag another ticket | `node scripts/kanban/ticket.mjs note TASK-050 --type FLAG --from TASK-001 --agent codex-medium --model gpt-6-luna --summary "UserRepo.save has no transaction" --body -` | anyone |
| Review | `node scripts/kanban/ticket.mjs review TASK-001 --outcome DONE --reviewer claude-large --model claude-opus-5-5 --body review.md` | coordinator |
| Recover an orphaned claim (5.3) | `node scripts/kanban/ticket.mjs recover TASK-001 --coordinator claude-large --model claude-opus-5-5` | coordinator |
| Read everything for a ticket (6.3) | `node scripts/kanban/ticket.mjs context TASK-001` | worker |
| Write what is true now (6.2.1) | `node scripts/kanban/ticket.mjs state STORY-001 --agent claude-large --model claude-opus-5-5 --body state.md` | coordinator |
| Supersede a stale entry (6.2) | `... note EPIC-001 --type GROOMING --supersedes 1 --body new-scope.md` (`--supersedes STORY-002#3` for another note) | coordinator |
| Close a story or epic (4.1) | `node scripts/kanban/ticket.mjs close STORY-001 --agent claude-large --model claude-opus-5-5 --body close.md` | coordinator |
| Archive its children (6.6) | `node scripts/kanban/ticket.mjs archive STORY-001 --agent claude-large --model claude-opus-5-5` | coordinator |
| Ask the developers (11) | `... decision new --question "SQS or SNS?" --option "SQS :: managed" --option "SNS :: fan-out" --blocks TASK-004`; they vote on the web board; then `... decision DEC-001 --apply` (without `team.json`: `--resolve "SQS"`) | asking: anyone; apply: coordinator |
| Prove a story (11.5) | `... groom STORY-002 --proof-cmd "npx playwright test e2e/story-002"`, then `... proof STORY-002 --submit` | coordinator |
| Declare or re-record a design source (10.1, 10.5) | `node scripts/kanban/ticket.mjs design docs/design/flow.svg --agent claude-large --model claude-opus-5-5` | coordinator |
| Add a design element (10.2) | `... element new --title "Apply relay" --source docs/design/flow.svg --ticket TASK-004` | coordinator |
| Index a finding (6.7) | `node scripts/kanban/ticket.mjs finding docs/findings/2026-11-01-apply-paths.md --summary "Applies run over SSO" --agent codex-medium` | anyone |
| Velocity (6.1) | `node scripts/kanban/ticket.mjs stats [--days 14] [--json]` | anyone |
| Inspect | `node scripts/kanban/ticket.mjs show TASK-001` | anyone |
| Run verify_cmd (3.2) | `node scripts/kanban/ticket.mjs verify TASK-001` | worker, coordinator |
| Hand over as fields (step 9) | `node scripts/kanban/ticket.mjs handover TASK-001 --status REVIEW --json -` (fields in `handovers/_TEMPLATE.md`) | worker |
| Everything for a review (6.3.2) | `node scripts/kanban/ticket.mjs review-pack TASK-001 [--base develop]` | coordinator |
| Send back (3.3) | `... review TASK-001 --outcome REWORK --reason tests --body review.md` | coordinator |
| Archive all that can go (6.6) | `... archive all --agent claude-large --model claude-opus-5-5` | coordinator |

- `--body -` reads the entry body from stdin. `--text "<markdown>"` passes it inline. The body follows `handovers/_TEMPLATE.md`. The script writes the header itself, for example `## PROGRESS · 2026-10-06T14:05:00Z · codex-medium (gpt-6-luna) · REVIEW`.
- `create <type>` takes `task`, `story`, `epic`, `chore`, or `bug` and picks the next free ID in the width the board uses; `create <ID>` takes a full ID and refuses a used one. New tickets start in `BACKLOG`.
- `groom` sets `points`, `order`, `context` (`--file`, `--symbol`, `--entry-point`, `--query`), `acceptance`, `verify_cmd`, `requires`, `handovers`, the design link (`--design-ref <D-ID>` or `--design-na "<reason>"`), and `adrs` (`--adr`) from flags or from `--json <file|->`; a repeated flag gives a list, which replaces the old one. It sets `model` by the tier rule. A `BACKLOG` ticket moves to `TODO` when the Definition of Groomed passes; otherwise the command lists what is missing.
- `edit` changes any field that is not state (`title`, `description`, `parent`, `blocks`, `context.files`, ...). `--set` values are JSON when they parse, else text. It refuses `status`, `model`, `tier_override`, the claim fields, and the stamps. `--reason` is required; the `AMEND` entry records old and new values.
- `status` makes the coordinator moves no other command makes: `BACKLOG` and `TODO` (for example unblocking a `BLOCKED` ticket) and `ABANDONED` (needs `--reason`). For `IN_PROGRESS`, `REVIEW`, `PAUSED`, `BLOCKED`, and `DONE`, it names the command to use. The status and points of an epic or of a story with children are derived; `close` sets their `DONE` once every child is closed.
- `claim` checks: status `TODO` or `PAUSED`, every `requires` ticket `DONE`, the WIP slot free, and `--model` listed for the ticket's tier (or, for a 1 point chore, for `large`: the coordinator may run it itself, protocol 6.3.1). It also refuses a ticket whose ADR is not accepted, that a `decisions_pending` entry blocks, whose design source changed or whose design link is missing, whose story or epic has no `STATE` block, or that is not the lowest `order` that can start (`--out-of-order "<the user's reason>"` records an exception). It records `worker_model`, sets `started_at` on the first claim, and appends to `claims`.
- `create`, `groom`, `edit`, `status`, `note --type GROOMING`, `note --supersedes`, `state`, `review`, `close`, `archive`, `recover`, `decision --apply\|--blocks\|--resolve`, `proof`, `design`, and `element` require a `--model` listed for `large`. `decision new` (asking) and `decision <DEC-ID>` (reading) are open to every agent.
- Every write stamps the ticket with `updated_at` and `last_actor` (`created_at` on `create`), from the machine clock in ISO 8601 UTC. No command takes a time.
- Every command runs `render-board.mjs` afterwards. If the board does not validate, the command restores every file it changed and fails. On success it records a hash of each board file it wrote in `docs/kanban/.script-writes.json`, which the git `pre-commit` check compares with the staged files.
- `--model` must be the model you really run on. Claude Code checks it against the transcript. Other tools rely on the agent's honesty, with the review as a backstop (section 12).
- `--terse` on any command prints the result line and only what needs attention. Agents should always add it.

### 3.1. The same commands as MCP tools

`scripts/kanban/mcp-server.mjs` serves these commands as MCP tools, for every MCP client, and `scripts/kanban/mcp-setup.mjs` writes the entries for each tool: a `kanban` coordinator entry, a `kanban-worker-<tier>` entry per tier, a `kanban-validator-<tier>` entry for `medium` and `large`, and a `kanban-scout` entry, each with its model fixed (`KANBAN_MODEL`). The agent then passes no `--model`: the entry decides it, a worker entry refuses a ticket of another tier, and a validator entry a ticket of a higher tier. Setup, the tools, and what they save: [docs/mcp.md](../mcp.md) in the template, or run `node scripts/kanban/mcp-setup.mjs --help`.

```sh
node scripts/kanban/mcp-setup.mjs --provider codex --large gpt-6.1-sol --medium gpt-6-luna --small gpt-6-luna
```

## 4. Claude Code

Native Claude models need no setup. `init` installs the hooks, the `ticket-worker` subagent, and the default tier map.

- The coordinator runs Opus (`/model opus`) and uses the `kanban` MCP tools. It dispatches `ticket-worker-small`, `ticket-worker-medium`, or `ticket-worker-large` (written by `mcp-setup.mjs`): each agent carries its own `kanban-worker` server with its model fixed, and cannot call the coordinator's tools. Without MCP it dispatches `ticket-worker` with `model: "haiku" | "sonnet" | "opus"`.
- It dispatches `ticket-validator-medium` or `ticket-validator-large` with `Validate <ID>.` for a ticket in `REVIEW`, and `ticket-scout` with `Scout <ID>: <question>` for grooming. Both read only.
- `mcp-setup.mjs` sets `autoCompactWindow` (Claude Code 2.1.296 or later) from `board.json` `cost`: the coordinator's in `.claude/settings.json`, each agent's in its agent file. Claude Code then compacts a conversation at its budget instead of letting it grow (protocol 13.2).
- The `worker-delegation.mjs` hook resolves the alias to the real model ID and checks it against `tiers.json`. The protection list is in section 12.

## 5. Claude Code with other models (LiteLLM, Bedrock, Vertex, gateways)

Claude Code can run non-Anthropic models through a gateway such as LiteLLM. It sends the alias
(`opus`, `sonnet`, `haiku`) or a full ID, and the gateway routes it. The hooks check the model the API
**really answered with**, so the tier map must list those IDs.

**Step 1. Map aliases to your models** (shell profile, or `env` in `.claude/settings.local.json`):

```sh
export ANTHROPIC_BASE_URL=http://localhost:4000            # your LiteLLM proxy
export ANTHROPIC_DEFAULT_OPUS_MODEL=bedrock/global.anthropic.claude-opus-5-5
export ANTHROPIC_DEFAULT_SONNET_MODEL=bedrock/global.openai.gpt-6-luna
export ANTHROPIC_DEFAULT_HAIKU_MODEL=bedrock/global.openai.gpt-6-nano
```

**Step 2. List those models in `docs/kanban/tiers.json`.** You do this yourself, because agents cannot:

```json
{ "tiers": {
    "large":  ["*opus*"],
    "medium": ["*sonnet*", "*gpt-6-luna*"],
    "small":  ["*haiku*", "*gpt-6-nano*"] } }
```

**Step 3. Check:** `npx github:earnestangel/Scrum-Kanban-Template doctor` shows each tier's alias and the model it runs.

**How it behaves:**
- **Dispatch.** `ticket-worker` with `model: "sonnet"` runs `gpt-6-luna`. The hook allows it because `gpt-6-luna` is listed for `medium`, and it tells the coordinator to use the worker name `gpt-6-luna-medium`. Any alias works if it resolves to a listed model. If no alias resolves to a model listed for the ticket's tier, the dispatch is denied, and the message names what to add.
- **Coordinator on a non-Claude model.** Add that model to `large`, for example `"large": ["*opus*", "*gpt-6-luna*"]`. Then a session running `/model bedrock/global.openai.gpt-6-luna` may groom and review. Do this only if you trust that model with grooming.
- **`CLAUDE_CODE_SUBAGENT_MODEL`** forces every subagent onto one model. The hook resolves it, so workers on any tier that does not list that model are denied. `doctor` warns about it.
- **Gateway fallbacks.** If LiteLLM falls back to another model, the transcript shows it. The next `ticket.mjs` call or board edit from that worker is checked against the real model.
- **Server-side tools.** Some gateways reject Anthropic server tools such as web search. That does not affect the board scripts.

## 6. Codex CLI

Codex reads `AGENTS.md` itself. `init` adds the CodeGraph MCP server to `.codex/config.toml`. Codex has no hooks, so the coordinator dispatches workers as headless runs:

```sh
codex exec -m gpt-6-luna --sandbox workspace-write \
  "Ticket: TASK-001. Worker name: codex-medium. Model ID: gpt-6-luna.
You are the worker. Follow the Worker Procedure in docs/kanban/protocol.md section 6.5 and the Agent Invariants in section 1.3.
Change the board only with node scripts/kanban/ticket.mjs: context, claim, note --type FLAG, finding, handover. Never edit board.json, BOARD.md, or a note by hand."
```

- The worker must write `docs/kanban/` and run `node`, so the default read-only sandbox is not enough. You choose the sandbox and approval flags, and the coordinator asks you before the first run (protocol 6.3.1).
- Put the model ID in the prompt, so the worker passes the right `--model` to `ticket.mjs claim`.
- If Codex is the coordinator, list its model under `large`.
- MCP: after `mcp-setup.mjs --provider codex ...`, `.codex/config.toml` lists `kanban`, `kanban-worker-<tier>`, `kanban-validator-<tier>`, and `kanban-scout`. Name the entry in the prompt ("use the kanban-worker-medium tools"); a worker entry refuses a ticket of another tier and stamps its own model.
- Validator: a headless run on a `medium` model with the prompt `Validate <ID>.`, and the `kanban-validator-medium` tools. It runs `verify` and `git diff` and writes only through the board tools; Codex has no hook to stop it from editing, so the prompt and the skill forbid it. Scout: the same with `Scout <ID>: <question>` and `kanban-scout`. The skill `kanban-validator` has both procedures.
- Context budget: Codex compacts at `model_auto_compact_token_limit`. Set it to the budget of `board.json` `cost` (for example `model_auto_compact_token_limit = 200000` in `.codex/config.toml`); `mcp-setup.mjs` does not write it.

## 7. Gemini CLI

`GEMINI.md` imports `AGENTS.md`. `init` adds the CodeGraph MCP server to `.gemini/settings.json`.

```sh
gemini -m gemini-3-flash -p "Ticket: TASK-001. Worker name: gemini-medium. Model ID: gemini-3-flash.
You are the worker. Follow the Worker Procedure in docs/kanban/protocol.md section 6.5 and the Agent Invariants in section 1.3.
Change the board only with node scripts/kanban/ticket.mjs: context, claim, note --type FLAG, finding, handover. Never edit board.json, BOARD.md, or a note by hand."
```

List the Gemini model IDs you use in `tiers.json`, for example `"medium": ["gemini-*-flash"]`. MCP: `mcp-setup.mjs --provider gemini ...` writes the `kanban`, `kanban-worker-<tier>`, `kanban-validator-<tier>`, and `kanban-scout` entries into `.gemini/settings.json`. Gemini CLI reads the skills from `.agents/skills/`. Run validators and scouts as headless runs, as for Codex. Gemini CLI's own context compression, if your version has it, takes the place of the budget; the template does not set it.

## 8. opencode

opencode reads `AGENTS.md`. `init` adds CodeGraph to `opencode.jsonc`. Define one subagent per tier, each pinned to a model listed for that tier, for example in `opencode.jsonc`:

```jsonc
{
  "agent": {
    "worker-medium": {
      "mode": "subagent",
      "model": "openai/gpt-6-luna",
      "prompt": "You are a ticket worker. Follow docs/kanban/protocol.md section 6.5 and section 1.3. Change the board only with ticket.mjs (context, claim, note --type FLAG, finding, handover), never by hand. Pass --model openai/gpt-6-luna to ticket.mjs."
    }
  }
}
```

Headless: `opencode run -m openai/gpt-6-luna "<worker prompt>"`. MCP: `mcp-setup.mjs --provider opencode ...` writes the `kanban`, `kanban-worker-<tier>`, `kanban-validator-<tier>`, and `kanban-scout` entries into `opencode.jsonc` (by hand when the file has comments; the command prints them). Give each worker agent only its tier's worker tools. Add a `validator` and a `scout` subagent on a `medium` model the same way, each with only its own tools and no edit permission. Keep opencode's automatic compaction on (`"compaction": { "auto": true }`).

## 9. Any other agent (Oh My Pi, Aider, Cursor, Copilot, ...)

The workflow needs three things from a tool:
1. **Read the rules.** It loads `AGENTS.md`, or you point it there ("Read AGENTS.md and docs/kanban/protocol.md first"). If the tool has its own instructions file, put one line in it: `Follow AGENTS.md.`
2. **Run `node`.** It needs a shell, for `ticket.mjs` and `render-board.mjs`.
3. **Read code.** CodeGraph is optional. With MCP support, add the server `codegraph serve --mcp`. Without MCP, the agent runs `codegraph explore "<query>"` in the shell.

Then pick the matching row of protocol 6.3.1:
- **Subagents with a model setting:** one subagent per tier, as in opencode.
- **Headless CLI with a model flag:** a headless run per ticket, as in Codex.
- **Neither:** hand off. The coordinator prints the worker prompt and the tier, and you run it in a new session on a model listed for that tier.

Check that the tool's model IDs are in `tiers.json`. Run `ticket.mjs show <ID>` to see what a ticket needs.

## 10. Resuming a ticket on another model

Groomed by Opus, resumed on `gpt-6-luna`? Everything a worker needs is in `board.json` and the
handover notes, so any model can resume. Only the tier decides whether it may.

1. **If the ticket is still `IN_PROGRESS`** from a dead worker, the coordinator recovers it first: `ticket.mjs recover <ID> ...` sets `PAUSED` and records the leftover edits. Recovery is coordinator work, so it needs a `large` model.
2. **If the new model is listed for the ticket's tier**, start it as a normal worker on any tool. It claims with `ticket.mjs claim <ID> --worker gpt-6-luna-medium --model <id>`, reads the last `PROGRESS` entry, and continues.
3. **If the new model is not listed for that tier**, choose one:
   - **Add it to `tiers.json`.** This counts for every ticket of that tier.
   - **Approve it for this ticket only.** Start the session with `KANBAN_INLINE=<ID>`. `ticket.mjs claim` accepts the mismatch and the Claude Code hooks allow it. The worker must record your approval in its `PROGRESS` entry, and `render-board.mjs` warns while the ticket is in progress.
   - **Change the ticket's tier.** With `team.json`: a tier card (`decision new --kind tier --ticket <ID> --tier <tier>`) that the developers pass, then `decision <DEC-ID> --apply` writes `tier_override`. Without it: add `tier_override` to `board.json` yourself, run `node scripts/kanban/render-board.mjs`, and commit with `KANBAN_ALLOW_TIER_EDIT=1 KANBAN_ALLOW_MANUAL_EDIT=1`.
4. **To resume inline in a Claude Code session** on a model that is not `large`, set `KANBAN_INLINE=<ID>`. That session may then claim, edit project files for that ticket, and hand over. It still may not groom, review, close tickets, or touch `tier_override` or `tiers.json`. Review needs a `large` session.

## 11. User switches

These environment variables are for the user. Agents never set them, and the protocol forbids them from asking for them as a shortcut.

| Variable | Effect |
|---|---|
| `KANBAN_INLINE=TASK-001[,BUG-002]` | The listed tickets may be executed by the current session on any model, including the coordinator session. Tier mismatches are allowed and shown. Grooming, review, `tier_override`, and `tiers.json` stay protected. |
| `KANBAN_ALLOW_TIER_EDIT=1` | Boards without `team.json`: the git `pre-commit` hook accepts staged changes to `tier_override` or `tiers.json`. Set it only for a commit you made yourself. With `team.json`, the developers vote instead. |
| `KANBAN_ALLOW_MANUAL_EDIT=1` | The git `pre-commit` hook accepts a staged `board.json`, `board-archive.json`, `design.json`, or note that `ticket.mjs` did not write, for example after you resolved a merge conflict in it by hand. Set it only for a commit you made yourself. |
| `KANBAN_ALLOW_ADR_ACCEPT=1` | Boards without `team.json`: the git `pre-commit` hook accepts a staged change that sets an ADR to an accepted status. Accepting an ADR is your decision (protocol 10.4). Set it only for a commit you made yourself. |
| `KANBAN_CONTEXT_CAP=off` | Turns off the Claude Code context hook for this session (protocol 13.1, 13.2): no warning before a compaction, no summary instructions, no hard line, no reading limit for the coordinator. Compaction itself (`autoCompactWindow`) still runs. |
| `KANBAN_DELEGATE=off` | Disables the Claude Code `worker-delegation.mjs` hook and the `ticket.mjs` tier checks. Last resort. |
| `CODEGRAPH_FIRST=strict` or `off` | CodeGraph-first hook mode (Claude Code). `strict` denies every code search until CodeGraph is used; `off` disables the hook. |

## 12. What is enforced where

| Protection | Claude Code hooks | `ticket.mjs` (any tool) | git `pre-commit` (any tool) | CI | Otherwise |
|---|---|---|---|---|---|
| Board validates, `BOARD.md` current | — | yes | yes | yes | — |
| Lenient handover headers (`·`, `-`, `\|`, `•`) | — | writes canonical | yes | yes | — |
| Worker model fits the ticket tier | dispatch + real transcript model | `--model` on claim | — | warning on `worker_model` | review checks the `PROGRESS` header |
| Coordinator on `large` | real transcript model | `--model` on create, groom, edit, status, grooming, review, recover | — | — | review |
| Coordinator never executes (except a 1 point chore) | yes (unless `KANBAN_INLINE`) | claim checks the tier | — | — | protocol |
| `tier_override` user-only | yes | never written | yes | — | protocol |
| `tiers.json` user-only | yes | never written | yes | — | protocol |
| No hand edits of `board.json`, `BOARD.md`, notes | Edit/Write denied for every agent; shell writes (heuristic) | records a hash of each write | rejects a staged file it did not write (`KANBAN_ALLOW_MANUAL_EDIT=1` for the user) | — | protocol |
| Times, `last_actor`, `claims` | — | stamps every write from the machine clock | validates | validates | — |
| One ticket in progress | yes | yes | yes | yes | — |
| Epic and story status and points derived | — | derives on every write | validates | validates | — |
| Design link, ledger, source hashes (once sources are declared) | Edit/Write of `design.json` denied | `groom`, `element`, `design`; `claim` refuses a stale or missing link | validates the staged design files | validates | — |
| Design check and Design line | — | `handover --status REVIEW`, `review`, `close` refuse a body without them | — | — | review |
| Only the developers accept an ADR (by vote; the user without `team.json`) | the hook denies writes to votes and signing | `claim` refuses a ticket whose ADR is not accepted; only `decision --apply` accepts one | warns (rejects without `team.json`, `KANBAN_ALLOW_ADR_ACCEPT=1` for the user) | the merge check fails without a passed card | protocol |
| `STATE` block before work; epic `STATE` refreshed per story | — | `claim`, `review`, `close` refuse | validates its sections | validates | — |
| Knowledge index complete; Knowledge line on a story close | — | `finding`; `review` and `close` refuse | validates | validates | protocol (facts not in provider memory) |
| Lane order | — | `claim` refuses, or records `--out-of-order` | warns | warns | — |
| Archived tickets unchanged, IDs never reused | Edit/Write denied | `archive`, `create` | validates stubs against the archive | validates | — |
| Validation `PASS` before `DONE` (from `review.validator_min_points`) | validator dispatch only on a `REVIEW` ticket, on its tier or above | `validation` needs a verify after the handover; `review --outcome DONE` refuses without a `PASS` | — | — | protocol |
| Validator and scout change no file | Edit/Write denied; `ticket.mjs validation` only from a validator | `validation` checks the model's tier | — | — | protocol, sandbox |
| Context budget | compaction (`autoCompactWindow`); warning, summary instructions, hard line | `checkpoint` | — | — | the tool's own compaction setting, skills |
| Coordinator reads no code at length | reading limit (`cost.coordinator_reads`) | — | — | — | skills, `ticket.mjs cost` shows it |

Tools without hooks can still edit a board file by hand while they work; the `pre-commit` hash check
catches it before it is committed. That is why both checks exist.

**Where it stops:** on tools without hooks, nothing stops an agent from passing a wrong `--model`.
The protocol forbids it. The worker name and `worker_model` make it visible, and the coordinator checks
the `PROGRESS` header at review (protocol 6.3.2). Turn on the git hooks
(`git config core.hooksPath scripts/git-hooks`, which `init` does) so every tool gets the `pre-commit`
check.
