# MCP server, skills, and token cost

Back to the [README](../README.md). New in 0.10.

The board commands are also an MCP server, `scripts/kanban/mcp-server.mjs`. An agent calls one tool, `kanban_claim` or `kanban_handover`, instead of composing a `ticket.mjs` command line. It gets a one-line answer instead of a page, and it never passes a model or a time. Every MCP client works: Claude Code, Codex, Gemini CLI, opencode, Cursor, VS Code. The server has no dependencies. Each tool runs `ticket.mjs` with `--terse`, so every board rule holds exactly as on the command line. The server adds no rule and skips none.

## Why: where the tokens go

A worker on 0.9 loaded these before it read a line of code:

| What | Typical size | 0.10 |
|---|---|---|
| The `AGENTS.md` block, every session and every worker | 11.6 KB | 5.9 KB. The procedures moved to two skills that load only when needed. |
| `ticket.mjs context` | up to 60 KB | `--budget 6000` tokens (MCP default). Only the findings for the ticket's files. The **Summary** of a required ticket instead of its whole entry. |
| `ticket.mjs` usage, when an agent needs the syntax | 6 KB | Tool definitions: about 1.2k tokens for a worker, 2.6k for the coordinator. |
| `protocol.md` read whole for one rule | 56 KB | `kanban_protocol` returns one section. |
| `_TEMPLATE.md` before every handover | 3.4 KB | `kanban_handover` takes fields; the script writes the entry. |
| `verify_cmd` output, once for the worker and again for the reviewer | often tens of KB | `kanban_verify` returns PASS, or FAIL with the failing lines. The log stays in `.kanban/logs/`. |
| The decisions list after every board write | grows with the board | One count line. |

Every byte an agent loads early is sent again on each later turn, so these savings add up over a session. The server logs each call's size in `.kanban/usage.jsonl`, and `ticket.mjs stats` reports it. Measure your own project before you tune the budgets.

## Setup

`init` and `upgrade` run `node scripts/kanban/mcp-setup.mjs`. Run it again after you change `docs/kanban/tiers.json`, or to set up another tool:

```sh
node scripts/kanban/mcp-setup.mjs                      # Claude Code: works with its aliases (opus, sonnet, haiku)
node scripts/kanban/mcp-setup.mjs --provider codex --large gpt-6.1-sol --medium gpt-6-luna --small gpt-6-luna
node scripts/kanban/mcp-setup.mjs --provider gemini --large <model> --medium <model> --small <model>
node scripts/kanban/mcp-setup.mjs --check              # doctor runs this
```

Providers: `claude`, `codex`, `gemini`, `opencode`, `vscode`. The models live in `.scrum-kanban.json` (`mcp.models`), and each must be listed for its tier in `tiers.json`. `--no-mcp` on `init` or `upgrade` skips all of it.

What it writes:

| Entry | Role | Fixed in its environment |
|---|---|---|
| `kanban` | coordinator: brief, create, groom, edit, status, note, state, review pack, review, close, archive, decision, stats | `KANBAN_MODEL` = the provider's `large` model |
| `kanban-worker-<tier>` | worker: context, claim, checkpoint, verify, handover, flag, finding | `KANBAN_TIER`, `KANBAN_MODEL` |
| `kanban-validator-<tier>` (`medium`, `large`) | validator, read only: show, context, protocol, review pack, verify, validation | `KANBAN_TIER`, `KANBAN_MODEL` |
| `kanban-scout` | scout, read only: show, context, protocol | `KANBAN_TIER` (`medium`), `KANBAN_MODEL` |

The coordinator and the worker also get `kanban_show`, `kanban_protocol`, `kanban_flag`, and `kanban_finding`; the coordinator also gets `kanban_context` and `kanban_verify`.

**Claude Code** keeps the subagent servers out of the main session. `.claude/agents/ticket-worker-<tier>.md`, `ticket-validator-<tier>.md`, and `ticket-scout.md` each carry their own server (`mcpServers` in the agent file) and cannot call the coordinator's tools (`disallowedTools: mcp__kanban__*`; the validator and the scout cannot edit files either). Each agent file also sets `autoCompactWindow` from its tier's budget in `board.json` `cost`, and `mcp-setup.mjs` writes the coordinator's into `.claude/settings.json` ([cost.md](cost.md)). The coordinator dispatches `subagent_type: "ticket-worker-<tier>"`, `"ticket-validator-<tier>"` with `Validate <ID>.`, or `"ticket-scout"` with `Scout <ID>: <question>`. The `PreToolUse` hook checks the tier, the WIP limit, and who calls which tool. Inline servers in project agent files load once you trust the folder.

