"""The Bitbucket Data Center review relay script, against a fake OpenHands API."""

import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "skills" / "bitbucket-data-center-review-relay" / "scripts" / "main.py"
PR_OPENED = json.loads((ROOT / "tests" / "fixtures" / "bitbucket-data-center" / "pr-opened.json").read_text())

OWN = "6f9d2c1e-1b2a-4c3d-8e9f-0a1b2c3d4e5f"
OTHER = "0b1c2d3e-4f5a-4b6c-9d7e-8f9a0b1c2d3e"
LINK = "https://openhands.example.com/conversations/{}"


@pytest.fixture
def relay(monkeypatch):
    spec = importlib.util.spec_from_file_location("review_relay", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module.time, "sleep", lambda _: None)
    return module


@pytest.fixture
def config(relay, tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"repository": "https://bitbucket.example.com/scm/ENG/payments.git", "ignore_authors": "ci-bot, Lint-Bot"}))
    return relay.load_config(path)


def _event(event_key="pr:comment:added", *, text="Please rename total.", author="reviewer", conversation=OWN, number=12):
    payload = deepcopy(PR_OPENED)
    payload["eventKey"] = event_key
    payload["pullRequest"]["id"] = number
    payload["pullRequest"]["description"] = f"Rounds totals.\n\nOpenHands conversation: {LINK.format(conversation)}"
    if event_key == "pr:comment:added":
        payload["comment"] = {"id": 301, "text": text, "author": {"name": author, "slug": author, "displayName": author.title()}}
    else:
        payload["participant"] = {"user": {"name": author, "slug": author, "displayName": author.title()}, "status": "NEEDS_WORK"}
    return {"automation_id": "a1", "event": payload}


def _conversation(conversation_id, *, number=12, repository="ENG/payments", sandbox="sb-1"):
    return {
        "id": conversation_id,
        "sandbox_id": sandbox,
        "pull_requests": [{"number": number, "repository": repository, "git_provider": "bitbucket_data_center"}],
    }


class FakeOpenHands:
    """The subset of the app server API the relay calls."""

    def __init__(self, conversations, sandboxes, send_statuses=(200,)):
        self.conversations_by_id = {c["id"]: c for c in conversations}
        self.sandboxes = sandboxes
        self.send_statuses = list(send_statuses)
        self.calls = []
        self.sent = []

    def call(self, method, path, body=None):
        self.calls.append((method, path))
        if path.startswith("/api/v1/app-conversations?"):
            ids = [part.split("=", 1)[1] for part in path.split("?", 1)[1].split("&")]
            return 200, [self.conversations_by_id.get(i) for i in ids]
        if path.startswith("/api/v1/sandboxes?id="):
            sandbox_id = path.split("=", 1)[1]
            state = self.sandboxes.get(sandbox_id)
            if isinstance(state, list):
                state = state.pop(0) if len(state) > 1 else state[0]
            return 200, [{"id": sandbox_id, "status": state} if state else None]
        if path.endswith("/resume"):
            return 200, {"success": True}
        if path.endswith("/send-message"):
            status = self.send_statuses.pop(0) if len(self.send_statuses) > 1 else self.send_statuses[0]
            if status == 200:
                self.sent.append((path.split("/")[4], body["content"][0]["text"]))
            return status, {"detail": "not ready"}
        raise AssertionError(f"unexpected call {method} {path}")


def _api(relay, fake):
    api = relay.OpenHands("https://openhands.example.com", "key")
    api.call = fake.call
    return api


def test_a_comment_reaches_the_conversation_that_opened_the_pull_request(relay, config):
    fake = FakeOpenHands([_conversation(OWN)], {"sb-1": "RUNNING"})

    assert relay.relay(_event(), config, _api(relay, fake)) == "sent"

    [(conversation_id, text)] = fake.sent
    assert conversation_id == OWN
    assert "Please rename total." in text
    assert "pull request #12 in ENG/payments" in text
    assert "[openhands]" in text


def test_a_paused_sandbox_is_resumed_before_sending(relay, config):
    fake = FakeOpenHands([_conversation(OWN)], {"sb-1": ["PAUSED", "STARTING", "RUNNING"]}, send_statuses=(503, 200))

    assert relay.relay(_event(), config, _api(relay, fake)) == "sent"

    assert ("POST", "/api/v1/sandboxes/sb-1/resume") in fake.calls
    assert len(fake.sent) == 1


def test_a_needs_work_review_is_relayed(relay, config):
    fake = FakeOpenHands([_conversation(OWN)], {"sb-1": "RUNNING"})

    assert relay.relay(_event("pr:reviewer:needs_work"), config, _api(relay, fake)) == "sent"

    assert "as needing work" in fake.sent[0][1]


def test_an_inline_reply_names_its_file_and_parent(relay, config):
    event = _event()
    event["event"]["comment"]["anchor"] = {"path": "src/ledger.py", "line": 40}
    event["event"]["commentParentId"] = 299
    fake = FakeOpenHands([_conversation(OWN)], {"sb-1": "RUNNING"})

    relay.relay(event, config, _api(relay, fake))

    assert "src/ledger.py, line 40" in fake.sent[0][1]
    assert "replies to comment 299" in fake.sent[0][1]


