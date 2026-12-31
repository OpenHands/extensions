"""Contract tests for independent developer delivery."""

import sys
from unittest.mock import Mock

import pytest

from github_automation_helpers import worker


def _developer(tmp_path, monkeypatch):
    module = worker("github-issue-to-pr", tmp_path, monkeypatch)
    run = object.__new__(module.IssueToPR)
    run.config = {
        "trigger_label": "ready-for-dev",
        "branch_prefix": "openhands/issue",
        "review_label": "openhands-review",
        "trigger_reviewer": "all-hands-bot",
    }
    run.repository = "owner/repo"
    run.token_name = "FACTORY_GITHUB_DEVELOPER_TOKEN"
    run.dispatcher = Mock()
    run.dependencies_complete = lambda issue: True
    run.statuses = lambda sha: {}
    return module, run


def _native_review(
    *,
    body="Found a bug in normalize_whitespace.\n\n🔄 CHANGES REQUESTED",
    commit_id="head",
    login="all-hands-bot",
    state="COMMENTED",
    submitted_at="2026-12-10T01:00:00Z",
    review_id=101,
):
    return {
        "id": review_id,
        "commit_id": commit_id,
        "state": state,
        "submitted_at": submitted_at,
        "user": {"login": login},
        "body": body,
    }


def test_developer_fans_out_ready_issues_by_priority(tmp_path, monkeypatch):
    _module, run = _developer(tmp_path, monkeypatch)
    issues = [
        {
            "number": 2,
            "title": "Normal",
            "updated_at": "u2",
            "labels": [{"name": "ready-for-dev"}],
        },
        {
            "number": 1,
            "title": "High",
            "updated_at": "u1",
            "labels": [{"name": "ready-for-dev"}, {"name": "priority:high"}],
        },
    ]
    run.open_issues = lambda: issues
    run.gh_pages = lambda path: []
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        side_effect=lambda **kwargs: {
            "disposition": "created",
            "conversation_id": kwargs["subject"],
        }
    )
    run.dispatcher.deliver = submit

    run.run()

    assert [call.kwargs["subject"] for call in submit.call_args_list] == [
        "55:issue:1",
        "55:issue:2",
    ]
    prompt = submit.call_args_list[0].kwargs["prompt"]
    assert "workspace starts empty" in prompt
    assert "FACTORY_GITHUB_DEVELOPER_TOKEN" in prompt
    assert "gh repo clone owner/repo ." in prompt


def test_developer_submits_failed_review_as_same_subject(tmp_path, monkeypatch):
    _module, run = _developer(tmp_path, monkeypatch)
    issue = {"number": 4, "title": "Feature", "updated_at": "u4", "labels": []}
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head"},
        "base": {"ref": "main"},
        "labels": [],
    }
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr]
    run.statuses = lambda sha: {"software-factory/review": "failure"}
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        return_value={"disposition": "created", "conversation_id": "conversation"}
    )
    run.dispatcher.deliver = submit

    run.run()

    assert submit.call_args.kwargs["subject"] == "55:issue:4"
    assert submit.call_args.kwargs["delivery"] == "4:head"
    prompt = submit.call_args.kwargs["prompt"]
    assert "Revise existing PR #8 at exact head `head`" in prompt
    assert "check out the existing remote branch `openhands/issue-4`" in prompt
    assert "do not open another pull request" in prompt


def test_developer_continues_after_one_submission_fails(tmp_path, monkeypatch):
    _module, run = _developer(tmp_path, monkeypatch)
    issues = [
        {
            "number": 1,
            "title": "First",
            "updated_at": "u1",
            "labels": [{"name": "ready-for-dev"}],
        },
        {
            "number": 2,
            "title": "Second",
            "updated_at": "u2",
            "labels": [{"name": "ready-for-dev"}],
        },
    ]
    run.open_issues = lambda: issues
    run.gh_pages = lambda path: []
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        side_effect=[
            RuntimeError("unavailable"),
            {"disposition": "created", "conversation_id": "second"},
        ]
    )
    run.dispatcher.deliver = submit

    run.run()

    assert [call.kwargs["subject"] for call in submit.call_args_list] == [
        "55:issue:1",
        "55:issue:2",
    ]


