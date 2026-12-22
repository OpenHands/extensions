# GitHub Issue to PR

Create an automation that implements GitHub issues when a configurable trigger
label is applied, and opens the pull request for you.

## Trigger

This skill is activated by:

- `/issue-to-pr:setup`

## Features

- Implements an issue on demand by watching for a GitHub label event
- Watches several repositories from a single automation, each with its own state
- Processes each label application exactly once, with persistent state
- Re-runs on demand by removing and re-applying the label, on a fresh branch
- Clones the default branch for the agent, and removes the clone when the task
  ends, so nothing accumulates between runs
- Lets the agent open the pull request, and opens it in Python when the agent did not
- Opens draft pull requests by default, titled `[#42] <issue title>`, with the
  agent's summary and `Closes #42` in the body
- Comments on the issue when work starts, when it finishes, and when it does not
- Posts the agent's answer instead of a pull request when it made no changes
- Caps how many conversations one poll starts, so a labelled backlog does not
  start dozens at once

## What the agent is told, and what it can reach

The prompt names the repository, the issue number and title, and its URL. The
agent fetches the description, the discussion, and anything they link to itself -
a copy pasted at dispatch would already be stale, and it would stop where the
issue's own text stops.

Reading that needs credentials, so the conversation is handed exactly one secret,
`GITHUB_PERSONAL_ACCESS_TOKEN`, and none of the deployment's MCP servers.
`AGENT_SECRET_NAMES` is an allow-list, so the rest of the secret store stays out
of reach of a conversation whose instructions came from an issue. Set it to `[]`
for public repositories if you would rather it held nothing.

The agent commits, pushes its branch, and opens the pull request itself, so it
appears as soon as the agent stops instead of waiting for the next poll. The
script verifies that on GitHub rather than trusting the agent's word, and opens
the pull request itself when the agent did not - a failed push or a dead
conversation never loses the work. `origin` carries no credential, so each GitHub
command has to name `GITHUB_PERSONAL_ACCESS_TOKEN`, which the SDK injects only
into a command that mentions it and masks in the output.

## Two setup paths

The `/issue-to-pr:setup` conversation substitutes the constants at the top of
`scripts/main.py` and uploads the result. The catalog entry
(`automations/catalog/github-issue-to-pr/`) ships `scripts/worker.py` alongside
`scripts/main.py` as a **bundle** and renders a `config.json` beside it from
the setup form.

### Revision triggers in the catalog bundle (`worker.py`)

When an open pull request already exists on `{branch_prefix}-{number}` for an
open issue, the catalog `worker.py` scanner dispatches a revision turn on that
existing pull request and branch (deduplicated per `{issue_number}:{head_sha}`
so repeated scans never start a second revision for the same head, and a moved
head requires a fresh trusted verdict) when either:

- The PR's exact current head (`commit_id == head.sha`) has a non-dismissed,
  submitted native GitHub review (`COMMENTED`, `APPROVED`, or
  `CHANGES_REQUESTED`) authored by the configured trusted reviewer account
  (`trigger_reviewer`, default `all-hands-bot`) whose latest canonical trailing
  verdict line (ignoring any `LLM profile: ... · Model: ...` provenance footer)
  is `🔄 CHANGES REQUESTED`. Dismissed/pending reviews, reviews from other
  accounts, reviews on earlier heads, and non-negative canonical verdicts
  (`✅ APPROVED`, `🛑 MAINTAINER DECISION REQUIRED`, or `⏸ INCONCLUSIVE`) do
  not trigger a revision.
- Or the exact current head carries a failing (`failure` or `error`)
  `software-factory/review` commit status.

Reading PR reviews uses the developer automation's existing GitHub token and
identity with no new secrets or token scopes.

## Prerequisites

Set `GITHUB_PERSONAL_ACCESS_TOKEN` in OpenHands Settings -> Secrets. The token
must be able to read the repositories, read and write issues (for the progress
comments), **write contents** (to push the branch), **write pull requests**, and
carry the **`workflow` scope** - an issue asking for a CI change makes the agent
touch `.github/workflows/`, and GitHub rejects the entire push from a token
without it.

The automation runtime must have `git` available; the script clones, commits, and
pushes with it.

## Quick Start

Ask OpenHands:

> "Set up an issue-to-PR automation for my `myorg/backend` repo using the
> `openhands` label."

After setup, apply the configured label to an issue to queue an implementation.
To ask for another attempt later, remove and re-apply the label.

## See Also

- [SKILL.md](SKILL.md) - Full setup workflow reference
- [references/state-schema.md](references/state-schema.md) - State document and
  task lifecycle
