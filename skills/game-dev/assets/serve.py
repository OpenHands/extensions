#!/usr/bin/env python3
"""Serve this directory on port 12000 (or the port given), on 127.0.0.1 unless --bind says otherwise.

A Cloud sandbox's WORKER_1 URL needs `--bind 0.0.0.0`. Content ETags with "no-cache" make
a reload get a new export at once and a 304 for the unchanged 44 MB engine (index.wasm).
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
# path -> (size, mtime_ns, etag), rehashed only when the file changes on disk.
_etags: dict[str, tuple[int, int, str]] = {}
# path -> (etag, gzipped body): a re-export with the same bytes is not compressed again.
_gzipped: dict[str, tuple[str, bytes]] = {}


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:32]


def _etag(path: Path) -> str:
    stat = path.stat()
    with _lock:
        cached = _etags.get(str(path))
        if cached is None or cached[:2] != (stat.st_size, stat.st_mtime_ns):
            etag = _digest(path.read_bytes())
            cached = _etags[str(path)] = (stat.st_size, stat.st_mtime_ns, etag)
    return cached[2]


def _gzip(path: Path, etag: str) -> tuple[str, bytes]:
    """The gzipped file and the ETag of the bytes compressed."""
    with _lock:
        cached = _gzipped.get(str(path))
        if cached is None or cached[0] != etag:
            data = path.read_bytes()
            body = gzip.compress(data, compresslevel=6, mtime=0)
            cached = _gzipped[str(path)] = (_digest(data), body)
    return cached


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
        # The body and its ETag come from one read, so an export caught
        # mid-write is never sent under the finished file's ETag.
        if gzipped:
            content_etag, body = _gzip(path, content_etag)
        else:
            body = path.read_bytes()
            content_etag = _digest(body)
        etag = f'"{content_etag}-gz"' if gzipped else f'"{content_etag}"'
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
