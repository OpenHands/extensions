"""Shared GitHub transport and repository operations for GitHub automations."""

import argparse
import json
import os
import re
import subprocess
from functools import cached_property
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import Request, urlopen

# The secret name of the GitHub token an OpenHands Cloud or Enterprise user's
# connected GitHub integration provides: how this run's sandbox serves it, and
# how a conversation sees it in its environment.
CLOUD_GITHUB_TOKEN_SECRET = "github_token"
CLOUD_GITHUB_TOKEN_ENV = "GITHUB_TOKEN"
_ERROR_SUMMARY_LIMIT = 500
_SENSITIVE_VALUE_RE = re.compile(
    r"(?i)\b((?:[a-z0-9_.-]*(?:authorization|api[_-]?key|access[_-]?token|"
    r"refresh[_-]?token|webhook[_-]?secret|secret|password|passwd|"
    r"credential|cookie)[a-z0-9_.-]*))(\s*[\"']?\s*[:=]\s*)"
    r'(\[[^\]\r\n]*\]|"[^"\r\n]*"|\'[^\'\r\n]*\'|[^\s,;}\]]+)'
)
_AUTH_VALUE_RE = re.compile(r"(?i)\b(?:Bearer|Basic)\s+(?:\[[^\]\r\n]*\]|[^,\s;}\]]+)")
_GITHUB_TOKEN_RE = re.compile(
    r"\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b"
)
_OPENAI_TOKEN_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")
_JWT_RE = re.compile(
    r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"
)
_URL_CREDENTIALS_RE = re.compile(r"(https?://)[^/@\s:]+:[^/@\s]+@", re.IGNORECASE)


def safe_error_summary(exc: Exception, secret: str | None = None) -> str:
    """Return a bounded exception message with common credential forms redacted."""
    summary = str(exc).strip()
    if secret:
        summary = summary.replace(secret, "[REDACTED]")
    summary = _URL_CREDENTIALS_RE.sub(r"\1[REDACTED]@", summary)
    summary = _AUTH_VALUE_RE.sub("[REDACTED]", summary)
    summary = _GITHUB_TOKEN_RE.sub("[REDACTED]", summary)
    summary = _OPENAI_TOKEN_RE.sub("[REDACTED]", summary)
    summary = _JWT_RE.sub("[REDACTED]", summary)
    summary = _SENSITIVE_VALUE_RE.sub(r"\1\2[REDACTED]", summary)
    summary = " ".join(summary.split()) or "No error message provided"
    if len(summary) > _ERROR_SUMMARY_LIMIT:
        summary = summary[:_ERROR_SUMMARY_LIMIT] + "..."
    return summary


def safe_error_cause(exc: Exception, secret: str | None = None) -> RuntimeError:
    """Preserve the source type and summary without retaining its raw traceback."""
    return RuntimeError(f"{type(exc).__name__}: {safe_error_summary(exc, secret)}")


def is_cloud_run() -> bool:
    """Whether this run is on OpenHands Cloud or Enterprise.

    The automation service hands a run the Agent Server URL only on a local
    Agent Canvas; elsewhere the run talks to the OpenHands API instead.
    """
    return bool(os.environ.get("OPENHANDS_CLOUD_API_URL")) and not os.environ.get(
        "AGENT_SERVER_URL"
    )


def _load_cloud_secret(name: str) -> str | None:
    """Read one named secret of this run's sandbox from the OpenHands API."""
    api = os.environ["OPENHANDS_CLOUD_API_URL"].rstrip("/")
    request = Request(
        f"{api}/api/v1/sandboxes/{os.environ['SANDBOX_ID']}/settings/secrets/{name}",
        headers={"X-Session-API-Key": os.environ["SESSION_API_KEY"]},
    )
    try:
        with urlopen(request, timeout=90) as response:
            return response.read().decode().strip()
    except HTTPError as exc:
        if exc.code == 404:
            return None
        raise


