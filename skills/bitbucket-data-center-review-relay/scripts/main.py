"""Relay Bitbucket Data Center review feedback to the conversation that opened the pull request.

Runs as a script automation on the bitbucket_data_center event source. For a new
pull request comment, or a reviewer marking the pull request as needing work, it
finds the OpenHands conversation linked in the pull request description, checks
that this conversation opened this pull request, resumes its sandbox when it is
paused and sends the feedback as the next message. Standard library only.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

RELAYED_EVENTS = ("pr:comment:added", "pr:reviewer:needs_work")
LINK = re.compile(r"/conversations/([0-9a-fA-F]{8}-?(?:[0-9a-fA-F]{4}-?){3}[0-9a-fA-F]{12})")
RESUME_BUDGET_SECONDS = 180
SEND_BUDGET_SECONDS = 90
POLL_SECONDS = 3
RETRY_SEND = (409, 500, 502, 503, 504)


class Failed(Exception):
    """The relay could not deliver feedback it should have delivered."""


class Refused(Failed):
    """The linked conversation did not open this pull request, so nothing was sent."""


def request(method, url, body=None, headers=None, timeout=30):
    """Return (status, parsed body); an HTTP error is a status, not an exception."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            raw = response.read()
            try:
                return response.status, json.loads(raw) if raw.strip() else None
            except ValueError:
                return response.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:500]
        error.close()
        return error.code, detail
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        return 0, str(error)


def log(message):
    print(f"relay: {message}", flush=True)


def load_config(path="config.json"):
    config = json.loads(Path(path).read_text())
    repository = str(config.get("repository") or "").strip()
    match = re.search(r"^(https?://.+?)/scm/([^/]+)/([^/]+?)(?:\.git)?/?$", repository, re.IGNORECASE)
    if not match:
        raise ValueError(f"Repository must be a Bitbucket Data Center HTTP clone URL: {repository!r}")
    ignored = config.get("ignore_authors") or []
    if isinstance(ignored, str):
        ignored = ignored.split(",")
    return {
        "bitbucket_url": match.group(1),
        "repository": f"{match.group(2)}/{match.group(3)}".lower(),
        "ignore_authors": {name.strip().lower() for name in ignored if name and name.strip()},
        "marker": str(config.get("marker") or "[openhands]"),
    }


def event_from_envelope(envelope):
    event = envelope.get("event") or {}
    if "eventKey" not in event and isinstance(event.get("payload"), dict):
        event = event["payload"]
    return event


def repository_of(pull_request):
    repo = (pull_request.get("toRef") or {}).get("repository") or {}
    return f"{(repo.get('project') or {}).get('key', '')}/{repo.get('slug', '')}"


def feedback_author(event):
    if event.get("eventKey") == "pr:comment:added":
        user = (event.get("comment") or {}).get("author") or {}
    else:
        user = (event.get("participant") or {}).get("user") or event.get("actor") or {}
    return user


def skip_reason(event, config):
    """Why this event is not relayed, or None to relay it."""
    key = event.get("eventKey")
    if key not in RELAYED_EVENTS:
        return f"event {key} is not relayed"
    if repository_of(event.get("pullRequest") or {}).lower() != config["repository"]:
        return "the pull request is in another repository"
    author = feedback_author(event)
    names = {str(author.get(field) or "").lower() for field in ("name", "slug")} - {""}
    if names & config["ignore_authors"]:
        return f"author {author.get('name')} is ignored"
    text = (event.get("comment") or {}).get("text") or ""
    if key == "pr:comment:added" and text.lstrip().startswith(config["marker"]):
        return f"the comment starts with {config['marker']}"
    return None


