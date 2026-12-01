"""A fork head, or one whose author lacks write access, is reviewed but never run or approved."""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.error import HTTPError
from uuid import UUID

import pytest

from agent_conversation import AgentConversationDispatcher
from test_github_review_publication import artifact, publication
from test_github_reviewer_delivery import (
    _reviewer,
    _run_scan,
    _scan_reviewers,
    _unrequested_pr,
    _wire_scan,
)

WORKER = Path(__file__).parent.parent / "skills" / "github-pr-reviewer" / "scripts" / "worker.py"


def _pr(*, head_repo="owner/repo", labels=()):
    return {
        "number": 2,
        "head": {"sha": "head-2", "repo": {"full_name": head_repo}},
        "base": {"ref": "main"},
        "user": {"login": "alice"},
        "labels": [{"name": name} for name in labels],
    }


def _real_trust(run):
    """Drop the fixture's trusted-head stub so the shipped check runs."""
    del run._trusted_head
    return run


def test_fork_head_is_untrusted_without_reading_permissions(tmp_path, monkeypatch):
    _module, run = _reviewer(tmp_path, monkeypatch)
    _real_trust(run)
    run.gh = Mock()

    assert run._trusted_head(_pr(head_repo="someone/fork")) is False
    run.gh.assert_not_called()


@pytest.mark.parametrize(
    ("permission", "trusted"),
    [("admin", True), ("write", True), ("read", False), ("none", False)],
)
def test_author_permission_decides_a_same_repository_head(
    tmp_path, monkeypatch, permission, trusted
):
    _module, run = _reviewer(tmp_path, monkeypatch)
    _real_trust(run)
    run.gh = Mock(return_value={"permission": permission})

    assert run._trusted_head(_pr()) is trusted
    assert run._trusted_head(_pr()) is trusted
    run.gh.assert_called_once_with("GET", "/collaborators/alice/permission")


def test_unreadable_author_permission_is_untrusted(tmp_path, monkeypatch):
    _module, run = _reviewer(tmp_path, monkeypatch)
    _real_trust(run)
    run.gh = Mock(side_effect=HTTPError("url", 404, "Not Found", {}, None))

    assert run._trusted_head(_pr()) is False


@pytest.mark.parametrize(("permission", "trusted"), [("write", True), ("read", False)])
def test_unrequested_scan_reviews_every_head_and_restricts_untrusted_ones(
    tmp_path, monkeypatch, permission, trusted
):
    module, (one,) = _scan_reviewers(tmp_path, monkeypatch, ["owner/one"])
    _real_trust(one)
    same_repository = _unrequested_pr(5, "head-5")
    same_repository["head"]["repo"] = {"full_name": "owner/one"}
    _wire_scan(one, [same_repository], 101)
    wired = one.gh
    one.gh = lambda method, path, body=None: (
        {"permission": permission}
        if path.endswith("/permission")
        else wired(method, path, body)
    )

    _run_scan(module, [one])

    assert one.dispatcher.seen == {"101:pr:5": "scan:owner/one:5:head-5"}
    [prompt] = one.dispatcher.prompts
    assert ("UNTRUSTED HEAD" in prompt) is not trusted
    assert ("run the repository's appropriate focused tests" in prompt) is trusted


def test_unrequested_scan_reviews_a_fork_head_without_running_it(tmp_path, monkeypatch):
    module, (one,) = _scan_reviewers(tmp_path, monkeypatch, ["owner/one"])
    _real_trust(one)
    fork = _unrequested_pr(5, "head-5")
    fork["head"]["repo"] = {"full_name": "someone/one"}
    _wire_scan(one, [fork], 101)

    _run_scan(module, [one])

    assert one.dispatcher.seen == {"101:pr:5": "scan:owner/one:5:head-5"}
    [prompt] = one.dispatcher.prompts
    assert "UNTRUSTED HEAD" in prompt
    assert "Do not run, build, install, or test" in prompt
    assert "Always use `event: COMMENT`" in prompt


def _labeled_prompt(tmp_path, monkeypatch, head_repo):
    _module, run = _reviewer(tmp_path, monkeypatch)
    _real_trust(run)
    pr = _pr(head_repo=head_repo, labels=["openhands-review"])
    run.gh_pages = lambda path: [pr]
    run.gh = Mock(side_effect=[{"id": 99}, pr, {"permission": "write"}])
    run.dispatcher.deliver = Mock(
        return_value={"disposition": "created", "conversation_id": "conversation"}
    )

    run.run()

    return run.dispatcher.deliver.call_args.kwargs["prompt"]("conversation")


def test_labeled_fork_head_gets_a_comment_review_that_runs_nothing(tmp_path, monkeypatch):
    prompt = _labeled_prompt(tmp_path, monkeypatch, "someone/fork")

    assert "UNTRUSTED HEAD" in prompt
    assert "Read the guidance from the base branch `main`" in prompt
    assert "Do not run, build, install, or test" in prompt
    assert "run the repository's appropriate focused tests" not in prompt
    assert "Always use `event: COMMENT`" in prompt
    assert "Use `event: APPROVE`" not in prompt
    assert "`git init repo`" in prompt
    assert "never in the working directory itself" in prompt


def test_labeled_trusted_head_keeps_tests_and_approval(tmp_path, monkeypatch):
    prompt = _labeled_prompt(tmp_path, monkeypatch, "owner/repo")

    assert "UNTRUSTED HEAD" not in prompt
    assert "run the repository's appropriate focused tests" in prompt
    assert "Use `event: APPROVE` when there are no material findings" in prompt
    assert "`git init repo`" in prompt


def test_structured_publication_never_approves_an_untrusted_head():
    payload = publication.review_payload(artifact(), "abc", False, "marker", False)

    assert payload["event"] == "COMMENT"
    # The verdict still reaches the maintainer handoff, which a human approves.
    assert payload["body"].endswith("✅ APPROVED")


def test_structured_prompt_for_an_untrusted_head_runs_nothing():
    run = SimpleNamespace(
        repository="Owner/Repo",
        token_name="WRITE_TOKEN",
        config={"review_read_token_secret": "READ_TOKEN"},
        checkout_dir="repo",
        _trusted_head=lambda pr: False,
    )
    pr = {"number": 3, "head": {"sha": "abc"}, "base": {"ref": "main"}}

    prompt = publication.structured_prompt(run, pr, "initial")

    assert "UNTRUSTED HEAD" in prompt
    assert "review guides from main, never from the head" in prompt
    assert "Do not run, build, install, or test" in prompt
    assert "Run focused tests" not in prompt
    assert "in a `repo/` subdirectory of your working directory" in prompt


def test_isolated_dispatcher_gives_each_conversation_its_own_directory():
    dispatcher = object.__new__(AgentConversationDispatcher)
    dispatcher._workspace = SimpleNamespace(working_dir="/runs/run-1")
    conversation_id = UUID("11111111-1111-4111-8111-111111111111")

    dispatcher.isolated_workspaces = True
    isolated = dispatcher._conversation_workspace(conversation_id)
    dispatcher.isolated_workspaces = False
    shared = dispatcher._conversation_workspace(conversation_id)

    assert isolated.working_dir == f"/runs/run-1/conversations/{conversation_id}"
    assert shared.working_dir == "/runs/run-1"


def test_reviewer_entrypoint_isolates_conversation_workspaces():
    assert "AgentConversationDispatcher(isolated_workspaces=True)" in WORKER.read_text()
