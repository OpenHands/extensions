# GitHub PR Reviewer

Create an automation that reviews GitHub pull requests when a configurable
reviewer is requested or a trigger label is applied.

## Trigger

This skill is activated by:

- `/pr-reviewer:setup`

## Features

- Reviews PRs on demand from a GitHub reviewer request or label event
- Gates each scheduled review on the current head's GitHub-required checks
  before starting an agent, read through the `isRequired` signal, so an optional
  workflow that fails cannot block a mergeable head: a completed `failure`,
  `cancelled`, or `timed_out` required check blocks the review, and a `queued`,
  `in_progress`, or not-yet-reported required check exits with a clear
  waiting-on-checks outcome instead of holding a slot. If the required-check
  signal is unavailable the gate falls back to every current-head check run and
  workflow run, including a workflow that fails before creating any check run
- Dispatches an explicit `all-hands-bot` review request even when required CI is
  red or pending; the CI gate applies to scheduled discovery
- Ignores checks and workflow runs recorded for an obsolete head, so a stale
  failure cannot block the push that fixed it
- Explicit reviewer requests include draft PRs in both event mode and scheduled
  scans; drafts without a request or trigger label remain excluded
- Resumes an outstanding reviewer request on the next scheduled scan once the
  requested head's checks are green, so a request that arrives during CI is not
  lost; the explicit-request event path is kept for event-only deployments
- Reviews open, non-draft PRs that nobody requested on a scheduled scan once
  their current head is green and carries no review yet, keyed by
  repository/PR/head so a repeat scan never duplicates a conversation or review
  and a changed head becomes eligible again
- Examines the whole unrequested backlog on each scheduled scan, while the
  global `max_new_per_run` quota limits only newly created review conversations;
  blocked or pending heads consume no launch slot
- Posts no managed gate comment for an unrequested PR that is merely red or
  pending - the comment answers an explicit request, so a scan over a large
  backlog cannot storm the PRs with comments
- Names the retry the deployment actually has in the waiting comment: a
  scheduled scan where a cron trigger exists, and removing and re-requesting the
  bot where only the event trigger does
- Rewrites its own managed gate comment in place when the retry wording changes,
  so switching a deployment from the event trigger to a cron scan updates the
  outstanding-request explanation instead of leaving the old instruction
- Watches several repositories from a single automation, each with its own state
- Bounds a scheduled scan to a small, configurable number of new review
  conversations across all repositories (default 2), draining the oldest
  outstanding reviewer requests first and reaching the rest on later scans
- Processes each review request or label application idempotently
- Supports re-review by requesting the bot again or re-applying the label. Each
  explicit request refreshes mutable GitHub state (head, PR body, reviews,
  comments, review requests, linked issues, and current-head checks) instead of
  trusting what an earlier turn observed, so a same-head re-review sees a linked
  issue that has since gained or lost readiness, or a check that has since moved.
  Repository analysis already done, such as reading `AGENTS.md`, is retained
- Suppresses stale reviews when the PR head commit changes mid-review
- Hands the agent the reviewed commit already checked out, and removes that
  checkout when the review ends, so nothing accumulates between runs
- Publishes a real pull request review, with inline comments where a finding
  maps to a changed line, and verifies on GitHub that it landed
- Requires live evidence from the real app before approving a user-visible UI
  change when the repository's guidance demands it: unit tests, CSS-token
  assertions, generated mockups, and reconstructed captures cannot substitute.
  Missing evidence yields a COMMENT review that names the gap, so no approval
  and no maintainer handoff