def test_developer_skips_open_pr_awaiting_review(tmp_path, monkeypatch):
    _module, run = _developer(tmp_path, monkeypatch)
    issue = {"number": 4, "title": "Feature", "labels": [{"name": "ready-for-dev"}]}
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head"},
        "labels": [{"name": "openhands-review"}],
    }
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr]
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock()
    run.dispatcher.deliver = submit

    run.run()

    submit.assert_not_called()


def test_developer_dispatches_revision_on_native_commented_changes_requested_review(
    tmp_path, monkeypatch
):
    _module, run = _developer(tmp_path, monkeypatch)
    run.config["trigger_reviewer"] = "factory-reviewer[bot]"
    issue = {
        "number": 4,
        "title": "Normalize whitespace",
        "updated_at": "u4",
        "labels": [{"name": "ready-for-dev"}],
    }
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head-1"},
        "base": {"ref": "main"},
        "labels": [],
    }
    review = _native_review(
        commit_id="head-1",
        login="Factory-Reviewer[bot]",
        state="COMMENTED",
        body=(
            "_This review was posted by an AI agent (OpenHands)._\n\n"
            "Repeated spaces and tabs are not collapsed.\n\n"
            "🔄 CHANGES REQUESTED"
        ),
    )
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr] if path == "/pulls?state=open" else [review]
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        return_value={"disposition": "created", "conversation_id": "conversation"}
    )
    run.dispatcher.deliver = submit

    run.run()

    assert submit.call_count == 1
    assert submit.call_args.kwargs["subject"] == "55:issue:4"
    assert submit.call_args.kwargs["delivery"] == "4:head-1"
    prompt = submit.call_args.kwargs["prompt"]
    assert "Revise existing PR #8 at exact head `head-1`" in prompt
    assert "check out the existing remote branch `openhands/issue-4`" in prompt
    assert "do not open another pull request" in prompt


@pytest.mark.parametrize("state", ["APPROVED", "COMMENTED"])
def test_developer_skips_native_approved_review_on_exact_head(
    tmp_path, monkeypatch, state
):
    _module, run = _developer(tmp_path, monkeypatch)
    issue = {
        "number": 4,
        "title": "Feature",
        "labels": [{"name": "ready-for-dev"}],
    }
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head-1"},
        "base": {"ref": "main"},
        "labels": [],
    }
    review = _native_review(
        commit_id="head-1",
        state=state,
        body="Looks good.\n\n✅ APPROVED",
    )
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr] if path == "/pulls?state=open" else [review]
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock()
    run.dispatcher.deliver = submit

    run.run()

    submit.assert_not_called()