def _load_secret(name: str) -> str:
    """Read one named secret from the environment, or from the configured Agent
    Server on a local run and the OpenHands API on a cloud one."""
    value = os.environ.get(name)
    if value:
        return value

    if is_cloud_run():
        value = _load_cloud_secret(name)
    else:
        from openhands.sdk.workspace import RemoteWorkspace

        workspace = RemoteWorkspace(
            host=os.environ["AGENT_SERVER_URL"],
            api_key=os.environ["SESSION_API_KEY"],
            working_dir=os.environ.get("WORKSPACE_BASE", "/workspace"),
        )
        try:
            secret = workspace.get_secrets([name]).get(name)
            value = secret.get_value() if secret else None
        finally:
            workspace.reset_client()
    if not value:
        raise ValueError(f"The GitHub credential {name} is unavailable")
    return value


def github_request(
    token: str,
    method: str,
    path: str,
    params: dict | None = None,
    body: dict | None = None,
    accept: str = "application/vnd.github+json",
) -> tuple:
    url = f"https://api.github.com{path}"
    if params:
        url = f"{url}?{urlencode(params)}"
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
    }
    data = json.dumps(body).encode() if body is not None else None
    req = Request(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=90) as r:
        raw = r.read()
        return (json.loads(raw) if raw.strip() else {}), dict(r.headers)


def github_paginate(token: str, path: str, params: dict | None = None) -> list:
    results = []
    base_params = dict(params or {})
    base_params.setdefault("per_page", 100)
    for page in range(1, 101):
        base_params["page"] = page
        data, _ = github_request(token, "GET", path, params=base_params)
        if not isinstance(data, list):
            raise TypeError("Expected a paginated GitHub list")
        results.extend(data)
        if len(data) < int(base_params["per_page"]):
            return results
    raise RuntimeError("GitHub pagination exceeded limit")


