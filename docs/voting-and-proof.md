# Decision votes and story proof

Since 0.11.0 the developers decide what no agent decides, by vote on the web board: answers to questions, ADRs, changed design sources, tier changes, and whether a story is accepted. Each story can carry proof of its acceptance (screenshots and Playwright recordings) that the developers approve. For an agent all of this is a tool call. The rules are in [protocol section 11](kanban/protocol.md#11-decisions-and-story-proof); this page is the setup.

## 1. The team

`upgrade` and `init` create `docs/kanban/team.json` from your git config, with you as its one developer:

```json
{
  "developers": [
    { "id": "alice", "name": "Alice", "email": "alice@example.com", "key": "ssh-ed25519 AAAA..." }
  ],
  "product_owner": "alice",
  "vote_deadline_hours": 72,
  "signing": "ssh"
}
```

Add each teammate with their `id`, `name`, `email` (as in their `git config user.email`), and SSH public `key`. Name the `product_owner`, who breaks ties. Commit the file; the team owns it, and no agent edits it.

| Field | Meaning |
|---|---|
| `developers[].id` | The name on votes. Letters, digits, `.`, `-`, `_`. |
| `developers[].email`, `name` | How the web board knows who you are (your git `user.email` or `user.name`). Or start the board with `--as=<id>`. |
| `developers[].key` | Your SSH public key (`ssh-ed25519 AAAA...`). Votes are signed with it. |
| `product_owner` | Chooses when a vote ties after the deadline. |
| `vote_deadline_hours` | After this, majority decides instead of consensus. |
| `signing` | `ssh`: a vote counts only with a valid signature. `none`: for a trial; any vote file counts. |

## 2. Signing your votes

A vote is a file the web board writes for you in `docs/kanban/votes/`. With `"signing": "ssh"` it is signed with your SSH key, so an agent working in your checkout cannot vote: it cannot make your signature.

1. Use an SSH key for git signing (if you do not already):

   ```sh
   git config --global gpg.format ssh
   git config --global user.signingkey ~/.ssh/id_ed25519.pub
   ```

   The web board signs with `user.signingkey`, or with `--key=<file>`.

2. For a strong guarantee, the key needs you for each use: a hardware key (`ssh-keygen -t ed25519-sk`), or an agent that asks before each signature (`ssh-add -c ~/.ssh/id_ed25519`). A key that signs without asking still keeps out an agent that does not know about it, but not one that runs `ssh-keygen` itself. The Claude Code hook denies `ssh-keygen -Y sign` and writes to `docs/kanban/votes/` for agents.

3. Put the public key in your `team.json` entry. `doctor` checks that every developer has one and that `ssh-keygen` (OpenSSH 8.1 or later; Git for Windows ships it) is on the path.

## 3. Voting

```sh
npm run board:web          # or: node scripts/kanban/board-server.mjs --open
```

The server prints an address with a token (`http://127.0.0.1:4477/#token=...`). Open the board from that address: the page keeps the token for the tab, and only that page can vote.

**Decisions** in the header shows how many cards wait on you. Each card shows the question, the options with the agent's analysis, what it blocks, who voted what, the comments, and the deadline. Vote for an option, or abstain, with a comment. You can change your vote until the coordinator applies the card. The product owner gets a tie-break button when a card ties after the deadline.

Commit `docs/kanban/votes/` with your next change: the merge check reads the votes.

How a card passes (protocol 11.3):

| Voters | Passes |
|---|---|
| One developer | Their vote |
| Two or more | Consensus: everyone voted or abstained, and everyone who chose chose the same option |
| No consensus by the deadline | Majority: the option with more than half of the votes cast |
| A tie, or no vote, by the deadline | The product owner's choice among the leading options |

The coordinator then applies the card (`kanban_decision` with `apply`): the board records the outcome in the blocked tickets' notes, and for an ADR, design, or tier card makes the change.

## 4. Story proof

The coordinator gives a story a `proof_cmd` at grooming: the command that runs its UAT scenarios. When every ticket of the story is done, it calls `kanban_submit_proof`. The run happens in the background (or in CI), and the result shows on the web board: each scenario with its screenshots, video, and trace, and the log.

Approve it, or **Request changes** with what to change. Every developer approves (one developer: you). A request for changes becomes a task under the story; the proof runs again once it is done. **Auto-approve all proof** in the panel header approves every run whose scenarios all passed for you; it never approves a failed run, and never votes on a decision card.

### Playwright

`proof_cmd` runs with `KANBAN_PROOF_DIR` set to the run's folder (`.kanban/proof/<STORY>/<run>/`, not committed). Point Playwright there, and the board shows one scenario per test with its attachments:

```js
// playwright.config.js
const proofDir = process.env.KANBAN_PROOF_DIR;
module.exports = {
  outputDir: proofDir ?? 'test-results',
  reporter: proofDir ? [['list'], ['json', { outputFile: `${proofDir}/report.json` }]] : 'list',
  use: { screenshot: 'on', video: 'on', trace: 'on' },
};
```

A story's `proof_cmd` is then for example `npx playwright test e2e/story-050 --project=chromium`. Take a screenshot at each acceptance step with `await page.screenshot({ path: test.info().outputPath('step-1-wizard.png') })`, or `testInfo.attach(...)`; for a frontend story, a screenshot of the mockup next to the built page makes the review easy.

Any other tool works too: write `.png`, `.jpg`, `.webm`, `.mp4`, or trace `.zip` files into `$KANBAN_PROOF_DIR`, and exit 0 when the scenarios passed. Media written under `board.json` `proof.dir` (default `test-results/`) during the run are collected as well.

### Settings (`board.json` `proof`)

| Key | Default | Meaning |
|---|---|---|
| `required` | `false` | Every story needs approved proof to close, not only stories with a `proof_cmd`. |
| `runner` | `local` | `local`: a background process on the coordinator's machine. `ci`: `ci_cmd` starts a CI job. |
| `ci_cmd` | `null` | With `runner: ci`, the command that starts the proof job. `{story}` and `{run}` are replaced. For example `gh workflow run kanban-proof.yml -f story={story} -f run={run}`, or a `curl` to a Jenkins job with parameters. |
| `dir` | `test-results` | Where the command writes media outside `$KANBAN_PROOF_DIR`. |
| `timeout_minutes` | `30` | A run is stopped after this. |

A CI proof job runs `node scripts/kanban/proof.mjs run <STORY> --run <run> --link <build URL>`, keeps `.kanban/proof/` as the job's artifacts, and commits `docs/kanban/proof/<STORY>.json` to the story's branch. Proof against the deployed environment shows what users will see; a local run is fine for projects without CI.

## 5. The merge check

Commits are never blocked by a decision: the `pre-commit` check only warns. The gate is the merge. `kanban-board.yml` (GitHub Actions) runs on every pull request:

```sh
node scripts/kanban/precommit-check.mjs --ci origin/<base branch>
```

It fails when the change accepts an ADR, changes a `tier_override` or `tiers.json`, or records a new design hash without a card the developers passed; when a card is recorded as passed but its signed votes do not pass it; or when a design file differs from its recorded hash. Make **Kanban board / check** a required status check.

Other CI: run the same command on pull requests, with the full history fetched (`git fetch origin <base>`). Jenkins (multibranch):

```groovy
stage('Kanban merge check') {
  when { changeRequest() }
  steps {
    sh "git fetch --no-tags origin ${env.CHANGE_TARGET}"
    sh "node scripts/kanban/render-board.mjs --check"
    sh "node scripts/kanban/precommit-check.mjs --ci origin/${env.CHANGE_TARGET}"
  }
}
```

## 6. For agents

| Tool | Role | What it does |
|---|---|---|
| `kanban_ask` | worker, coordinator | Raises a question card with options and an analysis of each. |
| `kanban_decision_status` | worker, coordinator | Options, votes, and whether the card passed. |
| `kanban_decision` (`apply`, `new`) | coordinator | Applies a passed card; raises an `adr`, `design`, or `tier` card. |
| `kanban_submit_proof` | coordinator | Runs a story's proof. |
| `kanban_proof_status` | coordinator | Where the proof stands; turns requested changes into tasks. |

There is no tool to vote, approve, or change auto-approve: those happen on the web board only.

## 7. Boards without `team.json`

A board without `docs/kanban/team.json` works as in 0.10: the user answers `decisions_pending` with `decision <DEC-ID> --resolve`, and the `pre-commit` check blocks tier and ADR changes unless the user commits with `KANBAN_ALLOW_TIER_EDIT=1` or `KANBAN_ALLOW_ADR_ACCEPT=1`. Votes, story proof, and the merge check of decisions need the file.