@pytest.mark.parametrize(
    ("case", "reviews", "config_override"),
    [
        (
            "dismissed_review",
            [_native_review(commit_id="head-1", state="DISMISSED")],
            {},
        ),
        (
            "pending_review",
            [_native_review(commit_id="head-1", state="PENDING")],
            {},
        ),
        (
            "empty_state_fails_closed",
            [_native_review(commit_id="head-1", state="")],
            {},
        ),
        (
            "missing_state_fails_closed",
            [
                {
                    key: value
                    for key, value in _native_review(commit_id="head-1").items()
                    if key != "state"
                }
            ],
            {},
        ),
        (
            "different_account",
            [_native_review(commit_id="head-1", login="random-contributor")],
            {},
        ),
        (
            "earlier_head",
            [_native_review(commit_id="older-head")],
            {},
        ),
        (
            "maintainer_decision",
            [
                _native_review(
                    commit_id="head-1",
                    body="Needs product call.\n\n🛑 MAINTAINER DECISION REQUIRED",
                )
            ],
            {},
        ),
        (
            "inconclusive",
            [
                _native_review(
                    commit_id="head-1",
                    body="Missing evidence.\n\n⏸ INCONCLUSIVE",
                )
            ],
            {},
        ),
        (
            "non_canonical_inline_phrase",
            [
                _native_review(
                    commit_id="head-1",
                    body="Do not interpret 🔄 CHANGES REQUESTED inline as a verdict.",
                )
            ],
            {},
        ),
        (
            "superseded_by_newer_approval",
            [
                _native_review(
                    commit_id="head-1",
                    review_id=101,
                    submitted_at="2026-12-10T01:00:00Z",
                    body="Bug found.\n\n🔄 CHANGES REQUESTED",
                ),
                _native_review(
                    commit_id="head-1",
                    review_id=102,
                    submitted_at="2026-12-10T02:00:00Z",
                    state="APPROVED",
                    body="Evidence accepted.\n\n✅ APPROVED",
                ),
            ],
            {},
        ),
        (
            "superseded_by_maintainer_decision",
            [
                _native_review(
                    commit_id="head-1",
                    review_id=101,
                    submitted_at="2026-12-10T01:00:00Z",
                    body="Bug found.\n\n🔄 CHANGES REQUESTED",
                ),
                _native_review(
                    commit_id="head-1",
                    review_id=102,
                    submitted_at="2026-12-10T02:00:00Z",
                    body="Scope question.\n\n🛑 MAINTAINER DECISION REQUIRED",
                ),
            ],
            {},
        ),
        (
            "empty_configured_reviewer_fails_closed",
            [_native_review(commit_id="head-1")],
            {"trigger_reviewer": ""},
        ),
    ],
)
def test_developer_ignores_untrusted_or_non_negative_native_reviews(
    tmp_path, monkeypatch, case, reviews, config_override
):
    _module, run = _developer(tmp_path, monkeypatch)
    run.config.update(config_override)
    issue = {
        "number": 4,
        "title": "Feature",
        "labels": [{"name": "ready-for-dev"}],
    }
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head-1"},
        "base": {"ref": "main"},
        "labels": [],
    }
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr] if path == "/pulls?state=open" else reviews
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock()
    run.dispatcher.deliver = submit

    run.run()

    submit.assert_not_called()


def test_developer_strips_llm_provenance_footer_and_skips_non_verdict_reply(
    tmp_path, monkeypatch
):
    _module, run = _developer(tmp_path, monkeypatch)
    # Also verify default trigger_reviewer falls back to all-hands-bot when omitted.
    run.config.pop("trigger_reviewer", None)
    issue = {"number": 4, "title": "Feature", "labels": [{"name": "ready-for-dev"}]}
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head-1"},
        "base": {"ref": "main"},
        "labels": [],
    }
    reviews = [
        _native_review(
            commit_id="head-1",
            review_id=101,
            submitted_at="2026-12-10T01:00:00Z",
            body=(
                "Defect found.\n\n"
                "🔄 CHANGES REQUESTED\n\n"
                "LLM profile: `codex` · Model: `gpt-5`"
            ),
        ),
        _native_review(
            commit_id="head-1",
            review_id=102,
            submitted_at="2026-12-10T01:05:00Z",
            body="",
        ),
    ]
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr] if path == "/pulls?state=open" else reviews
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        return_value={"disposition": "created", "conversation_id": "conversation"}
    )
    run.dispatcher.deliver = submit

    run.run()

    assert submit.call_count == 1
    assert submit.call_args.kwargs["delivery"] == "4:head-1"


