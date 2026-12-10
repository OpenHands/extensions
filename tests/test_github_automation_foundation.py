"""Contracts for the shared GitHub automation foundation."""

import json
from pathlib import Path
from urllib.error import HTTPError

import github_client
import pytest

ROOT = Path(__file__).resolve().parents[1]


def test_repository_failures_keep_safe_context_and_continue(
    tmp_path, monkeypatch, capsys
):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("sys.argv", ["worker.py"])
    (tmp_path / "config.json").write_text(
        json.dumps(
            {
                "repos": ["owner/failed", "owner/next"],
                "github_token_secret": "GITHUB_TOKEN",
            }
        )
    )
    visited = []
    secret = "ghp_abcdefghijklmnopqrstuvwxyz1234567890"
    original_error = RuntimeError(
        f"GitHub request failed: Authorization: Bearer {secret}; "
        f'GITHUB_TOKEN={secret}; {{"api_key": "private-value"}}'
    )

    class Automation:
        def __init__(self, *, repository, github_token_secret, conversation):
            assert github_token_secret == "GITHUB_TOKEN"
            self.repository = repository
            self.token = secret

        def run(self):
            visited.append(self.repository)
            if self.repository == "owner/failed":
                raise original_error

    with pytest.raises(RuntimeError, match="owner/failed") as error:
        github_client.run_repositories(Automation)

    assert visited == ["owner/failed", "owner/next"]
    assert "RuntimeError" in str(error.value)
    assert "GitHub request failed" in str(error.value)
    assert "[REDACTED]" in str(error.value)
    assert secret not in str(error.value)
    assert "private-value" not in str(error.value)
    assert str(error.value.__cause__) == (
        "RuntimeError: GitHub request failed: Authorization: [REDACTED]; "
        'GITHUB_TOKEN=[REDACTED]; {"api_key": [REDACTED]}'
    )
    assert secret not in str(error.value.__cause__)
    output = capsys.readouterr().out
    assert "owner/failed" in output
    assert "GitHub request failed" in output
    assert secret not in output
    assert "private-value" not in output


@pytest.mark.parametrize(
    "message,expected",
    [
        ("", "No error message provided"),
        ("x" * 600, "x" * 500 + "..."),
    ],
)
def test_safe_error_summary_handles_empty_and_long_messages(message, expected):
    assert github_client.safe_error_summary(RuntimeError(message)) == expected


def test_safe_error_summary_redacts_secret_patterns():
    summary = github_client.safe_error_summary(
        RuntimeError(
            'Authorization: Basic abc123; webhook_secret="hook-value"; '
            "https://user:password@github.example/path; "
            "eyJhbGciOiJIUzI1NiJ9.thisisalongpayloadsegment.signaturesegment"
        )
    )

    for secret in ("abc123", "hook-value", "password", "eyJhbGciOiJIUzI1NiJ9"):
        assert secret not in summary


def test_role_automations_use_distinct_explicit_github_secrets():
    expected = {
        "github-issue-to-pr": "GITHUB_DEVELOPER_TOKEN",
        "github-pr-reviewer": "GITHUB_REVIEWER_TOKEN",
    }
    for automation, secret_name in expected.items():
        manifest = json.loads(
            (ROOT / "automations/catalog" / automation / "manifest.json").read_text()
        )
        form = manifest["setup"]["form"]["args"]["githubTokenSecret"]
        assert form["default"] == secret_name
        assert manifest["setup"]["bundle"]["config"][
            "require_explicit_github_token"
        ] is True
        assert manifest["setup"]["bundle"]["config"][
            "github_token_secret"
        ] == "{{form.githubTokenSecret}}"
    developer = json.loads(
        (ROOT / "automations/catalog/github-issue-to-pr/manifest.json").read_text()
    )
    assert developer["setup"]["bundle"]["config"]["agent_secret_names"] == [
        "{{form.githubTokenSecret}}"
    ]
    reviewer = json.loads(
        (ROOT / "automations/catalog/github-pr-reviewer/manifest.json").read_text()
    )
    assert reviewer["setup"]["bundle"]["config"]["github_token_secret"] == (
        "{{form.githubTokenSecret}}"
    )


