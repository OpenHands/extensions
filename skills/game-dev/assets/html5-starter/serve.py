#!/usr/bin/env python3
"""Serve this directory on port 12000 (or the port given as the only argument)
with caching off.

It listens on loopback (127.0.0.1) unless `--bind` says otherwise. A Cloud
sandbox's WORKER_1 URL needs every interface: run it with `--bind 0.0.0.0`
there. "Cache-Control: no-store" makes Restart in the Game tab fetch the
latest files instead of a cached copy.
"""

import argparse
import functools
import http.server
from pathlib import Path


class NoStoreHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


parser = argparse.ArgumentParser(description="Serve the game with caching off.")
parser.add_argument("port", nargs="?", type=int, default=12000)
parser.add_argument("--bind", default="127.0.0.1", help="address to listen on (default: 127.0.0.1)")
args = parser.parse_args()
handler = functools.partial(NoStoreHandler, directory=str(Path(__file__).resolve().parent))
http.server.ThreadingHTTPServer((args.bind, args.port), handler).serve_forever()