- Ends each published review, publication notice, and error comment with the LLM
  profile and model of the conversation that wrote it:
  `LLM profile: <profile> · Model: <model>`. The deterministic script appends
  the footer, never the agent. With default agent publication, it updates only
  a review whose hidden run marker names that conversation, so automations that
  share a bot account cannot relabel each other's reviews. Opt-in worker
  publication formats the claimed conversation's footer before its durable
  publication intent is saved. The catalog worker records each review's
  server-derived metadata or an explicit `unknown` fallback in its
  automation-scoped KV store before updating the review; only that record,
  never an agent-written footer, establishes
  attribution. It keeps those values if the agent profile changes later; a
  failed lookup is logged and never holds up the verdict or maintainer handoff.
  Failed lookups and uncertain KV writes are reconciled against the saved
  metadata; failure on one review does not prevent the worker from correcting
  other owned reviews.
  The first tuple, including an `unknown` fallback, is retained for that review.
  If KV cannot establish or validate a tuple, the edit is skipped and logged.
  The manual upload flow retries a failed lookup or edit on its next poll
- Posts acknowledgement comments with AI disclosure
- Configurable review tone and polling schedule
- Optional human handoff after an exact-head approval or a maintainer-decision
  scope stop, only when a same-repository closing issue is successfully fetched
  and labeled `priority:medium` or `priority:high`. The scanner ranks the
  configured maintainers by recent commits to changed paths, then by their open
  GitHub review-request count, and requests one without merging the PR. Use at
  least two repository collaborators so a maintainer can author a PR without
  leaving the handoff roster empty.

## Prerequisites

The catalog worker starts each review conversation from the automation's
agent profile, which the server resolves. Its footer reads the model back from
that conversation, so a reused conversation reports the LLM it actually runs,
and takes the LLM profile name from the agent profile while it is still at its
launch revision (`unknown` once the profile has been edited since).
For local ACP profiles, the model is the server's reported session model;
without that metadata it is `unknown`, since the configured override and
`acp-managed` placeholder do not establish which model produced the review.

The manual upload flow reports `default` and the concrete model from the
server settings it already uses to start the conversation. That label describes
the settings source; it does not infer a named profile from the active-profile
pointer.

Set `GITHUB_REVIEWER_TOKEN` in OpenHands Settings -> Secrets. The token
must be able to read the repositories and their contents, read issue events,
write issue comments, and **write pull request reviews** — the review is
published and the optional human reviewer is requested through the pull request
API, so read-only pull request access is not enough.

On OpenHands Cloud and Enterprise, configure this explicit secret even when
GitHub is connected under Settings -> Integrations. Reviewer will not fall back
to the connected account, so a missing secret cannot silently reuse its
identity. The delegated review conversation receives only the configured
Reviewer token secret. Set the requested reviewer to the login returned by
`GET /user` for `GITHUB_REVIEWER_TOKEN`.

### Identity for formal approvals

GitHub does not let a pull request author approve their own pull request. The
identity is the account returned by `GET /user` for the Reviewer credential,
not the secret's name. For a formal `APPROVED` review, that account must differ
from the PR author and from the Developer identity. A dedicated GitHub bot
account with its own token works; a second human is not required. Give that
account pull-request write access to each connected repository, and save its
token as `GITHUB_REVIEWER_TOKEN`. Developer uses `GITHUB_DEVELOPER_TOKEN`.
The provisioned Developer and Reviewer workers require these explicit secrets;
they do not fall back to the connected GitHub account. This worker resolves its
credential through `GET /user`; GitHub App installation tokens are not supported
unless that identity check succeeds. App-token creation and renewal are not
managed by this integration.

If Reviewer and the PR author resolve to the same GitHub login, the worker
stops before starting a review, reports the identity conflict, and leaves the
trigger pending. It does not turn an attempted approval into a `COMMENTED`
review. Verify the identity with the `curl` check above; changing the secret
name alone does not change the account. After saving the Reviewer token,
reapply the trigger label or request Reviewer again to start a fresh run.

## Quick Start

Ask OpenHands for either trigger mode:

> "Set up a PR review automation for my `myorg/backend` and `myorg/frontend`
> repos when `all-hands-bot` is requested, using concise reviews."

After setup, request the configured bot on a pull request to queue a review. To
request another review later, request the bot again. Scheduled installations
can instead use a configured label and re-apply it for another review.