def test_missing_required_cloud_secret_does_not_use_connected_account(
    tmp_path, monkeypatch
):
    config = tmp_path / "config.json"
    config.write_text(
        json.dumps(
            {
                "repository": "owner/repo",
                "require_explicit_github_token": True,
            }
        )
    )
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(github_client, "is_cloud_run", lambda: True)
    monkeypatch.setenv("WORKSPACE_BASE", str(tmp_path))
    monkeypatch.setattr(
        github_client,
        "_load_secret",
        lambda _name: (_ for _ in ()).throw(ValueError("secret unavailable")),
    )
    connected = []
    monkeypatch.setattr(
        github_client,
        "_load_cloud_secret",
        lambda name: connected.append(name) or "connected-account-token",
    )

    with pytest.raises(ValueError, match="secret unavailable"):
        github_client.GitHubRepository(
            config, github_token_secret="GITHUB_REVIEWER_TOKEN"
        )

    assert connected == []


def test_cloud_connected_fallback_remains_available_when_not_required(
    tmp_path, monkeypatch
):
    config = tmp_path / "config.json"
    config.write_text(json.dumps({"repository": "owner/repo"}))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(github_client, "is_cloud_run", lambda: True)
    monkeypatch.setenv("WORKSPACE_BASE", str(tmp_path))
    monkeypatch.setattr(
        github_client,
        "_load_secret",
        lambda _name: (_ for _ in ()).throw(ValueError("secret unavailable")),
    )
    monkeypatch.setattr(
        github_client, "_load_cloud_secret", lambda name: "connected-token"
    )

    repository = github_client.GitHubRepository(
        config, github_token_secret="GITHUB_PERSONAL_ACCESS_TOKEN"
    )

    assert repository.token == "connected-token"
    assert repository.token_name == github_client.CLOUD_GITHUB_TOKEN_ENV


def test_pagination_rejects_a_non_list_response(monkeypatch):
    monkeypatch.setattr(
        github_client, "github_request", lambda *args, **kwargs: ({}, {})
    )

    with pytest.raises(TypeError, match="paginated GitHub list"):
        github_client.github_paginate("token", "/repos/owner/repo/issues")


@pytest.mark.parametrize(
    "state,reason,expected",
    [
        ("closed", "completed", True),
        ("closed", "not_planned", False),
        ("open", None, False),
    ],
)
def test_dependencies_must_be_completed(state, reason, expected):
    repository = object.__new__(github_client.GitHubRepository)
    repository._completed_dependencies = {}
    repository.gh = lambda *args: {"state": state, "state_reason": reason}

    assert repository.dependencies_complete({"body": "Depends on: #12"}) is expected


def test_dependency_permission_errors_fail_closed():
    repository = object.__new__(github_client.GitHubRepository)
    repository._completed_dependencies = {}

    def denied(*args):
        raise HTTPError("https://api.github.com", 403, "Forbidden", {}, None)

    repository.gh = denied
    with pytest.raises(HTTPError):
        repository.dependencies_complete({"body": "Depends on: #12"})


def test_check_runs_reads_every_page_of_the_object_response():
    """The endpoint answers with an object, not a list, so paging is manual."""
    repository = object.__new__(github_client.GitHubRepository)
    pages = {
        1: {"total_count": 3, "check_runs": [{"name": "a"}, {"name": "b"}]},
        2: {"total_count": 3, "check_runs": [{"name": "c"}]},
    }
    requests = []

    def gh(method, path, body=None):
        assert method == "GET"
        page = int(path.rsplit("page=", 1)[1])
        requests.append(page)
        return pages[page]

    repository.gh = gh

    assert [run["name"] for run in repository.check_runs("abc")] == ["a", "b", "c"]
    assert requests == [1, 2]


