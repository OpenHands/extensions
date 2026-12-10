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
`GITHUB_DEVELOPER_TOKEN`, and none of the deployment's MCP servers.
`AGENT_SECRET_NAMES` is an allow-list, so the rest of the secret store stays out
of reach of a conversation whose instructions came from an issue. Set it to `[]`
for public repositories if you would rather it held nothing.

The agent commits, pushes its branch, and opens the pull request itself, so it
appears as soon as the agent stops instead of waiting for the next poll. The
script verifies that on GitHub rather than trusting the agent's word, and opens
the pull request itself when the agent did not - a failed push or a dead
conversation never loses the work. `origin` carries no credential, so each GitHub
command has to name `GITHUB_DEVELOPER_TOKEN`, which the SDK injects only
into a command that mentions it and masks in the output.

## Two setup paths

The `/issue-to-pr:setup` conversation substitutes the constants at the top of
`scripts/main.py` and uploads the result. The catalog entry
(`automations/catalog/github-issue-to-pr/`) ships the same script unmodified as
a **bundle** and renders a `config.json` beside it from the setup form, which the
script loads over those constants. Both paths produce the same automation: a
tarball the automation service runs on a cron, not a prompt handed to an agent.

## Prerequisites

Set `GITHUB_DEVELOPER_TOKEN` in OpenHands Settings -> Secrets. The token
must be able to read the repositories, read and write issues (for the progress
comments), **write contents** (to push the branch), **write pull requests**, and
carry the **`workflow` scope** - an issue asking for a CI change makes the agent
touch `.github/workflows/`, and GitHub rejects the entire push from a token
without it.

Developer uses this explicit token secret in Cloud and Enterprise too; it does
not fall back to the connected GitHub account. Reviewer uses the separate
`GITHUB_REVIEWER_TOKEN`. The GitHub actors behind those tokens must differ for
formal approvals. A dedicated bot account is sufficient; a second human is not
required. Reviewer verifies its authenticated login against each PR author.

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

## Catalog worker guidance

The catalog worker (`scripts/worker.py`) asks Developer to read repository and
scoped `AGENTS.md` instructions and invoke relevant available Skills. If the
trusted runtime supplies non-empty `AUTOMATION_ODD_GUIDANCE`, it appends that
guidance to both initial implementation and PR revision prompts. When absent,
no ODD section is added. This requests Skill use; it does not attach Skills
through per-conversation SDK launch additions.

This prompt behavior is recovered from checkpoint
`54b2e3ff0ac570b63012f411746728855a2e9f68` (parent
`6e2837f642bd0e3655e95c548e5ae2170444bb10`). The existing shared dispatcher,
workspace behavior and dependency setup are retained. No historical Reviewer or
Feedback Bridge changes are imported by this recovery.
