"""The game-dev starter's serve.py listens on loopback unless told otherwise."""

import http.server
import runpy
import sys
from pathlib import Path

import pytest

SERVE = Path(__file__).parent.parent / "skills/game-dev/assets/html5-starter/serve.py"


@pytest.mark.parametrize(
    ("args", "address"),
    [
        ([], ("127.0.0.1", 12000)),
        (["8080"], ("127.0.0.1", 8080)),
        (["--bind", "0.0.0.0"], ("0.0.0.0", 12000)),
        (["8080", "--bind", "0.0.0.0"], ("0.0.0.0", 8080)),
    ],
)
def test_serve_address(monkeypatch, args, address):
    served = []

    class FakeServer:
        def __init__(self, server_address, handler):
            served.append(server_address)

        def serve_forever(self):
            pass

    monkeypatch.setattr(http.server, "ThreadingHTTPServer", FakeServer)
    monkeypatch.setattr(sys, "argv", [str(SERVE), *args])
    runpy.run_path(str(SERVE), run_name="__main__")
    assert served == [address]