@pytest.mark.parametrize(
    "event",
    [
        _event(text="[openhands] Renamed it in a1b2c3."),
        _event(text="  [openhands] Done."),
        _event(author="ci-bot"),
        _event(author="lint-bot"),
        _event("pr:comment:edited"),
        _event("pr:reviewer:approved"),
    ],
    ids=["agent reply", "agent reply after spaces", "ignored account", "ignored account in another case", "edited", "approved"],
)
def test_the_agent_and_ignored_accounts_never_trigger_a_message(relay, config, event):
    fake = FakeOpenHands([_conversation(OWN)], {"sb-1": "RUNNING"})

    assert relay.relay(event, config, _api(relay, fake)) == "skipped"

    assert fake.calls == []


def test_an_edited_link_to_another_conversation_of_the_owner_is_refused(relay, config):
    other = _conversation(OTHER, number=5, sandbox="sb-2")
    fake = FakeOpenHands([_conversation(OWN), other], {"sb-1": "RUNNING", "sb-2": "RUNNING"})

    with pytest.raises(relay.Refused, match="refused: .* pull request #12 in ENG/payments; nothing was sent"):
        relay.relay(_event(conversation=OTHER), config, _api(relay, fake))

    assert fake.sent == []
    assert not any(path.startswith("/api/v1/sandboxes") for _, path in fake.calls)


@pytest.mark.parametrize(
    "recorded",
    [
        {"number": 12, "repository": "ENG/web", "git_provider": "bitbucket_data_center"},
        {"number": 13, "repository": "ENG/payments", "git_provider": "bitbucket_data_center"},
        {"number": 12, "repository": None, "git_provider": "bitbucket_data_center"},
        {"number": 12, "repository": "ENG/payments", "git_provider": "github"},
    ],
    ids=["another repository", "another number", "no repository", "another provider"],
)
def test_only_an_exact_record_counts(relay, config, recorded):
    conversation = {"id": OWN, "sandbox_id": "sb-1", "pull_requests": [recorded]}
    fake = FakeOpenHands([conversation], {"sb-1": "RUNNING"})

    with pytest.raises(relay.Refused):
        relay.relay(_event(), config, _api(relay, fake))


def test_the_repository_compares_ignoring_case(relay, config):
    fake = FakeOpenHands([_conversation(OWN, repository="eng/PAYMENTS")], {"sb-1": "RUNNING"})

    assert relay.relay(_event(), config, _api(relay, fake)) == "sent"


def test_two_pull_requests_each_reach_their_own_conversation(relay, config):
    fake = FakeOpenHands(
        [_conversation(OWN, number=12), _conversation(OTHER, number=13, sandbox="sb-2")],
        {"sb-1": "RUNNING", "sb-2": "RUNNING"},
    )
    api = _api(relay, fake)

    relay.relay(_event(number=12, text="first"), config, api)
    relay.relay(_event(number=13, text="second", conversation=OTHER), config, api)

    assert [(c, "first" in t, "second" in t) for c, t in fake.sent] == [(OWN, True, False), (OTHER, False, True)]


def test_a_description_without_a_link_is_ignored(relay, config):
    event = _event()
    event["event"]["pullRequest"]["description"] = "Opened by hand."
    fake = FakeOpenHands([], {})

    assert relay.relay(event, config, _api(relay, fake)) == "skipped"


def test_a_deleted_sandbox_fails_clearly_and_replies_on_the_pull_request(relay, config, monkeypatch):
    replies = []
    monkeypatch.setattr(relay, "bitbucket_token", lambda: "token")
    monkeypatch.setattr(relay, "request", lambda method, url, body=None, headers=None: replies.append((url, body)) or (201, {}))
    fake = FakeOpenHands([_conversation(OWN)], {})

    with pytest.raises(relay.Failed, match="sb-1 is gone"):
        relay.relay(_event(), config, _api(relay, fake))

    [(url, body)] = replies
    assert url == "https://bitbucket.example.com/rest/api/1.0/projects/ENG/repos/payments/pull-requests/12/comments"
    assert body["text"].startswith("[openhands] ")
    assert fake.sent == []


def test_without_a_token_the_failure_is_only_logged(relay, config, monkeypatch, capsys):
    monkeypatch.setattr(relay, "bitbucket_token", lambda: None)
    fake = FakeOpenHands([_conversation(OWN)], {"sb-1": "RUNNING"}, send_statuses=(400,))

    with pytest.raises(relay.Failed, match="send-message returned 400"):
        relay.relay(_event(), config, _api(relay, fake))

    assert "not replying on the pull request" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("repository", "expected"),
    [
        ("https://bitbucket.example.com/scm/ENG/payments.git", ("https://bitbucket.example.com", "eng/payments")),
        ("https://example.com/bitbucket/scm/eng/payments", ("https://example.com/bitbucket", "eng/payments")),
        ("https://bitbucket.example.com/scm/~developer/sandbox.git", ("https://bitbucket.example.com", "~developer/sandbox")),
    ],
)
def test_config_reads_the_server_and_repository_from_the_clone_url(relay, tmp_path, repository, expected):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"repository": repository, "ignore_authors": ""}))

    config = relay.load_config(path)

    assert (config["bitbucket_url"], config["repository"]) == expected
    assert config["ignore_authors"] == set()


def test_config_rejects_a_url_that_is_not_a_clone_url(relay, tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"repository": "ENG/payments"}))

    with pytest.raises(ValueError):
        relay.load_config(path)