def opened_this_pull_request(conversation, repository, number):
    """True when the conversation recorded opening this pull request.

    The built-in create pull request tool stores the number and the repository
    (PROJECT/slug) in the conversation's ``pull_requests``. Comparing them keeps
    an edited link from steering feedback to another conversation.
    """
    for entry in conversation.get("pull_requests") or []:
        provider = entry.get("git_provider")
        if provider and provider != "bitbucket_data_center":
            continue
        if entry.get("number") == number and str(entry.get("repository") or "").lower() == repository.lower():
            return True
    return False


def message_text(event, marker):
    pull_request = event.get("pullRequest") or {}
    author = feedback_author(event)
    who = author.get("displayName") or author.get("name") or "A reviewer"
    where = f"pull request #{pull_request.get('id')} in {repository_of(pull_request)}"
    if event.get("eventKey") == "pr:reviewer:needs_work":
        lines = [f"{who} marked {where} as needing work."]
    else:
        comment = event.get("comment") or {}
        lines = [f"New review comment from {who} on {where} (comment id {comment.get('id')})."]
        anchor = comment.get("anchor") or {}
        if anchor.get("path"):
            line = f", line {anchor['line']}" if anchor.get("line") else ""
            lines.append(f"It is on {anchor['path']}{line}.")
        if event.get("commentParentId"):
            lines.append(f"It replies to comment {event['commentParentId']}.")
        lines += ["", comment.get("text") or ""]
    lines += [
        "",
        f"Address it in the checkout you already have, then push to the pull request branch. "
        f"Start every comment you post on the pull request with {marker} so it is not sent back to you.",
    ]
    return "\n".join(lines)


class OpenHands:
    def __init__(self, base, key):
        self.base = base.rstrip("/")
        self.headers = {"Authorization": f"Bearer {key}"}

    def call(self, method, path, body=None):
        return request(method, self.base + path, body, self.headers)

    def conversations(self, ids):
        query = "&".join(f"ids={conversation_id}" for conversation_id in ids)
        status, found = self.call("GET", f"/api/v1/app-conversations?{query}")
        if status != 200 or not isinstance(found, list):
            raise Failed(f"could not read conversations ({status}): {str(found)[:200]}")
        return [conversation for conversation in found if conversation]

    def wait_running(self, sandbox_id):
        started = time.monotonic()
        resumed = False
        while True:
            status, found = self.call("GET", f"/api/v1/sandboxes?id={sandbox_id}")
            sandbox = found[0] if status == 200 and isinstance(found, list) and found else None
            state = (sandbox or {}).get("status")
            if state == "RUNNING":
                log(f"sandbox running after {time.monotonic() - started:.1f}s (resumed={resumed})")
                return
            if status == 200 and state in (None, "MISSING", "ERROR"):
                raise Failed(f"the conversation's sandbox {sandbox_id} is {state or 'gone'}; it may have been deleted")
            if state == "PAUSED" and not resumed:
                log(f"resume {self.call('POST', f'/api/v1/sandboxes/{sandbox_id}/resume')[0]}")
                resumed = True
            if time.monotonic() - started > RESUME_BUDGET_SECONDS:
                raise Failed(f"sandbox {sandbox_id} is still {state or status} after {RESUME_BUDGET_SECONDS}s")
            time.sleep(POLL_SECONDS)

    def send(self, conversation_id, text):
        message = {"role": "user", "content": [{"type": "text", "text": text}], "run": True}
        started = time.monotonic()
        while True:
            status, answer = self.call("POST", f"/api/v1/app-conversations/{conversation_id}/send-message", message)
            if status == 200:
                return
            # The agent server needs a moment after a resume.
            if status not in RETRY_SEND or time.monotonic() - started > SEND_BUDGET_SECONDS:
                raise Failed(f"send-message returned {status}: {str(answer)[:300]}")
            time.sleep(POLL_SECONDS)