def test_developer_deduplicates_repeated_scans_and_requires_fresh_verdict_on_moved_head(
    tmp_path, monkeypatch
):
    module, run = _developer(tmp_path, monkeypatch)

    # Exercise real AgentConversationDispatcher delivery deduplication with in-memory KV + cloud stub.
    kv_store = {}

    def fake_kv(key, method, value=None):
        if method == "GET":
            return kv_store.get(key)
        if method == "PUT":
            kv_store[key] = value
            return {"value": value}
        raise AssertionError(f"unexpected KV method {method}")

    monkeypatch.setattr(sys.modules["agent_conversation"], "_kv_request", fake_kv)

    cloud = Mock()
    conversations = {}

    def cloud_get(cid):
        return conversations.get(str(cid))

    def cloud_start(cid, profile_id, title, prompt):
        conversations[str(cid)] = {
            "id": str(cid),
            "sandbox_id": "sb-1",
            "sandbox_status": "RUNNING",
            "execution_status": "finished",
            "prompt": prompt,
        }

    cloud.get.side_effect = cloud_get
    cloud.start.side_effect = cloud_start

    dispatcher = object.__new__(module.AgentConversationDispatcher)
    dispatcher.automation_id = "dev-auto-1"
    dispatcher.profile_id = None
    dispatcher._cloud = cloud
    dispatcher._workspace = None
    dispatcher._secrets = {}
    run.dispatcher = dispatcher

    issue = {"number": 4, "title": "Feature", "labels": [{"name": "ready-for-dev"}]}
    state = {
        "pr": {
            "number": 8,
            "head": {"ref": "openhands/issue-4", "sha": "head-1"},
            "base": {"ref": "main"},
            "labels": [],
        },
        "reviews": [_native_review(commit_id="head-1", review_id=101)],
    }
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: (
        [state["pr"]] if path == "/pulls?state=open" else state["reviews"]
    )
    run.gh = lambda method, path, body=None: (
        {"id": 55, "default_branch": "main"} if path == "" else {"object": {"sha": "base"}}
    )

    # Scan 1: dispatches revision once for head-1.
    run.run()
    assert cloud.start.call_count == 1
    assert cloud.send.call_count == 0

    # Scan 2 (same head and verdict): deduplicated, no second start or send.
    run.run()
    assert cloud.start.call_count == 1
    assert cloud.send.call_count == 0

    # Head moves to head-2 without a fresh review: skipped entirely.
    state["pr"] = {**state["pr"], "head": {"ref": "openhands/issue-4", "sha": "head-2"}}
    run.run()
    assert cloud.start.call_count == 1
    assert cloud.send.call_count == 0

    # Fresh trusted negative review lands on head-2: sends revision turn to same subject conversation.
    state["reviews"].append(
        _native_review(
            commit_id="head-2",
            review_id=102,
            submitted_at="2026-12-10T03:00:00Z",
            body="Still missing newline handling.\n\n🔄 CHANGES REQUESTED",
        )
    )
    run.run()
    assert cloud.start.call_count == 1
    assert cloud.send.call_count == 1
    assert "Revise existing PR #8 at exact head `head-2`" in cloud.send.call_args.args[1]


