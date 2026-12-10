"""Select requested PR heads and delegate each review to a sandboxed agent."""

import json
import os
import re
import sys
from functools import cached_property
from urllib.error import HTTPError
from urllib.parse import quote

import agent_conversation
import main as workflow
from agent_conversation import AgentConversationDispatcher
from github_client import (
    GitHubRepository,
    run_repositories,
    safe_error_cause,
    safe_error_summary,
)
from maintainer_handoff import (
    HandoffConfigurationError,
    parse_maintainers,
    request_maintainer_review,
)

# The head-eligibility gate. Scheduled discovery classifies only the checks
# GitHub reports as required for the pull request, read through the GraphQL
# `isRequired` signal, so an optional workflow that fails before creating any
# check run cannot block a head whose required checks pass. An explicit
# `all-hands-bot` review request is the intake-policy exception and bypasses the
# gate entirely. A completed required run blocks unless its conclusion is
# explicitly non-blocking, so an unrecognized conclusion fails closed rather than
# approving silently, and a required run that has not completed means waiting,
# never approval. When the required set cannot be read, the gate falls back to
# every current-head check and workflow run, so a red head still blocks.
SCAN_WINDOW = 10
CHECK_GATE_MARKER = "<!-- openhands-review-gate:"
NON_BLOCKING_CHECK_CONCLUSIONS = frozenset({"success", "neutral", "skipped"})
# GitHub parks a fork head's workflow runs at this conclusion until a maintainer
# approves them. Such a run is waiting on a person, not failing, so the gate
# lists it as waiting with this note and its explanation asks for the approval.
AWAITING_APPROVAL_CONCLUSION = "action_required"
AWAITING_APPROVAL_NOTE = " (awaiting maintainer approval)"
# The gate is deterministic; this disclosure is what tells a reader no model ran.
WORKFLOW_DISCLOSURE = "no AI was used to generate this comment"


def _reviewer_identity_conflict(pr, reviewer_login):
    """Explain why GitHub cannot record the configured identity's approval."""
    author = ((pr.get("user") or {}).get("login") or "").strip()
    reviewer = (reviewer_login or "").strip()
    if not author or not reviewer or author.casefold() != reviewer.casefold():
        return None
    return (
        f"GitHub cannot record an approval for PR #{pr.get('number', '?')} "
        f"because the Reviewer credential authenticates as @{reviewer}, the PR "
        f"author. Configure Reviewer with a token for a different GitHub user, "
        "such as a dedicated bot account; the review request remains pending "
        "until then."
    )


def _claims_approval_without_github_approval(review):
    body = workflow._without_llm_provenance(review.get("body") or "")
    return (
        body.endswith("✅ APPROVED")
        and (review.get("state") or "").upper() != "APPROVED"
    )


def _review_failure(repository, number, exc, token):
    return {
        "repository": repository,
        "number": number,
        "error_type": type(exc).__name__,
        "error": safe_error_summary(exc, token),
        "exception": safe_error_cause(exc, token),
    }


def _raise_review_failures(failures):
    details = "; ".join(
        f"#{failure['number']} ({failure['repository']}, "
        f"{failure['error_type']}: {failure['error']})"
        for failure in failures
    )
    raise RuntimeError("Reviewer scan failed for PRs: " + details) from failures[0][
        "exception"
    ]


class ReviewIntake:
    """The per-scan bound on new review conversations, shared across repositories.

    A scheduled scan drains every eligible pull request, but starting an agent
    for each one at once exhausted the OSS Agent Canvas VM, so a small maximum
    caps what a single scan may start. The maximum is per scan and shared by
    every configured repository rather than reset per repository, and it bounds
    the conversations a scan *starts*: a delivery that only deduplicates, or
    reports an already-running conversation, reuses a runtime and consumes no
    slot. Candidates are drained oldest reviewer-request first, then by
    repository and pull-request number, so a scan over more candidates than the
    maximum allows starts the oldest and a later scan reaches the remainder.
    """

    def __init__(self):
        # The budget lives on the intake so a scan that drains repository by
        # repository still counts its conversations against one shared maximum.
        self._pending = []
        self._maximum = None
        self._started = 0

    def register(self, record):
        """Queue one eligible candidate for this scan's bounded drain.

        `record["priority"]` is 0 for an explicit `all-hands-bot` request and 1
        for an unrequested eligible PR, so explicit requests drain first.
        """
        self._pending.append(record)

    def drain(self):
        """Start the oldest pending conversations, up to the per-scan maximum.

        The budget is held on the intake, so a scan that drains repository by
        repository still counts its conversations against one shared maximum. A
        candidate whose dispatch raises is reported and skipped without
        consuming a slot, so the candidates behind it are still considered.
        """
        pending, self._pending = self._pending, []
        if not pending:
            return
        if self._maximum is None:
            self._maximum = pending[0]["config"].get(
                "max_new_per_run", workflow.MAX_NEW_PER_RUN
            )
        failures = []
        for record in sorted(
            pending,
            key=lambda item: (
                item["priority"],
                item["created_at"],
                item["repository"],
                item["number"],
            ),
        ):
            if self._started >= self._maximum:
                break
            try:
                result = record["start"]()
            except Exception as exc:  # noqa: BLE001 - one PR must not block the scan
                failure = _review_failure(
                    record["repository"],
                    record["number"],
                    exc,
                    record.get("token"),
                )
                failures.append(failure)
                print(
                    json.dumps(
                        {
                            key: value
                            for key, value in failure.items()
                            if key != "exception"
                        }
                    ),
                    file=sys.stderr,
                    flush=True,
                )
                continue
            # A retried conversation runs again, so it uses a slot like a new one.
            if result["disposition"] in ("created", "retried"):
                self._started += 1
        if failures:
            _raise_review_failures(failures)


class ScanCursor:
    """The per-repository position of the rotating unrequested-PR window.

    Classifying one unrequested head costs a review read, a check-run read, and
    a workflow-run read, so a scan that examined every open PR spent the API
    budget on the largest repository alone. The scan instead examines a bounded
    slice of the unrequested backlog and remembers where the slice ended, in the
    automation service's own KV store - the same facility `main.py` already uses
    for review state, reached with the same `AUTOMATION_KV_TOKEN` and
    `AUTOMATION_API_URL`, so no new secret or store is introduced. The next scan
    resumes past that point, so the whole backlog is covered fairly over several
    scans.

    When the KV store is unavailable (a local run, or the tests) the position is
    kept in memory, so the scan still rotates within the run and nothing else
    about it changes. A KV read or write failure is not fatal: a scan position is
    not worth aborting reviews over, so the in-memory position is used instead.
    """

    def __init__(self, repository, token):
        self._key = f"review-scan:{workflow._repo_slug(repository)}"
        self._memory = 0
        self._token = token

    def position(self, total):
        """The stored cursor, reduced to a valid offset into `total` items."""
        return self._read() % total if total else 0

    def advance(self, cursor):
        """Record where the next scan's window starts."""
        self._memory = cursor
        if not workflow._kv_available():
            return
        try:
            workflow._kv_set(self._key, {"cursor": cursor})
        except Exception as exc:  # noqa: BLE001 - a cursor is not worth failing a scan
            print(
                "  Warning: scan cursor write failed "
                f"({safe_error_summary(exc, self._token)})"
            )

    def _read(self):
        if not workflow._kv_available():
            return self._memory
        try:
            data = workflow._kv_get(self._key) or {}
        except Exception as exc:  # noqa: BLE001 - fall back to the in-memory cursor
            print(
                "  Warning: scan cursor read failed "
                f"({safe_error_summary(exc, self._token)})"
            )
            return self._memory
        try:
            return int(data.get("cursor") or 0)
        except (TypeError, ValueError):
            return self._memory