def bitbucket_token():
    """The run owner's Bitbucket Data Center token, or None when the run cannot read it."""
    base = os.environ.get("OPENHANDS_CLOUD_API_URL", "").rstrip("/")
    sandbox_id = os.environ.get("SANDBOX_ID")
    session_key = os.environ.get("SESSION_API_KEY")
    if not (base and sandbox_id and session_key):
        return None
    # The legacy connection and OAuth v2 login expose the token under different names.
    for name in ("bitbucket_data_center_token", "BITBUCKET_DATA_CENTER_TOKEN"):
        req = urllib.request.Request(
            f"{base}/api/v1/sandboxes/{sandbox_id}/settings/secrets/{name}",
            headers={"X-Session-API-Key": session_key},
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                token = response.read().decode().strip()
            if token:
                return token
        except (urllib.error.URLError, OSError):
            continue
    return None


def reply_on_pull_request(config, pull_request, text):
    """Best effort: tell the reviewer on the pull request that the relay failed."""
    token = bitbucket_token()
    if not token:
        log("no Bitbucket Data Center token available to this run; not replying on the pull request")
        return
    project, slug = repository_of(pull_request).split("/", 1)
    url = (
        f"{config['bitbucket_url']}/rest/api/1.0/projects/{project}/repos/{slug}"
        f"/pull-requests/{pull_request.get('id')}/comments"
    )
    status, _ = request("POST", url, {"text": f"{config['marker']} {text}"}, {"Authorization": f"Bearer {token}"})
    log(f"pull request reply {status}")


def relay(envelope, config, api):
    """Deliver one event. Returns a short outcome; raises Refused or Failed when nothing was delivered."""
    event = event_from_envelope(envelope)
    reason = skip_reason(event, config)
    if reason:
        log(f"skipped: {reason}")
        return "skipped"
    pull_request = event.get("pullRequest") or {}
    repository = repository_of(pull_request)
    number = pull_request.get("id")
    ids = list(dict.fromkeys(match.lower() for match in LINK.findall(pull_request.get("description") or "")))
    if not ids:
        log("skipped: the pull request description has no OpenHands conversation link")
        return "skipped"
    verified = [c for c in api.conversations(ids) if opened_this_pull_request(c, repository, number)]
    if not verified:
        # A failed run keeps the reason in the run history, where the owner sees it.
        raise Refused(
            f"refused: no linked conversation ({', '.join(ids)}) recorded opening pull request "
            f"#{number} in {repository}; nothing was sent"
        )
    conversation = verified[0]
    conversation_id = conversation["id"]
    log(f"pull request #{number} in {repository} belongs to conversation {conversation_id}")
    try:
        api.wait_running(conversation["sandbox_id"])
        api.send(conversation_id, message_text(event, config["marker"]))
    except Failed as error:
        reply_on_pull_request(
            config,
            pull_request,
            f"This feedback was not delivered to the OpenHands conversation that opened this pull request: {error}.",
        )
        raise Failed(f"conversation {conversation_id}: {error}") from error
    log(f"sent to conversation {conversation_id}")
    return "sent"


def callback(status, error=None):
    url = os.environ.get("AUTOMATION_CALLBACK_URL")
    if not url:
        return
    body = {"status": status, "run_id": os.environ.get("AUTOMATION_RUN_ID", "")}
    if error:
        body["error"] = error[:1000]
    key = os.environ.get("AUTOMATION_CALLBACK_API_KEY") or os.environ.get("OPENHANDS_API_KEY", "")
    log(f"callback {request('POST', url, body, {'Authorization': f'Bearer {key}'})[0]}")


def main():
    try:
        config = load_config()
        api = OpenHands(os.environ["OPENHANDS_CLOUD_API_URL"], os.environ["OPENHANDS_API_KEY"])
        relay(json.loads(os.environ.get("AUTOMATION_EVENT_PAYLOAD") or "{}"), config, api)
    except Exception as error:  # noqa: BLE001 - every failure is reported to the run
        log(f"failed: {error}")
        callback("FAILED", str(error))
        sys.exit(1)
    callback("COMPLETED")


if __name__ == "__main__":
    main()