**Other tools** list the worker, validator, and scout servers next to the coordinator's. A worker run enables only the server of its ticket's tier; a validator run only `kanban-validator-<tier>`; a scout only `kanban-scout`. Each worker entry refuses to claim a ticket of another tier; each validator entry refuses a ticket of a higher tier.

Servers start as `node scripts/kanban/mcp-server.mjs`, a path relative to the repository root, so start your AI tool from the repository root. If a tool reports that it cannot find the script, set the entry's working directory (`cwd` in Gemini CLI and Codex) to the repository root.

## Tools

| Tool | Role | Returns |
|---|---|---|
| `kanban_brief` | coordinator | the session brief: what waits on the user, ADRs, ready to close, changed design files |
| `kanban_context` | all | the budgeted reading pack (`budget`, default 6000 tokens; `full` for everything); of the ticket's checkpoints, the last |
| `kanban_claim` | worker | one line, or why it is refused |
| `kanban_checkpoint` | worker | one line; a `CHECKPOINT` entry (`done`, `left`, `next`, `files`) on an `IN_PROGRESS` ticket, which stays `IN_PROGRESS` |
| `kanban_verify` | coordinator, worker, validator | PASS, or FAIL with the failing lines and the log path |
| `kanban_handover` | worker | one line; refuses `REVIEW` without every acceptance item met with evidence, a verify PASS since the claim, and `choices_made` |
| `kanban_review_pack` | coordinator, validator | acceptance, the handover, the validation, the last verify, files changed (and those outside `context.files`), open flags, design |
| `kanban_validation` | validator | one line; a `VALIDATION` entry, `PASS` or `FAIL`, on a `REVIEW` ticket; refuses one without a verify run after the handover, a verdict per acceptance item, or findings on a `FAIL` |
| `kanban_review` | coordinator | one line; `REWORK` needs a `reason`; `DONE` needs a validation `PASS` where `board.json` `review` requires one |
| `kanban_groom` | coordinator | one line, or the Definition of Groomed items still missing |
| `kanban_protocol` | all | one section of `protocol.md` (also the resource `kanban://protocol/<section>`) |
| `kanban_ask` | both | a question card for the developers' vote, with options and an analysis of each ([voting-and-proof.md](voting-and-proof.md)) |
| `kanban_decision_status` | both | a card's options, votes, and whether it passed |
| `kanban_decision` | coordinator | `apply` a passed card; `new` for an `adr`, `design`, or `tier` card |
| `kanban_cost` | coordinator | what the AI work cost, from the session logs: per session, ticket, and kind of agent, context per call, compactions, the calls above the context budget, what filled the coordinator's context ([cost.md](cost.md)) |
| `kanban_team` | both | everyone's claims, expired claims, locks, and worktrees on the shared state ([team.md](team.md)) |
| `kanban_renew` | worker | extends the lease of this ticket's shared claim (`kanban_verify` renews it too) |
| `kanban_lock`, `kanban_unlock` | both | an environment lock before an apply or a deploy, released after |
| `kanban_submit_proof`, `kanban_proof_status` | coordinator | run a story's proof; where its approval stands (requested changes become tasks) |
| others | coordinator | `kanban_create`, `kanban_edit`, `kanban_status`, `kanban_note`, `kanban_state`, `kanban_close`, `kanban_archive`, `kanban_stats`, `kanban_show`, `kanban_flag`, `kanban_finding` |

`.claude/settings.json` lets the board tools run without a prompt. `kanban_verify` is left out because it runs a command from the board; allow it yourself if you want.

## Skills

`skills/kanban-coordinator`, `skills/kanban-worker`, and `skills/kanban-validator` (the validator and the scout, for tools without Claude Code's agent files) are [Agent Skills](https://agentskills.io) (`SKILL.md`). The installer copies them to `.claude/skills/` (Claude Code) and `.agents/skills/` (Codex, Gemini CLI, opencode, and other tools that read the shared folder). A skill's body loads only when its task comes up. That is why `AGENTS.md` keeps only the invariants. Each skill gives the MCP steps and the same steps on the command line.

## Without MCP

Everything still works with `node scripts/kanban/ticket.mjs`. Add `--terse` to every call. Use `context --budget 6000`, `verify`, `handover --json -`, and `review-pack`, which are the same commands the tools run.
