#!/usr/bin/env python3
"""Serve this directory on port 12000 (or the port given as the only argument)
of every interface, with caching off.

Every interface (0.0.0.0) is needed so a Cloud sandbox's WORKER_1 URL reaches
the server. "Cache-Control: no-store" makes Restart in the Game tab fetch the
latest files instead of a cached copy.
"""

import functools
import http.server
import sys
from pathlib import Path


class NoStoreHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 12000
handler = functools.partial(NoStoreHandler, directory=str(Path(__file__).resolve().parent))
http.server.ThreadingHTTPServer(("0.0.0.0", port), handler).serve_forever()
