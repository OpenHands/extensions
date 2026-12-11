"""Tests for the game-dev skill's serve.py and godot_setup.py."""

import gzip
import hashlib
import http.client
import http.server
import io
import os
import runpy
import shutil
import sys
import threading
import zipfile
from pathlib import Path

import pytest

SKILL = Path(__file__).parent.parent / "skills/game-dev"
SERVE = SKILL / "assets/serve.py"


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


def test_serve_etag_names_the_bytes_sent_during_an_export(game_server):
    folder, get = game_server
    wasm = folder / "index.wasm"
    engine = wasm.read_bytes()
    get("/index.wasm")  # caches the ETag, as the skill's curl check does
    stat = wasm.stat()

    # An export rewriting index.wasm in place, caught half-written.
    wasm.write_bytes(engine[: len(engine) // 3].ljust(len(engine), b"\0"))
    os.utime(wasm, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    zipped, body = get("/index.wasm", {"Accept-Encoding": "gzip"})
    sent = gzip.decompress(body)
    assert zipped.getheader("ETag") == f'"{hashlib.sha256(sent).hexdigest()[:32]}-gz"'

    wasm.write_bytes(engine)
    headers = {"Accept-Encoding": "gzip", "If-None-Match": zipped.getheader("ETag")}
    again, body = get("/index.wasm", headers)
    assert (again.status, gzip.decompress(body)) == (200, engine)


def test_serve_still_serves_index_and_404(game_server):
    folder, get = game_server
    (folder / "index.html").write_text("<html>game</html>")
    page, body = get("/")
    assert (page.status, body) == (200, b"<html>game</html>")
    missing, _ = get("/nope.js")
    assert missing.status == 404


def zip_bytes(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def load_setup(inner):
    """godot_setup.py's functions, with a fake release holding the editor at inner."""
    module = runpy.run_path(str(SKILL / "scripts/godot_setup.py"))
    asset = "godot.zip"
    release = zip_bytes({inner: b"editor " * 1000})
    sums = f"{hashlib.sha512(release).hexdigest()}  {asset}\n".encode()
    install = module["install_editor"]
    install.__globals__["editor_asset"] = lambda: (asset, inner)
    install.__globals__["fetch"] = lambda url, headers=None: (
        sums if url.endswith("SHA512-SUMS.txt") else release
    )
    return module


@pytest.fixture
def setup():
    return load_setup("Godot_linux")


MAC_EDITOR = "Godot.app/Contents/MacOS/Godot"


def test_setup_replaces_a_partial_godot_app(tmp_path):
    (tmp_path / "Godot.app/Contents").mkdir(parents=True)
    (tmp_path / "Godot.app/Contents/Info.plist").write_text("partial")
    editor = load_setup(MAC_EDITOR)["install_editor"](tmp_path)
    assert editor.read_bytes() == b"editor " * 1000
    assert not (tmp_path / "Godot.app/Contents/Info.plist").exists()
    assert [path.name for path in tmp_path.iterdir()] == ["Godot.app"]


def test_setup_keeps_the_godot_app_another_run_installed_meanwhile(
    tmp_path, monkeypatch
):
    other = tmp_path / "other"
    (other / "Godot.app/Contents/MacOS").mkdir(parents=True)
    (other / MAC_EDITOR).write_bytes(b"other run")
    replace = os.replace

    def other_run_wins(src, dst):
        if Path(dst) == tmp_path / "Godot.app" and not Path(dst).exists():
            replace(other / "Godot.app", dst)
        replace(src, dst)

    monkeypatch.setattr(os, "replace", other_run_wins)
    editor = load_setup(MAC_EDITOR)["install_editor"](tmp_path)
    assert editor.read_bytes() == b"other run"
    assert sorted(path.name for path in tmp_path.iterdir()) == ["Godot.app", "other"]


def test_setup_installs_an_executable_editor_and_leaves_no_staging(setup, tmp_path):
    editor = setup["install_editor"](tmp_path)
    assert editor == tmp_path / "Godot_linux"
    assert editor.read_bytes() == b"editor " * 1000
    assert editor.stat().st_mode & 0o111
    assert [path.name for path in tmp_path.iterdir()] == ["Godot_linux"]


def test_setup_interrupted_editor_install_leaves_no_editor(
    setup, tmp_path, monkeypatch
):
    def interrupted(self, path):
        (Path(path) / "Godot_linux").write_bytes(b"edi")
        raise OSError("No space left on device")

    monkeypatch.setattr(zipfile.ZipFile, "extractall", interrupted)
    with pytest.raises(OSError):
        setup["install_editor"](tmp_path)
    assert list(tmp_path.iterdir()) == []
    monkeypatch.undo()
    assert setup["install_editor"](tmp_path).read_bytes() == b"editor " * 1000


def test_setup_interrupted_template_install_leaves_no_template(
    setup, tmp_path, monkeypatch
):
    names = (*setup["WEB_TEMPLATES"], "version.txt")
    archive = zip_bytes({f"templates/{name}": name.encode() * 100 for name in names})
    install = setup["install_web_templates"]
    install.__globals__["templates_dir"] = lambda: tmp_path
    install.__globals__["RangeFile"] = lambda url: io.BytesIO(archive)
    write = Path.write_bytes

    def interrupted(self, data):
        if self.name != names[1]:
            return write(self, data)
        write(self, data[:10])
        raise OSError("No space left on device")

    monkeypatch.setattr(Path, "write_bytes", interrupted)
    with pytest.raises(OSError):
        install()
    assert [path.name for path in tmp_path.iterdir()] == [names[0]]
    monkeypatch.undo()
    install()
    assert sorted(path.name for path in tmp_path.iterdir()) == sorted(names)