## Untrusted heads

A pull request from a fork, or from an author without write access to the
repository, is still reviewed, but that review never runs the pull request's
code and reads repository guidance from the base branch.
See [SKILL.md](SKILL.md#untrusted-heads).

## See Also

- [SKILL.md](SKILL.md) - Full setup workflow reference

## Opt-in worker publication

Legacy agent publication is the default. With `structured_publication: true`,
`worker.py` publishes the agent's JSON result, validating `head_sha`,
`code_assessment` (`clean`, `material_findings`, `inconclusive`),
`merge_readiness` (`ready`, `blocked`, `unknown`), summary, findings, and evidence.
It chooses the event and footer. Only clean, ready results approve;
the authenticated Reviewer identity must differ from the PR author. A
self-authored PR stops with an identity error before publication. Missing merge
requirements are not code defects.
**This mode puts findings in the body, not inline threads.**

The publisher appends the claimed conversation's profile/model metadata before
saving its publication intent. Receipt recovery uses that saved body, so a later
profile edit cannot relabel the review. An unavailable metadata read is logged
and leaves publication and handoff available.

### Operator prerequisites

Keep disabled until you verify these prerequisites; setup is not automatic.

- Bundle `publication.py`. Run periodic scans alongside event intake. Both recover
  finished conversations before selecting new work.
- Set `REVIEW_COORDINATION_AUTOMATION_ID` to the same namespace for both automations,
  plus `REVIEW_COORDINATION_API_KEY` (a user-authorized automation API key) and
  `AUTOMATION_API_URL`. The API must support `automation_id` user auth, metadata
  versions, create-if-absent, and writes conditional on the stored version. The
  run's automation-scoped KV JWT (key-value storage token) is insufficient.
  Unsupported APIs stop publication.
- Set `review_read_token_secret` and `review_profile_read_only: true` only after
  independently verifying profile/sandbox isolation. This flag **does not enforce
  isolation**. Agents must have read-only GitHub access, no publisher/coordination
  credentials, and no write-capable MCP tools. The separate read token needs
  pull-request, repository-content, and linked-issue read access; the worker
  also needs issue read access to check handoff priority. Never add the coordination key to
  the agent profile.
- Verify Agent Server exposes execution status and
  `/api/conversations/{id}/agent_final_response` returning `response`. Only
  `finished` results are used; no workspace-file transport is supported.
- Set `scan_window: true` for the VM's rotating discovery window of ten unrequested
  PRs. Explicit candidates bypass this window. Automatic maintainer handoff for
  both approvals and scope stops requires a successfully fetched same-repository
  closing issue labeled `priority:medium` or `priority:high`. Missing links,
  missing priority labels, low/normal priorities, unresolved references, and PR
  references do not qualify. One qualifying issue permits handoff even when
  other references are low-priority or missing. Non-404 lookup errors propagate
  without requesting a review. Existing manual review requests are unchanged.

### Recovery and limits

Time-limited locks (leases) coordinate work for each repository/PR/reviewer.
The head, latest request and label events, and latest non-bot clarification
identify a work version (generation) across triggers.

Intent is recorded before POST. Lost responses/receipts trigger a search by
exact marker, account, and head. **An empty search never
permits retrying an uncertain POST.** Completed/rejected generations stay recorded.
Missing/failed starts are held for inspection, including records left in
`starting` after a crash. Inspect the recorded conversation ID and server status
before repairing the record; do not blindly restart a possibly running agent.
Invalid/stale results wait for new work. Handoff intent is retained: crashes during handoff require operator
reconciliation. Inspect shared `review-work-*` records before manual repair.
Never delete uncertain POST intents just because a review is not yet visible.

Publication is **not guaranteed exactly once**. GitHub cannot reject a review POST
based on an expired lease or require the head to remain unchanged. The worker pins
`commit_id` and rechecks the head, but a push can still race the POST. JSON validation
cannot prove that written evidence claims are true.