def test_composed_reviewer_negative_payload_triggers_developer_revision(
    tmp_path, monkeypatch
):
    """Composed regression: actual reviewer native output feeds developer revision."""
    reviewer_module = worker("github-pr-reviewer", tmp_path, monkeypatch)
    reviewer = object.__new__(reviewer_module.PullRequestReviewer)
    reviewer.config = {
        "trigger_label": "openhands-review",
        "trigger_reviewer": "factory-reviewer[bot]",
    }
    reviewer.repository = "owner/repo"
    reviewer.token = "token"
    reviewer.token_name = "FACTORY_GITHUB_REVIEWER_TOKEN"
    reviewer.github_login = "factory-reviewer[bot]"
    reviewer.dispatcher = Mock()
    reviewer.dispatcher.subject_conversation = Mock(return_value="conv-rev-1")
    reviewer.dispatcher.llm_provenance = Mock(return_value=("codex", "gpt-5"))
    reviewer._recorded_review_provenance = Mock(return_value=("codex", "gpt-5"))

    # Build a native review body matching what github-pr-reviewer publishes on findings.
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head-defective"},
        "base": {"ref": "main"},
        "labels": [{"name": "openhands-review"}],
    }
    marker = reviewer_module.workflow._review_run_marker("conv-rev-1")
    github_reviews = [
        {
            "id": 901,
            "commit_id": "head-defective",
            "state": "COMMENTED",
            "submitted_at": "2026-12-10T01:00:00Z",
            "user": {"login": "factory-reviewer[bot]"},
            "body": (
                "_This review was posted by an AI agent (OpenHands)._\n"
                f"{marker}\n\n"
                "normalize_whitespace fails on repeated spaces and tabs/newlines.\n\n"
                "🔄 CHANGES REQUESTED"
            ),
        }
    ]
    commit_statuses = []

    def reviewer_gh(method, path, body=None):
        assert "/statuses/" not in path, "reviewer must never publish commit statuses"
        if method == "GET" and path == "":
            return {"id": 55}
        if method == "GET" and path == "/pulls/8":
            return pr
        if method == "PUT" and path == "/pulls/8/reviews/901":
            github_reviews[0]["body"] = body["body"]
            return github_reviews[0]
        if method == "DELETE" and path == "/issues/8/labels/openhands-review":
            pr["labels"] = []
            return {}
        raise AssertionError(f"unexpected reviewer call: {method} {path}")

    reviewer.gh = reviewer_gh
    reviewer.gh_pages = lambda path: github_reviews

    reconciled = reviewer._finish_completed_review(
        pr,
        {"id": 7, "created_at": "2026-12-10T00:00:00Z"},
        label="openhands-review",
    )
    assert reconciled is True
    assert pr["labels"] == []
    assert commit_statuses == []
    assert "LLM profile: `codex` · Model: `gpt-5`" in github_reviews[0]["body"]

    # Now feed the exact reconciled GitHub state (no commit statuses!) into IssueToPR.
    _dev_module, developer = _developer(tmp_path, monkeypatch)
    developer.config["trigger_reviewer"] = "factory-reviewer[bot]"
    issue = {
        "number": 4,
        "title": "Implement normalize_whitespace",
        "updated_at": "2026-12-10T00:00:00Z",
        "labels": [{"name": "ready-for-dev"}],
    }
    developer.open_issues = lambda: [issue]
    developer.statuses = lambda sha: {}
    developer.gh_pages = lambda path: (
        [pr] if path == "/pulls?state=open" else github_reviews
    )
    developer.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        return_value={"disposition": "created", "conversation_id": "conv-dev-1"}
    )
    developer.dispatcher.deliver = submit

    developer.run()

    assert submit.call_count == 1
    assert submit.call_args.kwargs["subject"] == "55:issue:4"
    assert submit.call_args.kwargs["delivery"] == "4:head-defective"
    prompt = submit.call_args.kwargs["prompt"]
    assert "Revise existing PR #8 at exact head `head-defective`" in prompt
    assert "do not open another pull request" in prompt


def test_developer_uses_latest_canonical_verdict_when_later_review_requests_changes(
    tmp_path, monkeypatch
):
    _module, run = _developer(tmp_path, monkeypatch)
    issue = {"number": 4, "title": "Feature", "labels": [{"name": "ready-for-dev"}]}
    pr = {
        "number": 8,
        "head": {"ref": "openhands/issue-4", "sha": "head-1"},
        "base": {"ref": "main"},
        "labels": [],
    }
    reviews = [
        _native_review(
            commit_id="head-1",
            review_id=201,
            submitted_at="2026-12-10T01:00:00Z",
            state="APPROVED",
            body="Initial pass.\n\n✅ APPROVED",
        ),
        _native_review(
            commit_id="head-1",
            review_id=202,
            submitted_at="2026-12-10T02:00:00Z",
            state="COMMENTED",
            body="Found regression.\n\n🔄 CHANGES REQUESTED",
        ),
    ]
    run.open_issues = lambda: [issue]
    run.gh_pages = lambda path: [pr] if path == "/pulls?state=open" else reviews
    run.gh = Mock(
        side_effect=[{"id": 55, "default_branch": "main"}, {"object": {"sha": "base"}}]
    )
    submit = Mock(
        return_value={"disposition": "created", "conversation_id": "conversation"}
    )
    run.dispatcher.deliver = submit

    run.run()

    assert submit.call_count == 1
    assert submit.call_args.kwargs["delivery"] == "4:head-1"