def test_check_runs_stops_on_an_empty_first_page():
    repository = object.__new__(github_client.GitHubRepository)
    repository.gh = lambda *args, **kwargs: {"total_count": 0, "check_runs": []}

    assert repository.check_runs("abc") == []


def test_workflow_runs_reads_every_page_of_the_object_response():
    """The runs endpoint answers with an object too, so paging is manual."""
    repository = object.__new__(github_client.GitHubRepository)
    pages = {
        1: {"total_count": 3, "workflow_runs": [{"name": "a"}, {"name": "b"}]},
        2: {"total_count": 3, "workflow_runs": [{"name": "c"}]},
    }
    requests = []

    def gh(method, path, body=None):
        assert method == "GET"
        assert "head_sha=abc" in path
        page = int(path.rsplit("page=", 1)[1])
        requests.append(page)
        return pages[page]

    repository.gh = gh

    assert [run["name"] for run in repository.workflow_runs("abc")] == [
        "a",
        "b",
        "c",
    ]
    assert requests == [1, 2]


def test_required_check_contexts_keeps_only_required_nodes():
    """`isRequired` is the merge-policy signal; optional contexts are dropped."""
    repository = object.__new__(github_client.GitHubRepository)
    repository.repository = "owner/repo"
    calls = []

    def api(method, path, params=None, body=None):
        calls.append((method, path, body))
        return {
            "data": {
                "repository": {
                    "pullRequest": {
                        "commits": {
                            "nodes": [
                                {
                                    "commit": {
                                        "statusCheckRollup": {
                                            "contexts": {
                                                "pageInfo": {"hasNextPage": False},
                                                "nodes": [
                                                    {
                                                        "__typename": "CheckRun",
                                                        "name": "test-and-build (ubuntu)",
                                                        "isRequired": True,
                                                    },
                                                    {
                                                        "__typename": "CheckRun",
                                                        "name": "release ready",
                                                        "isRequired": False,
                                                    },
                                                    {
                                                        "__typename": "StatusContext",
                                                        "context": "ci/required",
                                                        "isRequired": True,
                                                    },
                                                ],
                                            }
                                        }
                                    }
                                }
                            ]
                        }
                    }
                }
            }
        }

    repository.api = api

    contexts = repository.required_check_contexts(17200)

    assert contexts == [
        {"name": "test-and-build (ubuntu)", "kind": "CheckRun"},
        {"name": "ci/required", "kind": "StatusContext"},
    ]
    method, path, body = calls[0]
    assert (method, path) == ("POST", "/graphql")
    assert body["variables"] == {"owner": "owner", "name": "repo", "number": 17200}
    assert "isRequired(pullRequestNumber:$number)" in body["query"]


def test_required_check_contexts_rejects_an_over_long_rollup():
    """A truncated rollup must fail loudly instead of reporting a partial set."""
    repository = object.__new__(github_client.GitHubRepository)
    repository.repository = "owner/repo"
    repository.api = lambda *args, **kwargs: {
        "data": {
            "repository": {
                "pullRequest": {
                    "commits": {
                        "nodes": [
                            {
                                "commit": {
                                    "statusCheckRollup": {
                                        "contexts": {
                                            "pageInfo": {"hasNextPage": True},
                                            "nodes": [],
                                        }
                                    }
                                }
                            }
                        ]
                    }
                }
            }
        }
    }

    with pytest.raises(RuntimeError, match="one page"):
        repository.required_check_contexts(2)


def test_required_check_contexts_raises_on_graphql_errors():
    """A GraphQL error must surface, so the caller can fail closed."""
    repository = object.__new__(github_client.GitHubRepository)
    repository.repository = "owner/repo"
    repository.api = lambda *args, **kwargs: {
        "errors": [{"message": "A pull request ID or pull request number is required."}]
    }

    with pytest.raises(RuntimeError, match="required-check query failed"):
        repository.required_check_contexts(2)