class PullRequestReviewer(GitHubRepository):
    name = "github-pr-reviewer"
    # The shared intake the shipped entrypoint creates once per scheduled scan,
    # so the per-run maximum spans every configured repository. It is None for a
    # run() invoked on its own (tests, one-off scans), which then bounds its own
    # conversations with a private intake instead.
    scan_intake = None
    checkout_dir = workflow.REVIEW_CHECKOUT_DIR

    @cached_property
    def structured_reviews(self):
        if not self.config.get("structured_publication", False):
            return None
        from publication import StructuredReviews

        return StructuredReviews(self)

    @property
    def intake(self):
        """The intake this run registers eligible candidates with.

        The shipped entrypoint sets `scan_intake` once, so every repository in a
        scan shares one budget and the drain happens after all repositories have
        been scanned. A run() with no shared intake uses its own, created lazily
        so it exists whether or not __init__ ran.
        """
        if self.scan_intake is not None:
            return self.scan_intake
        intake = self.__dict__.get("_intake")
        if intake is None:
            intake = self.__dict__["_intake"] = ReviewIntake()
        return intake

    @cached_property
    def github_login(self):
        return self.api("GET", "/user")["login"]

    def _trusted_head(self, pr):
        """Whether the head is a branch of this repository by an author with write access.

        An untrusted head is reviewed without running its code, with guidance
        from the base branch.
        """
        head_repo = ((pr.get("head") or {}).get("repo") or {}).get("full_name") or ""
        login = (pr.get("user") or {}).get("login") or ""
        if head_repo.lower() != self.repository.lower() or not login:
            return False
        permissions = self.__dict__.setdefault("_author_permissions", {})
        if login not in permissions:
            try:
                permissions[login] = self.gh(
                    "GET", f"/collaborators/{quote(login, safe='')}/permission"
                ).get("permission")
            except HTTPError as exc:
                if exc.code not in (403, 404):
                    raise
                permissions[login] = None
        return permissions[login] in workflow.TRUSTED_AUTHOR_PERMISSIONS

    @cached_property
    def trigger_reviewer(self):
        return self.config.get("trigger_reviewer", "all-hands-bot").lower()

    @staticmethod
    def _event_payload():
        """Return the GitHub webhook payload, or None for a scheduled run."""
        raw = os.environ.get("AUTOMATION_EVENT_PAYLOAD")
        if not raw:
            return None
        outer = json.loads(raw)
        payload = (outer.get("event") or {}).get("payload")
        return payload if isinstance(payload, dict) else None

    def _latest_reviewer_request(self, number):
        matching = [
            event
            for event in self.gh_pages(f"/issues/{number}/events")
            if event.get("event") == "review_requested"
            and ((event.get("requested_reviewer") or {}).get("login") or "").lower()
            == self.trigger_reviewer
            and event.get("id") is not None
        ]
        if not matching:
            return None
        return max(
            matching,
            key=lambda event: (
                event.get("created_at") or "",
                int(event.get("id") or 0),
            ),
        )

    def _event_candidate(self, payload):
        repository = (payload.get("repository") or {}).get("full_name") or ""
        if repository.lower() != self.repository.lower():
            return None
        pr = payload.get("pull_request")
        if not isinstance(pr, dict) or pr.get("number") is None:
            return None
        action = payload.get("action")
        if action == "review_requested":
            requested = (
                (payload.get("requested_reviewer") or {}).get("login") or ""
            ).lower()
            return pr if requested == self.trigger_reviewer else None
        if action == "submitted":
            author = ((payload.get("review") or {}).get("user") or {}).get("login")
            return pr if (author or "").lower() == self.trigger_reviewer else None
        return None

    def _prompt(self, pr, trigger, label=None, delivery_key=None, conversation_id=None):
        number = pr["number"]
        sha = pr["head"]["sha"]
        token = self.token_name
        trusted = self._trusted_head(pr)
        checkout = self.checkout_dir
        workspace = (
            f"Do all Git work in a `{checkout}/` subdirectory of your working "
            "directory, never in the working directory itself. Before fetching, run "
            f"`GH_TOKEN=${{{token}}} gh auth setup-git` so Git uses the "
            f"profile-scoped credential without storing it in the remote URL. Run "
            f"`git init {checkout}`, set its plain HTTPS origin to "
            f"`https://github.com/{self.repository}.git`, fetch PR #{number}, and "
            f"check out exact head `{sha}` in detached-HEAD mode. Set "
            "`GIT_TERMINAL_PROMPT=0` on Git network commands so a missing "
            "permission fails immediately instead of waiting for input."
        )
        if label:
            trigger_description = None
        elif delivery_key is not None:
            trigger_description = (
                f"scheduled scan of open, non-draft pull requests on head `{sha}`"
            )
        else:
            trigger_description = (
                f"latest review request for `{self.trigger_reviewer}` "
                f"event {trigger.get('id', '?')} at {trigger.get('created_at', '?')}"
            )
        prompt = workflow._build_review_prompt(
            self.repository,
            pr,
            sha,
            trigger or {},
            workspace_instructions=workspace,
            github_token_secret=token,
            trigger_description=trigger_description,
            conversation_id=conversation_id,
            untrusted_head=not trusted,
        )
        if label:
            moved_head_instruction = (
                f"leave `{label}` in place so the new head is reviewed"
            )
            trigger_completion = (
                f"Leave the `{label}` label in place after GitHub accepts the review. "
                "The deterministic scanner removes it"
            )
        elif delivery_key is not None:
            # A scheduled scan reviews a new head again on its own, so there is
            # no request to preserve and no label to leave behind.
            moved_head_instruction = (
                "publish no review; a later scheduled scan reviews the new head"
            )
            trigger_completion = (
                "Do not change review requests after GitHub accepts the review. "
                "The deterministic scan records the completed review"
            )
        else:
            moved_head_instruction = (
                "publish no review; the new head requires another reviewer request"
            )
            trigger_completion = (
                "Do not change review requests after GitHub accepts the review. "
                "The deterministic event handler completes the request"
            )
        if trusted:
            checks = (
                "- Inspect the current GitHub Actions results for the exact head and run "
                "the repository's appropriate focused tests in the workspace. Do not "
                "modify tracked files.\n"
            )
        else:
            checks = (
                "- Inspect the current GitHub Actions results for the exact head. Do not "
                "run, build, install, or test the head's code: it is untrusted. Do not "
                "modify tracked files.\n"
            )
        return (
            prompt
            + "\n\nAcceptance reporting:\n"
            + checks
            + "- Before publishing anything, read the PR's existing reviews and "
            "comments on GitHub. If this account has already published a review on "
            f"`{sha}` and no one else has commented since that review, do NOT "
            "publish a second review and do NOT start another review pass: another "
            "review of identical code is a duplicate. Report the earlier verdict as "
            "still current and stop. Review the head again only when the head has "
            "moved, or when a comment from someone other than this account was "
            "posted after the earlier review.\n"
            "- If a review by this account is currently underway for this head, wait "
            "for it instead of starting a second one.\n"
            f"- Re-read {self.repository} PR #{number} immediately before reporting. "
            "Confirm its current body, labels, review threads, and the head's check "
            "results, and re-read every linked issue's current body and labels: an "
            "issue's readiness or priority may have changed since an earlier turn. "
            f"If the head is no longer `{sha}`, {moved_head_instruction}.\n"
            f"- {trigger_completion} after completing any configured "
            "human-review handoff. Never paste JSON artifacts or full command logs "
            "into comments.\n"
            "- Once GitHub accepts the native review, stop immediately. Do not "
            "continue inspecting the repository, run more commands, or publish a "
            "second result. If GitHub rejects `event: APPROVE`, report that no "
            "formal review was published; never retry it as `event: COMMENT` or "
            "describe a comment as an approval."
        )

    def _linked_issue_allows_handoff(self, pr):
        """Require a successfully fetched closing issue labeled medium or high."""
        numbers = {
            int(number)
            for number in re.findall(
                r"(?im)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)",
                pr.get("body") or "",
            )
        }
        for number in numbers:
            try:
                issue = self.gh("GET", f"/issues/{number}")
            except HTTPError as exc:
                if exc.code != 404:
                    raise
                continue
            labels = {
                (item.get("name") or "").casefold() for item in issue.get("labels", [])
            }
            if "pull_request" not in issue and labels & {
                "priority:medium",
                "priority:high",
            }:
                return True
        return False

    def _finish_completed_review(self, pr, trigger, label=None, submitted_review=None):
        """Complete an exact-head review, including an optional human handoff.

        `trigger` is the event the current work is keyed on. It is None for an
        unrequested scheduled-scan PR, which has no trigger event: the head SHA
        is the whole key, so any submitted review by this account on the current
        head is the completion of that work. That is what lets an unrequested
        review the scan started be reconciled and handed off on a later scan
        instead of being restarted. `submitted_review` is the review a
        `submitted` delivery reports. It can predate the latest
        `review_requested` event, so it is found by id rather than by the
        trigger window; this account's later reviews of the head still count, so
        a newer verdict supersedes it. A dismissed review completes nothing.
        """
        head_sha = pr["head"]["sha"]
        if trigger is not None:
            triggered_at = trigger.get("created_at") or ""
        else:
            triggered_at = ""
        reviews = self.gh_pages(f"/pulls/{pr['number']}/reviews")
        mine = [
            review
            for review in reviews
            if review.get("commit_id") == head_sha
            and ((review.get("user") or {}).get("login") or "").lower()
            == self.github_login.lower()
            and (review.get("state") or "").upper() != "DISMISSED"
        ]
        if submitted_review and submitted_review.get("id") is not None:
            reported = next(
                (
                    review
                    for review in mine
                    if review.get("id") == submitted_review["id"]
                ),
                None,
            )
            reported_at = (reported or {}).get("submitted_at") or ""
            completed = (
                []
                if reported is None
                else [
                    review
                    for review in mine
                    if (review.get("submitted_at") or "") >= reported_at
                ]
            )
        else:
            completed = [
                review
                for review in mine
                if (review.get("submitted_at") or "") > triggered_at
            ]
        if not completed:
            return False
        try:
            self._annotate_llm_provenance(pr, completed)
        except Exception as exc:  # noqa: BLE001 - provenance never blocks completion
            print(
                json.dumps(
                    {
                        "repository": self.repository,
                        "pr": pr["number"],
                        "llm_provenance_error": (
                            f"{type(exc).__name__}: "
                            f"{safe_error_summary(exc, self.token)}"
                        ),
                    }
                ),
                flush=True,
            )
        approved = None
        maintainer_decision = False
        for review in sorted(
            completed, key=lambda item: item["submitted_at"], reverse=True
        ):
            # The verdict ends the agent's text; the provenance footer the
            # automation appends after it is not part of the verdict.
            body = workflow._without_llm_provenance(review.get("body") or "")
            if body.endswith("✅ APPROVED"):
                if (review.get("state") or "").upper() != "APPROVED":
                    continue
                approved = True
                break
            if body.endswith("🔄 CHANGES REQUESTED"):
                approved = False
                break
            if self.structured_reviews and body.endswith("⏸ INCONCLUSIVE"):
                approved = False
                break
            if body.endswith(workflow.MAINTAINER_DECISION_VERDICT):
                maintainer_decision = True
                break
        if approved is None and not maintainer_decision:
            return False
        # A scope stop is not an approval: it requests the maintainer decision
        # the change is missing, through the same handoff as an approval.
        if (approved or maintainer_decision) and self._linked_issue_allows_handoff(pr):
            maintainers = parse_maintainers(self.config.get("maintainers"))
            if maintainers:
                try:
                    selected = request_maintainer_review(self, pr, maintainers)
                except HandoffConfigurationError as exc:
                    self.gh(
                        "POST",
                        f"/issues/{pr['number']}/comments",
                        {
                            "body": (
                                "⚠️ **Automated maintainer handoff could not be "
                                f"completed:** {exc}. Update the automation's "
                                "maintainer roster, then request another review."
                                "\n\n_This is an automated configuration check; "
                                "no AI was used to generate this comment._"
                            )
                        },
                    )
                    selected = None
                print(
                    json.dumps(
                        {
                            "repository": self.repository,
                            "pr": pr["number"],
                            "human_reviewer": selected,
                        }
                    ),
                    flush=True,
                )
        current = self.gh("GET", f"/pulls/{pr['number']}")
        if current["head"]["sha"] != pr["head"]["sha"]:
            # Treat this scan as handled so it cannot redeliver the stale head.
            # Scheduled mode leaves its label in place; event mode requires a
            # fresh review request for the new head.
            return True
        if label:
            self.gh("DELETE", f"/issues/{pr['number']}/labels/{quote(label, safe='')}")
        return True

    def _annotate_llm_provenance(self, pr, reviews):
        """Append the LLM profile and model to this automation's own reviews.

        The footer describes the conversation that published the review, read
        back from that conversation rather than from current settings, so a
        reused conversation reports the LLM it actually runs. Login, head, and
        time cannot tell two automations sharing a bot account apart, so a
        review is annotated only when its single run marker names the
        conversation this automation records for the pull request. Any other
        review, including one by an overlapping run, is left as it is. A
        review keeps the metadata recorded in this automation's KV namespace.
        Review text alone cannot establish that a footer came from the worker.
        """
        reviews = [
            review
            for review in reviews
            if workflow._REVIEW_RUN_MARKER_RE.search(review.get("body") or "")
        ]
        if not reviews:
            return
        repository_id = self.gh("GET", "")["id"]
        conversation_id = self.dispatcher.subject_conversation(
            f"{repository_id}:pr:{pr['number']}"
        )
        own = workflow._own_reviews(reviews, conversation_id)
        if not own:
            return
        errors = []
        for review in own:
            original = review.get("body") or ""
            has_footer = workflow._without_llm_provenance(original) != original.strip()
            try:
                provenance = self._recorded_review_provenance(
                    conversation_id, review["id"]
                )
            except Exception as exc:
                # Keep an unverifiable agent-written line from claiming a model.
                # Finish the remaining reviews before the outer guard logs errors.
                errors.append(exc)
                provenance = None
            if provenance is None:
                if not has_footer:
                    continue
                try:
                    # Fallback edits use the same atomically chosen tuple.
                    # A concurrent metadata collector may already have won.
                    provenance = self._recorded_review_provenance(
                        conversation_id, review["id"], unavailable=True
                    )
                except Exception as exc:
                    errors.append(exc)
                    continue
            body = workflow._with_llm_provenance(original, *provenance)
            if body != review.get("body"):
                try:
                    self.gh(
                        "PUT",
                        f"/pulls/{pr['number']}/reviews/{review['id']}",
                        {"body": body},
                    )
                except Exception as exc:
                    errors.append(exc)
        if errors:
            raise errors[0]

    def _recorded_review_provenance(
        self, conversation_id, review_id, *, unavailable=False
    ):
        """Record server metadata or an explicit unknown fallback outside agent text."""
        key = f"review-provenance-{conversation_id}-{review_id}"

        def recorded(value):
            if (
                isinstance(value, dict)
                and value.get("conversation_id") == conversation_id
                and all(
                    isinstance(value.get(field), str) and value[field]
                    for field in ("profile", "model")
                )
            ):
                return value["profile"], value["model"]
            return None

        try:
            saved = recorded(agent_conversation._kv_request(key, "GET"))
            if saved is not None:
                return saved
            provenance = (
                ("unknown", "unknown")
                if unavailable
                else self.dispatcher.llm_provenance(conversation_id)
            )
            if provenance is None:
                # Another collector may have recorded it during the lookup.
                return recorded(agent_conversation._kv_request(key, "GET"))
            value = {
                "conversation_id": conversation_id,
                "profile": provenance[0],
                "model": provenance[1],
            }
            # Every edit, including an unknown fallback, uses the first tuple.
            agent_conversation._kv_request(key + "?nx=true", "PUT", value)
        except Exception as exc:
            # A lookup can fail after another collector records the tuple, or
            # a write can commit before its response is lost. Reconcile both.
            try:
                saved = recorded(agent_conversation._kv_request(key, "GET"))
            except Exception:
                raise exc
            if saved is not None:
                return saved
            if isinstance(exc, HTTPError) and exc.code == 409:
                raise ValueError(
                    "Stored review provenance does not match its conversation"
                ) from exc
            raise
        return provenance

    @staticmethod
    def _check_app_identity(run):
        """The app that reported a check run, as a stable grouping key."""
        app = run.get("app") or {}
        if isinstance(app, dict):
            return str(app.get("slug") or app.get("id") or app.get("name") or "")
        return str(app)

    @staticmethod
    def _check_run_order(run):
        """Deterministic ordering by run ID, then start time as a tie-break.

        The check-run ID is a monotonically increasing per-repository counter,
        so it tracks creation order even when `started_at` is absent, and it is
        the primary key. Ordering by start time first broke in both directions:
        a missing start time sorted before every real timestamp (an older queued
        run lost to an earlier success), and the earlier `~{run_id}` fallback
        sorted after every real timestamp (an older queued run outranked a newer
        success). The start time only breaks a tie when two runs share an ID or
        have none.
        """
        run_id = int(run.get("id") or 0)
        return (run_id, run.get("started_at") or "")

    @staticmethod
    def _workflow_run_order(run):
        """Deterministic ordering for workflow runs, keyed by run ID first.

        Workflow-run IDs are the same monotonic per-repository counter as
        check-run IDs, so the ID is again the primary key. The start time lives
        in `run_started_at` (`created_at` before the run starts) and only breaks
        a tie.
        """
        run_id = int(run.get("id") or 0)
        return (run_id, run.get("run_started_at") or run.get("created_at") or "")

    @staticmethod
    def _latest_by_group(runs, sha, order, group):
        """Keep the latest run per group, ignoring any other head's runs.

        GitHub lists every run for a commit, so a check that was re-run after a
        fix would otherwise contribute its superseded failure forever. Only runs
        attributed to the exact head count: a run left behind on an obsolete head
        must not block the push that fixed it. Within a group the latest run
        wins, ordered by the run ID (the reliable creation sequence) with the
        start time as a tie-break, so a newer queued or in-progress re-run
        supersedes an earlier success and makes the head wait even when its start
        time is still absent, while an older run without a start time cannot
        outrank a newer success.
        """
        latest = {}
        for run in runs:
            if run.get("head_sha") != sha:
                continue
            key = group(run)
            current = latest.get(key)
            if current is None or order(run) > order(current):
                latest[key] = run
        return list(latest.values())

    def _latest_check_runs(self, sha, check_runs):
        """Return only the latest run of each logical check on the exact head.

        A logical check is its name plus the reporting app identity, so two apps
        that use the same name stay independent.
        """
        return self._latest_by_group(
            check_runs,
            sha,
            self._check_run_order,
            lambda run: (
                run.get("name") or "unnamed check",
                self._check_app_identity(run),
            ),
        )

    def _latest_workflow_runs(self, sha, check_runs):
        """Return the current-head workflow runs that created no check runs.

        A workflow run's check suite is the link to its check runs. When that
        suite already reported check runs, those runs carry the conclusion and
        re-reporting the workflow run would only duplicate them. A suite with no
        check runs is a workflow that failed before any job reported - a
        workflow-level error, or a `pull_request` run whose jobs never started -
        which the commit's check-run rollup and `gh pr check`s cannot see. Group
        by workflow identity so a re-run supersedes its earlier attempt.
        """
        reported_suites = {
            (run.get("check_suite") or {}).get("id")
            for run in check_runs
            if run.get("head_sha") == sha
        }
        return self._latest_by_group(
            [
                run
                for run in self.workflow_runs(sha)
                if run.get("check_suite_id") not in reported_suites
            ],
            sha,
            self._workflow_run_order,
            lambda run: (
                run.get("name") or "unnamed workflow",
                run.get("workflow_id"),
            ),
        )

    @staticmethod
    def _classify_runs(reporters):
        """Split runs into blocking, pending, and green by status/conclusion.

        A completed run whose conclusion is neither blocking nor explicitly
        non-blocking fails closed, so an unknown conclusion cannot silently
        approve a PR. A run that has not completed, or one awaiting a
        maintainer's approval to run, means waiting, never approval.
        """
        blocking, pending = [], []
        for run in reporters:
            name = run.get("name") or "unnamed check"
            status = (run.get("status") or "").lower()
            conclusion = (run.get("conclusion") or "").lower()
            if status != "completed":
                pending.append(name)
            elif conclusion == AWAITING_APPROVAL_CONCLUSION:
                pending.append(f"{name}{AWAITING_APPROVAL_NOTE}")
            elif conclusion in NON_BLOCKING_CHECK_CONCLUSIONS:
                continue
            else:
                blocking.append(name)
        if blocking:
            return "blocked", sorted(set(blocking))
        if pending:
            return "waiting", sorted(set(pending))
        return "green", []

    def _classify_all_runs(self, sha):
        """Every current-head check and workflow run, regardless of requirement.

        The conservative fallback used when the required-check set cannot be
        read. Check runs are the primary signal, but a workflow can fail before
        creating any check run, so workflow runs whose suites reported no check
        runs are considered too.
        """
        check_runs = self.check_runs(sha)
        reporters = self._latest_check_runs(
            sha, check_runs
        ) + self._latest_workflow_runs(sha, check_runs)
        return self._classify_runs(reporters)

    def _classify_required_runs(self, sha, required):
        """Classify only the required current-head checks.

        `required` is the required contexts GitHub reports for the pull request.
        Only a required check decides the scheduled gate, so an optional workflow
        that fails before creating any check run - and whose context GitHub does
        not mark required - cannot block a head whose required checks pass. A
        required context that reported no current-head check run, such as a
        required workflow that failed before any job, is expected but unfulfilled
        and classifies as waiting.
        """
        check_runs = self.check_runs(sha)
        latest = {
            (run.get("name") or "unnamed check"): run
            for run in self._latest_check_runs(sha, check_runs)
        }
        reporters = []
        for context in required:
            name = context["name"]
            if context.get("kind") == "StatusContext":
                state = self.statuses(sha).get(name)
                reporters.append(
                    {
                        "name": name,
                        "status": "completed" if state else "expected",
                        "conclusion": state,
                    }
                )
                continue
            reporters.append(latest.get(name, {"name": name, "status": "expected"}))
        return self._classify_runs(reporters)

    def _classify_check_runs(self, pr):
        """Split a pull request head into blocked, waiting, or green.

        Scheduled discovery classifies only GitHub-required checks, because an
        optional workflow must not block the merge gate. The required set is read
        per pull request; when it is unavailable or empty the classifier falls
        back to every current-head check and workflow run, so a red head still
        blocks. The exact-head, latest-run, and fail-closed behavior is identical
        either way.
        """
        sha = pr["head"]["sha"]
        try:
            required = self.required_check_contexts(pr["number"])
        except Exception as exc:  # noqa: BLE001 - fail closed to the full rollup
            print(
                json.dumps(
                    {
                        "repository": self.repository,
                        "pr": pr["number"],
                        "head_sha": sha,
                        "required_check_signal": "unavailable",
                        "error_type": type(exc).__name__,
                        "error": safe_error_summary(exc, self.token),
                    }
                ),
                flush=True,
            )
            return self._classify_all_runs(sha)
        if not required:
            # No required checks configured is not a red head, but it is also not
            # evidence the head is reviewable, so fall back to the full rollup.
            return self._classify_all_runs(sha)
        return self._classify_required_runs(sha, required)

    def _owns_comment(self, comment):
        login = ((comment.get("user") or {}).get("login") or "").lower()
        return login == self.github_login.lower()

    @staticmethod
    def _explains_checks(body, names):
        """Whether a deterministic comment names every check the gate reports."""
        lowered = body.lower()
        return all(name.lower() in lowered for name in names)

    def _gate_comment(self, number, marker, body, names):
        """Post one gate explanation, upserting the automation's own comment.

        The marker carries the head SHA and gate category, so a later run for a
        different head updates the comment it owns instead of stacking another
        one. A run that finds the same marker still compares the full body, so a
        comment written for one deployment is reworded in place when the retry it
        names changes -- an event-only gate comment becomes the scheduled one when
        the automation is switched to cron -- and an unchanged body is a no-op.
        Every PR comment is untrusted input: only a marker this account authored
        is "managed", so a marker someone else placed can neither suppress the
        explanation nor be edited. An unmarked deterministic comment an existing
        repository workflow already posted is treated as the equivalent
        explanation only when it names the same reported checks; a comment about
        some other check is left alone and the gate posts its own.
        """
        comments = self.gh_pages(f"/issues/{number}/comments")
        managed = [
            comment
            for comment in comments
            if CHECK_GATE_MARKER in (comment.get("body") or "")
            and self._owns_comment(comment)
        ]
        matching = [
            comment for comment in managed if marker in (comment.get("body") or "")
        ]
        if matching:
            target = max(matching, key=lambda comment: int(comment["id"]))
            if (target.get("body") or "").strip() == body.strip():
                return None
            self.gh("PATCH", f"/issues/comments/{target['id']}", {"body": body})
            return target["id"]
        if managed:
            target = max(managed, key=lambda comment: int(comment["id"]))
            self.gh("PATCH", f"/issues/comments/{target['id']}", {"body": body})
            return target["id"]
        if any(
            WORKFLOW_DISCLOSURE.lower() in (comment.get("body") or "").lower()
            and self._explains_checks(comment.get("body") or "", names)
            for comment in comments
            if CHECK_GATE_MARKER not in (comment.get("body") or "")
        ):
            return None
        created = self.gh("POST", f"/issues/{number}/comments", {"body": body})
        return created.get("id")

    def _gate_body(self, sha, state, names, scheduled):
        """Explain a stop, naming the retry this deployment actually has.

        A scheduled run proves a scan is configured, so it may promise the next
        scan. An event run does not, so it names the one mechanism this
        deployment is guaranteed to honor: another native review request. GitHub
        refuses to request a reviewer who is already requested, so an event-only
        deployment must say that the outstanding request has to be removed and
        re-requested before the review can start.
        """
        short = sha[:12]
        listed = "\n".join(f"- `{name}`" for name in names)
        if state == "blocked":
            heading = "### ⚠️ Review paused: current-head checks did not pass"
            lead = (
                f"The current head `{short}` has checks that did not pass, so no "
                "review conversation was started:"
            )
            action = (
                "Fix the checks above and push. The scheduled scan then starts "
                "the review on the updated head."
                if scheduled
                else "Fix the checks above and push. Then remove the outstanding "
                f"`{self.trigger_reviewer}` request and request "
                f"`{self.trigger_reviewer}` again: GitHub will not accept a "
                "second request while the first is still outstanding. The review "
                "starts on the updated head."
            )
        elif any(name.endswith(AWAITING_APPROVAL_NOTE) for name in names):
            heading = "### ⏳ Review waiting on workflow approval"
            lead = (
                f"The current head `{short}` has workflow runs that GitHub holds "
                "until a maintainer approves them, or checks that have not "
                "finished, so no review conversation was started:"
            )
            action = (
                "A maintainer needs to approve the workflow runs marked above. "
                "The scheduled scan retries once every check on the head reports "
                "a conclusion."
                if scheduled
                else "A maintainer needs to approve the workflow runs marked "
                "above. Once every check on the head reports a conclusion, "
                f"remove the outstanding `{self.trigger_reviewer}` request and "
                f"request `{self.trigger_reviewer}` again: GitHub will not "
                "accept a second request while the first is still outstanding. "
                "That starts the review."
            )
        else:
            heading = "### ⏳ Review waiting on checks"
            lead = (
                f"The current head `{short}` still has checks that have not "
                "finished, so no review conversation was started:"
            )
            action = (
                "No action is needed. The scheduled scan retries once every "
                "check on the head reports a conclusion."
                if scheduled
                else "Once every check on the head reports a conclusion, remove "
                f"the outstanding `{self.trigger_reviewer}` request and request "
                f"`{self.trigger_reviewer}` again: GitHub will not accept a "
                "second request while the first is still outstanding. That "
                "starts the review."
            )
        return (
            f"{heading}\n\n{lead}\n\n{listed}\n\n{action}\n\n"
            f"{CHECK_GATE_MARKER}{state}:{sha} -->\n\n"
            f"_This is an automated check - {WORKFLOW_DISCLOSURE}._"
        )

    def _gate_head(self, pr, requested=False, scheduled=False, explain=True):
        """Return the head's eligibility, explaining any stop on the PR.

        An explicit `all-hands-bot` review request is the intake-policy
        exception: the caller asked for this head by name, so the CI gate does
        not apply and no gate comment is left. Scheduled discovery still gates on
        the required checks. When it stops a scheduled run, the explanation names
        the retry that deployment actually has, which is why `scheduled` is
        threaded into the body.

        `explain` is False for an unrequested candidate: a PR nobody asked about
        that is merely red or pending gets no managed comment. Announcing a
        blocked or waiting head for every open PR is what produced the comment
        storm that full-backlog scans must avoid, and the managed comment is
        the answer to an explicit request or trigger label. The gate still
        classifies the head, so a red or pending unrequested head is skipped
        without starting an agent.
        """
        sha = pr["head"]["sha"]
        if requested:
            return "green", sha
        state, names = self._classify_check_runs(pr)
        if explain and state in ("blocked", "waiting"):
            marker = f"{CHECK_GATE_MARKER}{state}:{sha} -->"
            self._gate_comment(
                pr["number"],
                marker,
                self._gate_body(sha, state, names, scheduled),
                names,
            )
        return state, sha

    def _outstanding_review_request(self, pr):
        """Whether an open PR, including a draft, still requests this reviewer.

        The list endpoint already answers this: `requested_reviewers` is the live
        set, so a review that was submitted, or a request that was withdrawn, is
        simply absent. An explicit request opts a draft into review.
        """
        return any(
            (item.get("login") or "").lower() == self.trigger_reviewer
            for item in pr.get("requested_reviewers") or []
        )

    def _has_current_head_review(self, number, sha):
        """Whether the reviewer account already published a review on this head.

        This is the candidate filter's negative: an open, non-draft PR without a
        current-head review by the configured reviewer is eligible for a
        scheduled scan even when nobody requested the bot. The same predicate is
        what the completion handler reconciles, so a review this scan starts and
        a review it finds already present are the same set.
        """
        return any(
            review.get("commit_id") == sha
            and ((review.get("user") or {}).get("login") or "").lower()
            == self.github_login.lower()
            and not _claims_approval_without_github_approval(review)
            for review in self.gh_pages(f"/pulls/{number}/reviews")
        )

    def _clarified_since(self, number, submitted_at):
        """Whether a human clarified the pull request after a review.

        A comment by someone other than the reviewer accounts is the one thing
        that makes reviewing an unchanged head worth another conversation: the
        author answered a finding, so the earlier verdict no longer speaks to
        the current state. Any other account (an author, a maintainer, a
        different bot workflow posting a new result) counts, and the reviewer
        account's own comments are excluded so its "reviewing now" and verdict
        comments cannot re-trigger it.
        """
        if not submitted_at:
            return False
        for comment in self.gh_pages(f"/issues/{number}/comments"):
            login = ((comment.get("user") or {}).get("login") or "").lower()
            if login in {"", self.github_login.lower(), self.trigger_reviewer}:
                continue
            if (comment.get("created_at") or "") > submitted_at:
                return True
        return False

    def _reviewed_current_head_without_clarification(self, number, sha):
        """Whether the current head is already reviewed and nothing has changed.

        A review on this exact head, followed by no clarifying comment from
        anyone else, means another conversation would publish a second review of
        the same code — the same verdict twice, spending a runtime to repeat it.
        The head advancing, or any human comment arriving afterwards, makes the
        head eligible again under the normal rules.

        Returns the reviewed head's latest submission time (for the log line) or
        None when the head should be reviewed.
        """
        if not sha:
            return None
        submitted_at = ""
        for review in self.gh_pages(f"/pulls/{number}/reviews"):
            if review.get("commit_id") != sha:
                continue
            if ((review.get("user") or {}).get("login") or "").lower() != (
                self.github_login.lower()
            ):
                continue
            # A dismissal removes the review's standing, exactly as
            # maintainer_handoff._reviewer_states treats it: a maintainer who
            # dismisses this account's verdict and re-requests a review on the
            # same head is asking for a fresh look, not repeating a completed
            # one. Keeping the dismissed review here would suppress that review
            # permanently, because nothing else makes an unchanged head eligible.
            if (review.get("state") or "").upper() == "DISMISSED":
                continue
            if _claims_approval_without_github_approval(review):
                continue
            when = review.get("submitted_at") or ""
            if when > submitted_at:
                submitted_at = when
        if not submitted_at:
            return None
        if self._clarified_since(number, submitted_at):
            return None
        return submitted_at

    def _unrequested_head(self, pr):
        """The current-head delivery key for an unrequested PR, or None.

        The key is the repository/PR identity plus the head SHA, so repeated
        scheduled scans over one head reuse one conversation and one native
        review, while a changed head becomes eligible again under its new SHA.
        """
        sha = pr["head"]["sha"]
        return f"scan:{self.repository}:{pr['number']}:{sha}"

    def _scan_candidates(self, prs, label):
        """Return every potentially reviewable PR in the scheduled backlog.

        The scan must classify the whole backlog so blocked, pending, draft, or
        already-reviewed heads cannot hide eligible heads behind an inspection
        window. The shared ReviewIntake applies the configured maximum only when
        conversations are launched.
        """
        candidates = []
        for pr in prs:
            labels = {item["name"] for item in pr.get("labels", [])}
            if (
                pr.get("draft")
                and label not in labels
                and not self._outstanding_review_request(pr)
            ):
                continue
            candidates.append(pr)
        return candidates

    @property
    def _scan_cursor(self):
        """This repository's scan position, created lazily like the intake."""
        cursor = self.__dict__.get("_cursor")
        if cursor is None:
            cursor = self.__dict__["_cursor"] = ScanCursor(self.repository, self.token)
        return cursor

    def _explicit_candidate(self, pr, label):
        """Whether a PR was explicitly requested by a caller.

        An explicit `all-hands-bot` review request or a trigger label is a
        caller's decision, so it is never subject to the rotating window: every
        explicit candidate is examined on every scan, whatever the stored scan
        position is.
        """
        if label in {item["name"] for item in pr.get("labels", [])}:
            return True
        return self._outstanding_review_request(pr)

    def _rotating_window(self, prs, label):
        """The explicit candidates plus a bounded slice of the unrequested ones.

        Classifying an unrequested head costs a review read and the exact-head
        check/workflow reads, so examining every open PR in one scan is what let
        a single run exhaust the API budget and post a managed gate comment for
        every red or pending head. The unrequested backlog is therefore examined
        a bounded `SCAN_WINDOW` at a time, starting where the previous scan
        stopped (the per-repository position in the Automation KV store), so
        successive scans rotate through the whole backlog. Explicit candidates
        are always included, so a request is never delayed behind the window.
        """
        explicit, unrequested = [], []
        for pr in prs:
            if (
                pr.get("draft")
                and label not in {item["name"] for item in pr.get("labels", [])}
                and not self._outstanding_review_request(pr)
            ):
                # A draft that is neither labeled nor requested is not reviewable
                # by the unrequested path either, so drop it before the full read.
                continue
            if self._explicit_candidate(pr, label):
                explicit.append(pr)
            else:
                unrequested.append(pr)
        if not unrequested:
            return explicit
        start = self._scan_cursor.position(len(unrequested))
        window = unrequested[start : start + SCAN_WINDOW]
        self._scan_cursor.advance(start + len(window))
        return explicit + window

    def run(self):
        repository_id = self.gh("GET", "")["id"]
        label = self.config.get("trigger_label", workflow.TRIGGER_LABEL)
        if self.structured_reviews:
            for pending in self.gh_pages("/pulls?state=open"):
                conflict = _reviewer_identity_conflict(pending, self.github_login)
                if conflict:
                    print(json.dumps({
                        "repository": self.repository,
                        "pr": pending.get("number"),
                        "disposition": "review-identity-conflict",
                        "error": conflict,
                    }), flush=True)
                    continue
                self.structured_reviews.advance(pending)
        payload = self._event_payload()
        event_mode = payload is not None
        if not event_mode:
            selector = (
                self._rotating_window
                if self.config.get("scan_window", False)
                else self._scan_candidates
            )
            prs = selector(
                self.gh_pages("/pulls?state=open&sort=updated&direction=asc"), label
            )
        else:
            candidate = self._event_candidate(payload)
            if candidate and self.github_login.lower() != self.trigger_reviewer:
                raise RuntimeError(
                    "The configured GitHub credential must authenticate as "
                    f"{self.trigger_reviewer} for reviewer-request mode"
                )
            prs = [candidate] if candidate else []
        failures = []
        for candidate in prs:
            try:
                pr = self.gh("GET", f"/pulls/{candidate['number']}")
                submitted_review = (
                    payload.get("review")
                    if event_mode and payload.get("action") == "submitted"
                    else None
                )
                has_label = label in {item["name"] for item in pr.get("labels", [])}
                requested = self._outstanding_review_request(pr)
                identity_conflict = _reviewer_identity_conflict(
                    pr, self.github_login
                )
                if identity_conflict:
                    print(json.dumps({
                        "repository": self.repository,
                        "pr": pr["number"],
                        "disposition": "review-identity-conflict",
                        "error": identity_conflict,
                    }), flush=True)
                    if event_mode or has_label or requested:
                        raise RuntimeError(identity_conflict)
                    continue
                trigger_label = label if (not event_mode and has_label) else None
                unrequested_candidate = False
                if event_mode or has_label:
                    trigger = (
                        self._latest_reviewer_request(pr["number"])
                        if event_mode
                        else workflow._latest_trigger_label_event(
                            self.token, self.repository, pr["number"]
                        )
                    )
                    delivery_key = None
                elif requested:
                    # The outstanding request is the trigger, so its own event
                    # keys the delivery and dedupes repeated scans.
                    trigger = self._latest_reviewer_request(pr["number"])
                    delivery_key = None
                else:
                    # No label and no outstanding request: an unrequested PR the
                    # scheduled scan reviews on its own, keyed by repository/PR/
                    # head. A draft is not reviewable, and a head this account
                    # already reviewed is done - reconcile that review's verdict
                    # and maintainer handoff, then skip it so no second
                    # conversation or review is created.
                    if pr.get("draft"):
                        continue
                    if not self.structured_reviews and self._has_current_head_review(
                        pr["number"], pr["head"]["sha"]
                    ):
                        self._finish_completed_review(pr, None)
                        continue
                    trigger = None
                    delivery_key = self._unrequested_head(pr)
                    unrequested_candidate = True
                if trigger is None and delivery_key is None:
                    # A submitted review is its own completion signal: its
                    # request can predate the issue-event window, and that
                    # review must still be reconciled.
                    if submitted_review is None:
                        continue
                # A head this account already reviewed, with no clarifying
                # comment since, is done: another conversation would publish a
                # second review of identical code. This must come before the
                # delivery dispatch, because a fresh trigger (a new review
                # request, or a label re-applied after the bot's own handoff)
                # produces a new delivery key that would otherwise start a
                # second review on an unchanged head.
                already = self._reviewed_current_head_without_clarification(
                    pr["number"], pr["head"]["sha"]
                )
                if already and not self.structured_reviews:
                    print(
                        json.dumps(
                            {
                                "repository": self.repository,
                                "pr": pr["number"],
                                "head_sha": pr["head"]["sha"],
                                "disposition": "review-already-published",
                                "reviewed_at": already,
                            }
                        ),
                        flush=True,
                    )
                    if trigger is not None or submitted_review is not None:
                        # Reconcile the completed review (clearing the label and
                        # running the maintainer handoff) where the review is
                        # this trigger's result. When it predates the trigger -
                        # the #698 ordering, a re-applied label - there is no
                        # completion to reconcile, so clear the label directly:
                        # otherwise the label stays and every later scan re-reads
                        # this head and re-logs with no effect.
                        if (
                            not self._finish_completed_review(
                                pr, trigger, trigger_label, submitted_review
                            )
                            and trigger_label
                        ):
                            self.gh(
                                "DELETE",
                                f"/issues/{pr['number']}/labels/"
                                f"{quote(trigger_label, safe='')}",
                            )
                    continue
                if (
                    not self.structured_reviews
                    and delivery_key is None
                    and self._finish_completed_review(
                        pr, trigger, trigger_label, submitted_review
                    )
                ):
                    continue
                if event_mode and payload.get("action") == "submitted":
                    # A submitted review is a completion signal, never a fresh
                    # trigger. A non-decisive review, or one superseded by a new
                    # head, must wait for another reviewer request instead of
                    # dispatching a review the caller never asked for.
                    continue
                sha = pr["head"]["sha"]
                gate_state, sha = self._gate_head(
                    pr,
                    requested=event_mode,
                    scheduled=not event_mode,
                    explain=not unrequested_candidate,
                )
                if gate_state != "green":
                    # A deterministic blocker stops the run without spending a
                    # worker slot on an agent. The trigger is not consumed: the
                    # next scheduled scan or explicit request re-evaluates the
                    # head once its checks are non-blocking. An unrequested head
                    # that is merely red or pending gets no managed comment, so a
                    # scan over a large backlog cannot storm the PRs with gate
                    # comments; the managed comment answers an explicit request.
                    print(
                        json.dumps(
                            {
                                "repository": self.repository,
                                "pr": pr["number"],
                                "head_sha": sha,
                                "disposition": f"review-{gate_state}",
                            }
                        ),
                        flush=True,
                    )
                    continue
                record = {
                    "repository": self.repository,
                    "number": pr["number"],
                    # An explicit request is ordered before an unrequested
                    # candidate; within a priority the oldest candidate drains
                    # first - the request time for a requested PR, the PR's own
                    # creation time (oldest first) for an unrequested one - and
                    # repository and number break a tie so the order is
                    # deterministic.
                    "priority": 0 if (has_label or requested) else 1,
                    "created_at": (
                        trigger.get("created_at") or ""
                        if trigger
                        else pr.get("created_at") or ""
                    ),
                    "config": self.config,
                    "token": self.token,
                    "start": lambda pr=pr, trigger=trigger, sha=sha, trigger_label=trigger_label, delivery_key=delivery_key: (
                        self._start_review(
                            repository_id, pr, trigger, sha, trigger_label, delivery_key
                        )
                    ),
                }
                if event_mode:
                    # An explicit request is a caller's decision to spend a
                    # conversation now, not a backlog item, so the event path
                    # dispatches immediately and is never bounded by the
                    # scheduled scan's per-run maximum.
                    self._start_review(
                        repository_id, pr, trigger, sha, trigger_label, delivery_key
                    )
                else:
                    self.intake.register(record)
            except Exception as exc:  # noqa: BLE001 - one PR must not block the scan
                failure = _review_failure(
                    self.repository,
                    candidate.get("number", "?"),
                    exc,
                    self.token,
                )
                failures.append(failure)
                print(
                    json.dumps(
                        {
                            key: value
                            for key, value in failure.items()
                            if key != "exception"
                        }
                    ),
                    file=sys.stderr,
                    flush=True,
                )
        if self.scan_intake is None:
            # A run() with no shared scan intake owns its whole scan, so it
            # drains the candidates it collected, bounded by the per-run maximum.
            self.intake.drain()
        if failures:
            _raise_review_failures(failures)

    def latest_label_event(self, number):
        return workflow._latest_trigger_label_event(self.token, self.repository, number)

    def _start_review(
        self, repository_id, pr, trigger, sha, trigger_label, delivery_key=None
    ):
        if self.structured_reviews:
            latest = self._latest_reviewer_request(pr["number"])
            generation = f"request:{latest['id']}" if latest else "initial"
            label_event = self.latest_label_event(pr["number"])
            if label_event:
                generation += f":label:{label_event['id']}"
            comments = self.gh_pages(f"/issues/{pr['number']}/comments")
            human = [
                item
                for item in comments
                if (item.get("user") or {}).get("type") != "Bot"
                and (item.get("user") or {}).get("login", "").lower()
                != self.github_login.lower()
            ]
            if human:
                generation += f":clarification:{max(int(item['id']) for item in human)}"
            return self.structured_reviews.advance(
                pr,
                generation,
                start=True,
                explicit=bool(trigger),
                label=trigger_label,
                trigger=trigger,
            )
        result = self.dispatcher.deliver(
            subject=f"{repository_id}:pr:{pr['number']}",
            delivery=delivery_key or f"{trigger['id']}:{sha}",
            # The dispatcher names the conversation it delivers to, so the
            # prompt can carry that conversation's review marker.
            prompt=lambda conversation_id: self._prompt(
                pr, trigger, trigger_label, delivery_key, conversation_id
            ),
            head=sha,
        )
        print(
            json.dumps(
                {
                    "repository": self.repository,
                    "pr": pr["number"],
                    "head_sha": sha,
                    "disposition": result["disposition"],
                    "conversation_id": result["conversation_id"],
                }
            ),
            flush=True,
        )
        return result


def run_scan(dispatcher):
    """Run one scheduled scan over every configured repository, then drain.

    One shared intake spans the whole scan, so the per-run maximum is global
    rather than reset per repository, and the drain happens after every
    repository has been scanned so the oldest outstanding request across all of
    them starts first. One repository failing must not discard another
    repository's drained candidates, so the drain still runs and the first
    failure is what the scan reports.
    """
    PullRequestReviewer.scan_intake = ReviewIntake()
    failures = []
    try:
        run_repositories(PullRequestReviewer, dispatcher=dispatcher)
    except Exception as exc:  # noqa: BLE001 - reported after the drain
        failures.append(exc)
    try:
        PullRequestReviewer.scan_intake.drain()
    except Exception as exc:  # noqa: BLE001 - reported after the scan failure
        failures.append(exc)
    if failures:
        summaries = [safe_error_summary(exc) for exc in failures]
        raise RuntimeError("; ".join(summaries)) from safe_error_cause(failures[0])


if __name__ == "__main__":
    with AgentConversationDispatcher(isolated_workspaces=True) as dispatcher:
        run_scan(dispatcher)
