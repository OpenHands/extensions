"""Unit tests for GitHubRepository.completed_dependency (issue vs PR semantics).

A parked issue may write ``Depends on: #N`` where ``#N`` is a pull request: GitHub
numbers issues and PRs from one sequence and both answer on ``/issues/{n}``. A
merged or closed-unmerged PR must count as complete; an open PR must not. Plain
issues keep the old rule: only closed-as-completed is done.
"""

import sys
from pathlib import Path
from urllib.error import HTTPError

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/github/scripts"


@pytest.fixture
def repo(monkeypatch):
    monkeypatch.syspath_prepend(str(SCRIPTS))
    monkeypatch.delitem(sys.modules, "github_client", raising=False)
    import github_client

    instance = object.__new__(github_client.GitHubRepository)
    instance._completed_dependencies = {}
    return github_client, instance


def serve(instance, payload):
    """Answer ``gh("GET", "/issues/N")`` from ``payload[N]``; count reads."""
    calls = {"n": 0}

    def gh(method, path, body=None):
        calls["n"] += 1
        number = int(path.rsplit("/", 1)[1])
        value = payload[number]
        if isinstance(value, Exception):
            raise value
        return value

    instance.gh = gh
    return calls


def pr(state, merged=False):
    return {"state": state, "pull_request": {"merged_at": "x" if merged else None}}


def issue(state, reason=None):
    return {"state": state, "state_reason": reason}


def test_merged_pr_is_complete(repo):
    _, instance = repo
    serve(instance, {28: pr("closed", merged=True)})
    assert instance.completed_dependency(28) is True


def test_closed_unmerged_pr_is_complete(repo):
    _, instance = repo
    serve(instance, {28: pr("closed", merged=False)})
    assert instance.completed_dependency(28) is True


def test_open_pr_is_incomplete(repo):
    _, instance = repo
    serve(instance, {28: pr("open")})
    assert instance.completed_dependency(28) is False


def test_closed_completed_issue_is_complete(repo):
    _, instance = repo
    serve(instance, {5: issue("closed", "completed")})
    assert instance.completed_dependency(5) is True


def test_closed_not_planned_issue_is_incomplete(repo):
    _, instance = repo
    serve(instance, {5: issue("closed", "not_planned")})
    assert instance.completed_dependency(5) is False


def test_open_issue_is_incomplete(repo):
    _, instance = repo
    serve(instance, {5: issue("open")})
    assert instance.completed_dependency(5) is False


def test_missing_dependency_is_incomplete(repo):
    _, instance = repo
    not_found = HTTPError("url", 404, "Not Found", {}, None)
    serve(instance, {77: not_found})
    assert instance.completed_dependency(77) is False


def test_result_is_cached(repo):
    _, instance = repo
    calls = serve(instance, {28: pr("closed", merged=True)})
    assert instance.completed_dependency(28) is True
    assert instance.completed_dependency(28) is True
    assert calls["n"] == 1


def test_dependencies_complete_honours_pr_state(repo):
    _, instance = repo
    serve(instance, {28: pr("closed", merged=True), 30: pr("open")})
    assert instance.dependencies_complete({"body": "Depends on: #28"}) is True
    assert instance.dependencies_complete({"body": "Depends on: #30"}) is False


def test_issue_dependency_keeps_not_planned_semantics(repo):
    _, instance = repo
    serve(instance, {5: issue("closed", "not_planned")})
    assert instance.dependencies_complete({"body": "Depends on: #5"}) is False
