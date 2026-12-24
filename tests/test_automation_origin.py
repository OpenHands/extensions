import importlib.util
import io
import json
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    ("skill", "cloud", "use_workspace"),
    [
        ("github-agents-md-maintainer", False, True),
        ("github-agents-md-maintainer", True, True),
        ("github-issue-to-pr", False, True),
        ("github-pr-reviewer", False, True),
        ("github-repo-monitor", False, False),
        ("gitlab-issue-to-mr", False, True),
        ("gitlab-issue-to-mr", True, True),
        ("news-digest", False, True),
        ("news-digest", True, True),
        ("slack-channel-monitor", False, False),
        ("slack-channel-monitor", True, False),
    ],
)
@pytest.mark.parametrize("has_run_id", [False, True])
def test_poller_conversation_tags(
    skill, cloud, use_workspace, has_run_id, monkeypatch, tmp_path, request
):
    workspace = tmp_path / "automation-runs" / "workspace"
    monkeypatch.setenv("WORKSPACE_BASE", str(workspace))
    monkeypatch.setenv("AUTOMATION_ID", "automation-1")
    monkeypatch.setenv("AUTOMATION_NAME", "é" * 300)
    monkeypatch.setenv("AUTOMATION_AGENT_PROFILE_ID", "profile-1")
    monkeypatch.setenv("AUTOMATION_EVENT_PAYLOAD", '{"automation_id":"event-value"}')
    monkeypatch.setenv("AUTOMATION_RUN_ID", "run-1" if has_run_id else "")
    if cloud:
        monkeypatch.delenv("AGENT_SERVER_URL", raising=False)
        monkeypatch.setenv("OPENHANDS_CLOUD_API_URL", "https://cloud.example")
        host, endpoint = "https://cloud.example", "/api/v1/app-conversations"
    else:
        monkeypatch.delenv("OPENHANDS_CLOUD_API_URL", raising=False)
        host, endpoint = "http://agent.example", "/api/conversations"

    script = ROOT / "skills" / skill / "scripts" / "main.py"
    spec = importlib.util.spec_from_file_location(skill.replace("-", "_"), script)
    launcher = importlib.util.module_from_spec(spec)
    if skill == "slack-channel-monitor":
        source = script.read_text().split("\nPOLL_ITERATIONS = 10", 1)[0]
        exec(compile(source, str(script), "exec"), launcher.__dict__)
        request.addfinalizer(launcher._debug_log_fh.close)
    else:
        spec.loader.exec_module(launcher)

    sent = []

    def capture(req, **_kwargs):
        assert req.full_url == host + endpoint
        assert req.get_method() == "POST"
        sent.append(json.loads(req.data))
        return io.BytesIO(b'{"id":"conversation-1"}')

    monkeypatch.setattr(urllib.request, "urlopen", capture)
    monkeypatch.setattr(launcher, "_get_agent_dict", lambda *_: {"kind": "Agent"})
    monkeypatch.setattr(launcher, "_build_secrets_payload", lambda *_: {})
    monkeypatch.setattr(launcher, "_get_mcp_config", lambda *_: None, raising=False)

    options = {"workspace_dir": workspace} if use_workspace else {}
    if cloud:
        options["title"] = "Review"
    launcher.create_conversation(host, "session", "Do the work", **options)

    [payload] = sent
    assert payload["initial_message"]["content"][0]["text"] == "Do the work"
    assert "trigger" not in payload
    if cloud:
        assert payload["agent_profile_id"] == "profile-1"
    if has_run_id:
        assert payload["tags"] == {
            "automationtrigger": "automation",
            "automationrunid": "run-1",
            "automationid": "automation-1",
            "automationname": "é" * 256,
        }
    else:
        assert "tags" not in payload
