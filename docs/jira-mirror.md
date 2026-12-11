# Jira mirror (one way)

`scripts/kanban/jira-mirror.mjs` keeps one Jira issue per epic, story, task, bug, and chore of the board, so people who follow the work in Jira see it there. git stays the source of truth: the mirror writes Jira, and never reads anything back. Each issue says so, and the next run overwrites edits made in Jira. It never copies handover text or anything secret.

## What each issue shows

| Jira | From the board |
|---|---|
| Summary | `<ID> <title>` |
| Issue type | `jira.issue_types` by ticket type |
| Status | `jira.statuses` by board status, through the workflow's transitions |
| Labels | `scrum-kanban` (`jira.label`) and `kanban-<ID>`, which is how the mirror finds the issue again |
| Parent | The parent's issue (`jira.parent`, on by default) |
| Points | `jira.points_field`, when set |
| Description | "Edit it in git", the status, points, tier, owner and agent, the parent, and a link to the handover note (`jira.link`) |

## Settings

In `board.json`:

```json
"jira": {
  "site": "https://example.atlassian.net",
  "project": "KAN",
  "api": 3,
  "label": "scrum-kanban",
  "issue_types": { "epic": "Epic", "story": "Story", "task": "Task", "bug": "Bug", "chore": "Task" },
  "statuses": { "BACKLOG": "Backlog", "TODO": "To Do", "IN_PROGRESS": "In Progress", "PAUSED": "To Do", "BLOCKED": "In Progress", "REVIEW": "In Review", "DONE": "Done", "ABANDONED": "Done" },
  "points_field": "customfield_10016",
  "parent": true,
  "link": "https://github.com/example/repo/blob/main/docs/kanban/handovers/{id}.md",
  "include_archived": false
}
```

- `api`: `3` for Jira Cloud, `2` for Jira Data Center.
- `statuses`: each board status to a status name of the project's workflow. A status with no transition to it fails that ticket, and says which statuses are reachable.
- `points_field`: the custom field of story points on your site (Cloud is often `customfield_10016`; check it in the field settings). Leave it out to skip points.
- `include_archived`: also mirror the tickets `archive` moved off the board.

## Credentials

A bot account's token, from CI secrets, never in the repository:

| Jira | Environment |
|---|---|
| Cloud | `JIRA_EMAIL` and `JIRA_API_TOKEN` (an API token of the bot account) |
| Data Center | `JIRA_TOKEN` (a personal access token of the bot account) |
| Either | `JIRA_SITE` overrides `jira.site` |

The account needs to browse, create, edit, and transition issues in the project.

## Running it

```sh
node scripts/kanban/jira-mirror.mjs --dry-run      # what would change; with credentials, compared with Jira
node scripts/kanban/jira-mirror.mjs                # sync
node scripts/kanban/jira-mirror.mjs --only TASK-012
```

It changes only what changed since the last run: a cache of what it sent is kept in `jira-map.json` on the shared state branch ([team.md](team.md)), or in `.kanban/jira-map.json` without one. It exits 1 when a ticket failed, after syncing the others.

Run it from CI on every push to the main branch and to `kanban/state`, and on a timer as a safety net. GitHub Actions:

```yaml
name: Jira mirror
on:
  push:
    branches: [main, kanban/state]
  schedule:
    - cron: '17 * * * *'
concurrency: jira-mirror
jobs:
  mirror:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: main
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: node scripts/kanban/jira-mirror.mjs
        env:
          JIRA_EMAIL: ${{ secrets.JIRA_EMAIL }}
          JIRA_API_TOKEN: ${{ secrets.JIRA_API_TOKEN }}
```

The job writes `jira-map.json` to `kanban/state`, so it needs push rights to that branch (`permissions: contents: write`), and the state branch's own workflow trigger must not start the board checks (see [team.md](team.md) section 2).

Jenkins: a job on a timer (and on pushes to the main branch), with the bot's token as a credential:

```groovy
pipeline {
  agent any
  triggers { cron('H * * * *') }
  stages {
    stage('Jira mirror') {
      steps {
        withCredentials([usernamePassword(credentialsId: 'jira-bot', usernameVariable: 'JIRA_EMAIL', passwordVariable: 'JIRA_API_TOKEN')]) {
          sh 'node scripts/kanban/jira-mirror.mjs'
        }
      }
    }
  }
}
```
