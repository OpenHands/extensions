"""The automation's view of a board the extension cleaned up.

`apps/kanban-manager` deletes a ticket by marking it (`deleted: true`) rather
than unlinking the file, because the agent server's file API has no delete
endpoint. The automation reads the same store from the shell, so it has to
honour the marker in both layouts - the split `tickets/` directory and the
pre-migration single `board.json` - or a removed card would be dispatched and
patched again on the next manager cycle.
"""

import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
VIBESTORE = ROOT / "apps" / "kanban-manager" / "src" / "automation" / "vibestore.py"


def _load():
    spec = importlib.util.spec_from_file_location("kanban_vibestore", VIBESTORE)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


vibestore = _load()

WORKSPACE_ID = "w1"


@pytest.fixture()
def store(tmp_path, monkeypatch):
    """A store root of our own; store_root() reads the env on every call."""
    monkeypatch.setenv("VIBE_STORE_DIR", str(tmp_path / "vibe-manager"))
    return vibestore.store_root()


def write_ticket(store, ticket):
    path = store / "workspaces" / WORKSPACE_ID / "tickets" / ticket["id"] / "ticket.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(ticket))
    return path


def ticket(ticket_id, status="pending", **extra):
    return {"id": ticket_id, "status": status, "sort_order": 0, "created_at": 1, **extra}


def ids(board):
    return [t["id"] for t in board["tickets"]]


def test_split_layout_skips_deleted_tickets(store):
    write_ticket(store, ticket("kept"))
    write_ticket(store, ticket("gone", deleted=True, deleted_at=2))

    assert ids(vibestore.read_board(WORKSPACE_ID)) == ["kept"]


def test_split_layout_keeps_a_falsy_marker(store):
    """`deleted: false` is a live ticket, not a removed one."""
    write_ticket(store, ticket("live", deleted=False))

    assert ids(vibestore.read_board(WORKSPACE_ID)) == ["live"]


def test_legacy_layout_skips_deleted_tickets(store):
    board = store / "workspaces" / WORKSPACE_ID / "board.json"
    board.parent.mkdir(parents=True, exist_ok=True)
    board.write_text(json.dumps({
        "version": 1,
        "workspace_id": WORKSPACE_ID,
        "tickets": [ticket("kept"), ticket("gone", deleted=True)],
    }))

    assert ids(vibestore.read_board(WORKSPACE_ID)) == ["kept"]


def test_a_removed_ticket_is_not_dispatched(store):
    """read_board is what the manager cycle picks work from, so filtering it is
    the whole safety property: a removed card can never be started again."""
    write_ticket(store, ticket("done", status="finished", deleted=True))
    write_ticket(store, ticket("next"))

    board = vibestore.read_board(WORKSPACE_ID)

    assert ids(board) == ["next"]
    assert all(not t.get("deleted") for t in board["tickets"])


def test_an_empty_board_still_reads(store):
    (store / "workspaces" / WORKSPACE_ID).mkdir(parents=True, exist_ok=True)

    assert vibestore.read_board(WORKSPACE_ID)["tickets"] == []
