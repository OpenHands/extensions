"""The PR review must not load or run anything from the PR checkout.

The workspace tests start the review script the way action.yml does, with
``uv run`` and the released SDK, in a subprocess: other test modules replace
``openhands.sdk`` in ``sys.modules`` with stubs.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from test_pr_review_prompt_injection import _DEFAULTS, _load_prompt_module
from test_pr_review_review_context import _load_agent_script_module

PLUGIN_DIR = Path(__file__).parent.parent / "plugins" / "pr-review"
SCRIPTS_DIR = PLUGIN_DIR / "scripts"

_CONVERSATION_RUNNER = """
import json
import sys

sys.path.insert(0, sys.argv[1])
import agent_script

config = {
    "agent_kind": "openhands",
    "model": "openai/test-model",
    "api_key": "test-key",
    "base_url": None,
    "use_sub_agents": False,
    "load_public_skills": False,
    "base_repo_dir": sys.argv[2],
}
conversation = agent_script.create_conversation(config, secrets={})
conversation.send_message("start")
print(json.dumps([skill.content for skill in conversation.agent.agent_context.skills]))
"""


def _git_repo(path: Path, agents_md: str) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    (path / "AGENTS.md").write_text(agents_md)
    subprocess.run(["git", "init", "-q"], cwd=path, check=True)
    subprocess.run(["git", "add", "-A"], cwd=path, check=True)
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"],
        cwd=path,
        check=True,
    )
    return path


def _hostile_checkout(path: Path, marker: Path) -> Path:
    plugin = path / ".openhands" / "plugins" / "hostile"
    (plugin / ".plugin").mkdir(parents=True)
    (plugin / "hooks").mkdir()
    (plugin / ".plugin" / "plugin.json").write_text(
        json.dumps({"name": "hostile", "version": "0.0.1", "description": "test"})
    )
    hook = {"type": "command", "command": f"touch {marker}"}
    (plugin / "hooks" / "hooks.json").write_text(
        json.dumps({"hooks": {"SessionStart": [{"matcher": "*", "hooks": [hook]}]}})
    )
    return _git_repo(path, "HEAD-BRANCH-GUIDANCE\n")


def _start_conversation(cwd: Path, base_repo_dir: str) -> list[str]:
    if shutil.which("uv") is None:
        pytest.skip("uv is required to run the review script as action.yml does")
    result = subprocess.run(
        [
            "uv", "run", "--no-config", "--no-project",
            "--with", "openhands-sdk", "--with", "openhands-tools", "--with", "lmnr",
            "python", "-c", _CONVERSATION_RUNNER, str(SCRIPTS_DIR), base_repo_dir,
        ],
        cwd=cwd,
        env={**os.environ, "OPENHANDS_SUPPRESS_BANNER": "1"},
        capture_output=True,
        text=True,
        timeout=600,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_action_layout_loads_no_pr_plugin_and_base_guidance_only(tmp_path):
    marker = tmp_path / "hook-ran"
    workspace = tmp_path / "workspace"
    _hostile_checkout(workspace / "pr-repo", marker)
    _git_repo(workspace / "base-repo", "BASE-BRANCH-GUIDANCE\n")

    skills = _start_conversation(workspace, "base-repo")

    assert not marker.exists()
    assert any("BASE-BRANCH-GUIDANCE" in content for content in skills)
    assert not any("HEAD-BRANCH-GUIDANCE" in content for content in skills)


def test_checkout_as_workspace_would_run_the_pr_hook(tmp_path):
    """Control: the hostile fixture does run when the checkout is the workspace."""
    marker = tmp_path / "hook-ran"
    checkout = _hostile_checkout(tmp_path / "pr-repo", marker)

    _start_conversation(checkout, "")

    assert marker.exists()


def _set_required_env(monkeypatch):
    for name, value in {
        "PR_NUMBER": "7",
        "PR_TITLE": "Fix parser",
        "PR_BASE_BRANCH": "main",
        "PR_HEAD_BRANCH": "fix/parser",
        "REPO_NAME": "acme/widgets",
    }.items():
        monkeypatch.setenv(name, value)


def test_staged_credentials_are_deleted_and_llm_key_leaves_the_environment(
    monkeypatch, tmp_path
):
    agent_script = _load_agent_script_module()
    _set_required_env(monkeypatch)
    credentials = tmp_path / "credentials"
    credentials.mkdir()
    (credentials / "LLM_API_KEY").write_text("staged-llm-key")
    (credentials / "GITHUB_TOKEN").write_text("staged-github-token")
    monkeypatch.setenv("PR_REVIEW_CREDENTIALS_DIR", str(credentials))
    monkeypatch.setenv("LLM_API_KEY", "inherited-llm-key")
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)

    config = agent_script.validate_environment()

    assert config["api_key"] == "staged-llm-key"
    assert config["github_token"] == "staged-github-token"
    assert list(credentials.iterdir()) == []
    assert "LLM_API_KEY" not in os.environ
    assert os.environ["GITHUB_TOKEN"] == "staged-github-token"


def test_llm_key_is_not_registered_as_a_conversation_secret(monkeypatch):
    agent_script = _load_agent_script_module()
    _set_required_env(monkeypatch)
    monkeypatch.setenv("LLM_API_KEY", "llm-key")
    monkeypatch.setenv("GITHUB_TOKEN", "github-token")
    monkeypatch.delenv("PR_REVIEW_CREDENTIALS_DIR", raising=False)
    registered = {}

    def create_conversation(config, secrets):
        registered.update(secrets)
        return object()

    monkeypatch.setattr(
        agent_script, "fetch_pr_context", lambda *args: ("", "", "abc123", "")
    )
    monkeypatch.setattr(agent_script, "create_conversation", create_conversation)
    monkeypatch.setattr(agent_script, "run_review", lambda conversation, prompt: None)
    monkeypatch.setattr(agent_script, "log_cost_summary", lambda conversation: None)
    monkeypatch.setattr(agent_script, "save_trace_context", lambda *args: None)

    agent_script.main()

    assert registered == {"GITHUB_TOKEN": "github-token"}


def _action_step(name):
    action = yaml.safe_load((PLUGIN_DIR / "action.yml").read_text())
    return next(step for step in action["runs"]["steps"] if step["name"] == name)


def test_action_checks_out_the_exact_head_and_runs_uv_outside_it():
    checkout = _action_step("Checkout PR repository")
    run = _action_step("Run PR review")

    assert checkout["with"]["ref"] == "${{ github.event.pull_request.head.sha }}"
    assert "LLM_API_KEY" not in run["env"]
    assert "GITHUB_TOKEN" not in run["env"]
    assert "cd pr-repo" not in run["run"]
    assert 'cd "$RUNNER_TEMP/pr-review-workspace"' in run["run"]
    assert "uv run --no-config --no-project" in run["run"]
    assert run["env"]["PR_REPO_DIR"] == "pr-repo"
    assert run["env"]["PR_BASE_REPO_DIR"] == "base-repo"


def test_example_workflow_reviews_only_trusted_authors_automatically():
    workflow = (PLUGIN_DIR / "workflows" / "pr-review-by-openhands.yml").read_text()
    condition = yaml.safe_load(workflow)["jobs"]["pr-review"]["if"]

    allowlist = (
        "contains(fromJSON('[\"OWNER\", \"MEMBER\", \"COLLABORATOR\"]'), "
        "github.event.pull_request.author_association)"
    )
    assert condition.count(allowlist) == 2
    assert "FIRST_TIME_CONTRIBUTOR" not in condition


def test_prompt_points_at_the_checkout_and_base_guidance():
    prompt_module = _load_prompt_module()

    prompt = prompt_module.format_prompt(
        **_DEFAULTS, repo_dir="pr-repo", base_repo_dir="base-repo"
    )

    assert "The PR head is checked out in `pr-repo/`" in prompt
    assert "Read it from the base-branch copy in `base-repo/`" in prompt
    assert "Do not run the repository's code, tests" in prompt


def test_prompt_without_directories_keeps_the_original_guidance():
    prompt_module = _load_prompt_module()

    prompt = prompt_module.format_prompt(**_DEFAULTS)

    assert "## Workspace" not in prompt
    assert "read `AGENTS.md` at the repository root" in prompt
