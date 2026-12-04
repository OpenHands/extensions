"""The game-dev skill's serve.py: where it listens, and how it sends files."""

import gzip
import http.client
import http.server
import runpy
import shutil
import sys
import threading
from pathlib import Path

import pytest

SERVE = Path(__file__).parent.parent / "skills/game-dev/assets/serve.py"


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


@pytest.fixture
def game_server(tmp_path, monkeypatch):
    """serve.py serving a copy of itself and an engine-like file, on a free port."""
    shutil.copy(SERVE, tmp_path / "serve.py")
    (tmp_path / "index.wasm").write_bytes(b"engine " * 50_000)
    handlers = []

    class CaptureServer:
        def __init__(self, server_address, handler):
            handlers.append(handler)

        def serve_forever(self):
            pass

    monkeypatch.setattr(http.server, "ThreadingHTTPServer", CaptureServer)
    monkeypatch.setattr(sys, "argv", [str(tmp_path / "serve.py")])
    runpy.run_path(str(tmp_path / "serve.py"), run_name="__main__")
    monkeypatch.undo()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handlers[0])
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def get(path, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port)
        connection.request("GET", path, headers=headers or {})
        response = connection.getresponse()
        return response, response.read()

    yield tmp_path, get
    server.shutdown()


def test_serve_gzips_when_asked_and_revalidates(game_server):
    folder, get = game_server
    engine = (folder / "index.wasm").read_bytes()

    plain, body = get("/index.wasm")
    assert (plain.status, body) == (200, engine)
    assert plain.version == 11, "browsers ignore ETags in HTTP/1.0 responses"
    assert plain.getheader("Cache-Control") == "no-cache"

    zipped, body = get("/index.wasm", {"Accept-Encoding": "gzip, br"})
    assert zipped.getheader("Content-Encoding") == "gzip"
    assert gzip.decompress(body) == engine
    assert len(body) < len(engine) / 10

    etag = zipped.getheader("ETag")
    again, body = get("/index.wasm", {"Accept-Encoding": "gzip", "If-None-Match": etag})
    assert (again.status, body) == (304, b"")


def test_serve_sends_a_new_export_at_once(game_server):
    folder, get = game_server
    first, _ = get("/index.wasm")
    (folder / "index.wasm").write_bytes(b"new engine " * 10)

    changed, body = get("/index.wasm", {"If-None-Match": first.getheader("ETag")})
    assert (changed.status, body) == (200, b"new engine " * 10)


def test_serve_reexport_with_the_same_engine_is_not_compressed_again(
    game_server, monkeypatch
):
    folder, get = game_server
    first, _ = get("/index.wasm", {"Accept-Encoding": "gzip"})
    compressed = []
    compress = gzip.compress
    monkeypatch.setattr(
        gzip, "compress", lambda *a, **k: compressed.append(1) or compress(*a, **k)
    )

    # Godot rewrites index.wasm on every export, with the same bytes.
    (folder / "index.wasm").write_bytes((folder / "index.wasm").read_bytes())
    headers = {"Accept-Encoding": "gzip", "If-None-Match": first.getheader("ETag")}
    again, body = get("/index.wasm", headers)
    assert (again.status, body, compressed) == (304, b"", [])

    (folder / "index.wasm").write_bytes(b"new engine " * 10)
    changed, body = get("/index.wasm", headers)
    assert changed.status == 200
    assert gzip.decompress(body) == b"new engine " * 10


def test_serve_still_serves_index_and_404(game_server):
    folder, get = game_server
    (folder / "index.html").write_text("<html>game</html>")
    page, body = get("/")
    assert (page.status, body) == (200, b"<html>game</html>")
    missing, _ = get("/nope.js")
    assert missing.status == 404
