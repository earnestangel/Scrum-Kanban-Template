# Many developers on one board

Since 0.12.0 several developers, each with their own coordinator session and workers, share one board. Everything goes through git; there is no service to run. The rules are in [protocol section 12](kanban/protocol.md#12-many-developers); this page is the setup.

## 1. Every clone: the merge drivers

```sh
node scripts/kanban/git-setup.mjs          # once per clone; the installer runs it for you
node scripts/kanban/git-setup.mjs --check  # doctor runs this
```

git does not take merge drivers from the repository, so every developer runs it once. It registers the drivers named in `.gitattributes` (the installer writes those lines):

| File | When both branches changed it |
|---|---|
| `board.json`, `board-archive.json`, `design.json` | Merged ticket by ticket, field by field. A field both sides changed takes the later change, and the merge prints which. |
| Handover notes | Both sides' new entries are kept, in time order. Both rewrote the STATE block: yours is kept, and the merge says so. |
| `HANDOVERS.md` | Both sides' lines. |
| `BOARD.md` | Yours during the merge; the `post-merge` hook renders it again. Commit it. |

A merge done on the git host (a pull request's merge button) does not run these drivers. When the host reports a conflict in a board file, merge the base branch into yours locally (`git merge origin/main`), which resolves it, and push.

## 2. Once per board: the shared state

The coordinator runs:

```sh
node scripts/kanban/ticket.mjs share init --agent <name> --model <model-id>              # on origin/kanban/state
node scripts/kanban/ticket.mjs share init --local --worktrees --agent <name> --model <id> # one machine, a worktree per claim
```

It writes `"shared"` into `board.json` and creates the `kanban/state` branch, with ID counters that follow the IDs the board has used. Commit `board.json`.

| `board.json` `shared` | Default | Meaning |
|---|---|---|
| `branch` | `kanban/state` | The branch that holds claims, locks, worktrees, counters, and the Jira map. |
| `remote` | `origin` | Where it is shared; `null` for one machine (the worktrees of one clone). |
| `lease_hours` | `2` | How long a claim or a lock lives without renewal. |
| `wip_per_developer` | `wip_limit` | Tickets in progress per developer. |
| `wip_team` | none | Tickets in progress for the whole team. |
| `worktrees` | `false` | Every claim gets its own git worktree. |
| `worktree_dir` | `<checkout>.worktrees` | Where the worktrees go. |

**On the git host:**
- Every developer can push to `kanban/state`. Protect it against force pushes and deletion.
- Exclude it from CI builds: every claim, renewal, and lock is a push. GitHub Actions: `branches-ignore: [kanban/state]`. Jenkins multibranch: exclude it in the branch source (for example the filter `* !kanban/state`). Bitbucket Pipelines: no pipeline for that branch.
- `kanban/state` is a normal branch (`refs/heads/`), because some hosts refuse pushes to other refs.

## 3. Working together

- **Claims.** A claim is recorded on `kanban/state` first. It is refused when another developer's agent holds the ticket, when its files overlap the files of another live claim (`context.files`; globs compare by their folder part), or past the WIP limits.
- **Leases.** A claim lives `lease_hours`. `verify` renews it; `renew <ID>` (MCP `kanban_renew`) on a long stretch without verify. A handover releases it. When an agent stops without a handover, its claim expires, the brief lists it, and any coordinator frees it with `recover <ID>`.
- **IDs.** `create` and `decision new` take the next number from the shared counter, so IDs never collide.
- **Locks.** `lock <name> --for <ID>` (MCP `kanban_lock`) before an apply, a deploy, or anything one ticket at a time; `unlock <name>` after. The brief lists the locks held.
- **Who does what.** `ticket.mjs team` (MCP `kanban_team`), and the session brief, list every live claim with its developer, expired claims, locks, and worktrees.
- **Decisions and proof.** Votes stay in `docs/kanban/votes/`, one file per developer, so they merge without conflicts ([voting-and-proof.md](voting-and-proof.md)).

## 4. Worktrees: several agents of one developer

With `worktrees` on (or `claim --worktree`), a claim makes a git worktree on `feature/<ID>-<slug>` (`fix/` for a bug, `chore/` for a chore) in `<checkout>.worktrees/<ID>`, copies the board and the scripts as they are now into it, and claims there. The claim's answer says "Work in <path>": the worker runs its commands from there and edits only files there.

The board commands for that ticket (`context`, `show`, `verify`, `handover`, `review-pack`, `review`, `renew`, `recover`), run from the main checkout, run in its worktree. The Claude Code hooks check a file against the board of the checkout it is in.

When the ticket is `DONE`, merge its branch (the merge drivers take care of the board files), then remove the worktree: `ticket.mjs worktree <ID> --remove`. git refuses to remove a worktree with changes that are not committed; the branch always stays.

## 5. Jira

A one-way mirror to Jira: [jira-mirror.md](jira-mirror.md).