class GitHubRepository:
    name = "GitHub automation"

    def __init__(
        self,
        config_path=Path("config.json"),
        *,
        github_token_secret,
        repository=None,
        conversation=None,
        dispatcher=None,
    ):
        self.config = json.loads(Path(config_path).read_text())
        self.repository = repository or self.config["repository"]
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", self.repository):
            raise ValueError("repository must be owner/repo")
        if not re.fullmatch(r"[A-Z_][A-Z0-9_]*", github_token_secret):
            raise ValueError(
                "Expected the environment variable containing the GitHub token"
            )
        self.token_name = github_token_secret
        try:
            self.token = _load_secret(github_token_secret)
        except ValueError:
            if (
                not is_cloud_run()
                or self.config.get("require_explicit_github_token", False)
            ):
                raise
            # No secret is saved under that name, so use the user's connected
            # GitHub integration, under the name a conversation sees it by.
            self.token = _load_cloud_secret(CLOUD_GITHUB_TOKEN_SECRET)
            if not self.token:
                raise
            self.token_name = CLOUD_GITHUB_TOKEN_ENV
        self.conversation = conversation
        self.conversation_id = str(conversation.id) if conversation else None
        self.dispatcher = dispatcher
        # A cloud run is not given a workspace base; its sandbox has /workspace.
        self.workspace = Path(os.environ.get("WORKSPACE_BASE", "/workspace"))
        self.project = self.workspace
        self.evidence = self.workspace / "evidence"
        self.evidence.mkdir(exist_ok=True)
        self._completed_dependencies = {}

    @cached_property
    def base_branch(self):
        return self.config.get("base_branch") or self.gh("GET", "")["default_branch"]

    @property
    def github_instructions(self):
        # A cloud conversation runs in a sandbox of its own, so this run's
        # workspace path means nothing to it.
        where = "your working directory" if is_cloud_run() else self.project
        return (
            f"Use `GH_TOKEN=${self.token_name} gh api` for GitHub requests. "
            "Never print the credential value. "
            f"Only {self.repository} is in scope. Work in {where}. "
            "Do not modify the automation bundle or its configuration."
        )

    def gh(self, method, path, body=None):
        return github_request(
            self.token, method, f"/repos/{self.repository}" + path, body=body
        )[0]

    def api(self, method, path, params=None, body=None):
        """Call a GitHub endpoint that is not scoped to one repository."""
        return github_request(self.token, method, path, params=params, body=body)[0]

    def shell(self, args, cwd=None, timeout=300):
        result = subprocess.run(
            args,
            cwd=cwd or self.project,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=timeout,
            check=False,
        )
        if result.returncode:
            raise RuntimeError(
                f"{args[0]} failed: {result.stdout[-4000:].replace(self.token, '[REDACTED]')}"
            )
        return result.stdout.strip()

    def comment(self, number, text):
        return self.gh(
            "POST",
            f"/issues/{number}/comments",
            {
                "body": text
                + f"\n\nFactory role: `{self.name}`; conversation: `{self.conversation_id}`."
                + "\n\n_This comment was posted by an AI agent (OpenHands)._"
            },
        )

    def open_issues(self):
        return [
            i for i in self.gh_pages("/issues?state=open") if "pull_request" not in i
        ]

    def statuses(self, sha):
        result = {}
        for item in self.gh_pages(f"/commits/{sha}/statuses"):
            result.setdefault(item["context"], item["state"])
        return result

    def check_runs(self, sha):
        """Return every check run GitHub reported for one commit SHA.

        Reading check runs needs no branch-protection or ruleset access, so this
        is the head-eligibility signal the automation's own token can always
        see. The endpoint answers with an object rather than a list, so it
        paginates through ``gh`` instead of ``gh_pages``.
        """
        runs = []
        for page in range(1, 101):
            data = self.gh("GET", f"/commits/{sha}/check-runs?per_page=100&page={page}")
            batch = data.get("check_runs") or []
            runs.extend(batch)
            if len(runs) >= int(data.get("total_count") or 0) or not batch:
                return runs
        raise RuntimeError("GitHub check-run pagination exceeded limit")

    def required_check_contexts(self, number):
        """Return the status contexts GitHub marks required on one pull request.

        `isRequired` is the merge-policy source of truth and is PR-scoped, so it
        is correct for a stacked PR whose symbolic base branch carries no branch
        rules of its own. It is a field on each context in the head's status
        check rollup and takes the pull request number, so a single GraphQL query
        answers with the required check runs and any required commit statuses,
        each already attributed to the exact head. Only contexts GitHub itself
        reports as required are returned, so an optional workflow that fails
        before creating any check run is not present.
        """
        owner, name = self.repository.split("/", 1)
        query = (
            "query($owner:String!,$name:String!,$number:Int!){"
            "repository(owner:$owner,name:$name){"
            "pullRequest(number:$number){"
            "commits(last:1){"
            "nodes{"
            "commit{"
            "statusCheckRollup{"
            "contexts(first:100){"
            "pageInfo{hasNextPage}"
            "nodes{"
            "__typename"
            " ... on CheckRun{name isRequired(pullRequestNumber:$number)}"
            " ... on StatusContext{context isRequired(pullRequestNumber:$number)}"
            "}"
            "}"
            "}"
            "}"
            "}"
            "}"
            "}"
            "}"
            "}"
        )
        data = self.api(
            "POST",
            "/graphql",
            body={
                "query": query,
                "variables": {"owner": owner, "name": name, "number": number},
            },
        )
        if data.get("errors"):
            raise RuntimeError(
                f"GitHub required-check query failed: {data['errors'][0].get('message')}"
            )
        nodes = (
            (
                ((data.get("data") or {}).get("repository") or {}).get("pullRequest")
                or {}
            )
            .get("commits", {})
            .get("nodes")
        ) or []
        contexts = (
            ((nodes[0].get("commit") or {}).get("statusCheckRollup") or {}).get(
                "contexts", {}
            )
            if nodes
            else {}
        )
        if (contexts.get("pageInfo") or {}).get("hasNextPage"):
            raise RuntimeError(
                "GitHub required-check rollup exceeds one page; the required "
                "set may be incomplete"
            )
        return [
            {
                "name": node.get("name") or node.get("context"),
                "kind": node.get("__typename"),
            }
            for node in (contexts.get("nodes") or [])
            if node.get("isRequired") and (node.get("name") or node.get("context"))
        ]

    def workflow_runs(self, sha):
        """Return every Actions workflow run GitHub reported for one commit SHA.

        A workflow that fails before any job starts - a workflow-level error, or
        a `pull_request` run whose jobs never materialize - still records a
        failed check suite, but it contributes no check runs, so the commit's
        check-run rollup and `gh pr checks` both report success. Reading the
        workflow runs directly is the only way the gate can see that failure.
        Like the check-run endpoint this answers with an object, so it paginates
        manually.
        """
        runs = []
        for page in range(1, 101):
            data = self.gh(
                "GET", f"/actions/runs?head_sha={sha}&per_page=100&page={page}"
            )
            batch = data.get("workflow_runs") or []
            runs.extend(batch)
            if len(runs) >= int(data.get("total_count") or 0) or not batch:
                return runs
        raise RuntimeError("GitHub workflow-run pagination exceeded limit")

    def completed_dependency(self, number):
        if number in self._completed_dependencies:
            return self._completed_dependencies[number]
        try:
            dependency = self.gh("GET", f"/issues/{number}")
        except HTTPError as exc:
            if exc.code == 404:
                return False
            raise
        completed = (
            dependency["state"] == "closed"
            and dependency.get("state_reason") == "completed"
        )
        self._completed_dependencies[number] = completed
        return completed

    def dependencies_complete(self, issue):
        """Honor explicit Depends on lines; unknown/incomplete issues remain blocked."""
        for line in re.findall(
            "^Depends on:\\s*(.+)$",
            issue.get("body") or "",
            re.MULTILINE | re.IGNORECASE,
        ):
            for number in re.findall("#(\\d+)", line):
                if not self.completed_dependency(number):
                    return False
        return True

    def gh_pages(self, endpoint):
        split = urlsplit(endpoint)
        return github_paginate(
            self.token,
            f"/repos/{self.repository}" + split.path,
            params=dict(parse_qsl(split.query)),
        )


