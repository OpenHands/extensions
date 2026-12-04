#!/usr/bin/env python3
"""Serve this directory on port 12000 (or the port given as the only argument).

It listens on loopback (127.0.0.1) unless `--bind` says otherwise. A Cloud
sandbox's WORKER_1 URL needs every interface: run it with `--bind 0.0.0.0`
there.

Files are sent gzipped when the browser accepts it, with an ETag from their
content and "Cache-Control: no-cache": every reload asks again, gets a new
export at once, and gets "304 Not Modified" for files that did not change,
such as the 44 MB engine (index.wasm), which is the same after every export.
"""

import argparse
import functools
import gzip
import hashlib
import http.server
import io
import threading
from pathlib import Path

_lock = threading.Lock()
# path -> (size, mtime, etag): each file's content hash, until the file changes on disk.
_etags: dict[str, tuple[int, int, str]] = {}
# path -> (etag, gzipped body): compressed once per content, so a re-export that
# rewrites the engine with the same bytes is neither compressed nor sent again.
_gzipped: dict[str, tuple[str, bytes]] = {}


def _etag(path: Path) -> str:
    stat = path.stat()
    with _lock:
        cached = _etags.get(str(path))
        if cached is None or cached[:2] != (stat.st_size, stat.st_mtime_ns):
            etag = hashlib.sha256(path.read_bytes()).hexdigest()[:32]
            cached = _etags[str(path)] = (stat.st_size, stat.st_mtime_ns, etag)
    return cached[2]


def _gzip(path: Path, etag: str) -> bytes:
    with _lock:
        cached = _gzipped.get(str(path))
        if cached is None or cached[0] != etag:
            body = gzip.compress(path.read_bytes(), compresslevel=6, mtime=0)
            cached = _gzipped[str(path)] = (etag, body)
    return cached[1]


class GameHandler(http.server.SimpleHTTPRequestHandler):
    # Browsers ignore ETags in HTTP/1.0 responses, the default here.
    protocol_version = "HTTP/1.1"

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_head(self):
        path = Path(self.translate_path(self.path))
        if path.is_dir() and self.path.split("?")[0].endswith("/"):
            path = path / "index.html"
        if not path.is_file():
            return super().send_head()
        gzipped = "gzip" in self.headers.get("Accept-Encoding", "")
        content_etag = _etag(path)
        etag = f'"{content_etag}-gz"' if gzipped else f'"{content_etag}"'
        if etag in [
            tag.strip() for tag in self.headers.get("If-None-Match", "").split(",")
        ]:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return None
        body = _gzip(path, content_etag) if gzipped else path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(str(path)))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Vary", "Accept-Encoding")
        if gzipped:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        return io.BytesIO(body)


parser = argparse.ArgumentParser(description="Serve the game.")
parser.add_argument("port", nargs="?", type=int, default=12000)
parser.add_argument(
    "--bind", default="127.0.0.1", help="address to listen on (default: 127.0.0.1)"
)
args = parser.parse_args()
handler = functools.partial(GameHandler, directory=str(Path(__file__).resolve().parent))
http.server.ThreadingHTTPServer((args.bind, args.port), handler).serve_forever()
