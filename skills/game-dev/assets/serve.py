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
from pathlib import Path

# The last version of each file served: (path, size, mtime, gzipped) -> (body, etag).
_cache: dict[tuple, tuple[bytes, str]] = {}


def _load(path: Path, gzipped: bool) -> tuple[bytes, str]:
    stat = path.stat()
    key = (str(path), stat.st_size, stat.st_mtime_ns, gzipped)
    if key not in _cache:
        for old in [k for k in _cache if k[0] == key[0] and k[3] == gzipped]:
            del _cache[old]
        data = path.read_bytes()
        etag = hashlib.sha256(data).hexdigest()[:32]
        if gzipped:
            data, etag = gzip.compress(data, compresslevel=6, mtime=0), etag + "-gz"
        _cache[key] = (data, f'"{etag}"')
    return _cache[key]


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
        body, etag = _load(path, gzipped)
        if etag in [
            tag.strip() for tag in self.headers.get("If-None-Match", "").split(",")
        ]:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return None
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