def run_repositories(automation_type, conversation=None, dispatcher=None):
    parser = argparse.ArgumentParser(description=automation_type.__doc__)
    parser.add_argument("--github-token-secret")
    args = parser.parse_args()
    config = json.loads(Path("config.json").read_text())
    token_name = args.github_token_secret or config.get(
        "github_token_secret", "GITHUB_PERSONAL_ACCESS_TOKEN"
    )
    repositories = config.get("repos") or [config["repository"]]
    failures = []
    causes = []
    for repository in repositories:
        options = dict(
            github_token_secret=token_name,
            repository=repository,
            conversation=conversation,
        )
        if dispatcher is not None:
            options["dispatcher"] = dispatcher
        automation = automation_type(**options)
        try:
            automation.run()
        except Exception as exc:  # noqa: BLE001 - one repository must not block others
            summary = safe_error_summary(exc, getattr(automation, "token", None))
            failures.append(f"{repository} ({type(exc).__name__}: {summary})")
            causes.append(safe_error_cause(exc, getattr(automation, "token", None)))
            print(
                json.dumps(
                    {
                        "repository": repository,
                        "error_type": type(exc).__name__,
                        "error": summary,
                    }
                ),
                flush=True,
            )
    if failures:
        raise RuntimeError("Automation failed for: " + "; ".join(failures)) from causes[
            0
        ]
    return str(conversation.id) if conversation else None
