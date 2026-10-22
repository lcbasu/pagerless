"""A local ingest stand-in for integration tests: records every POST, answers 202 (or a queued status)."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple


class FakeIngest:
    def __init__(self) -> None:
        self.requests: List[Dict[str, Any]] = []
        self.statuses: List[Tuple[int, Optional[str]]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n)
                outer.requests.append(
                    {"path": self.path, "headers": dict(self.headers), "body": json.loads(body or b"{}")}
                )
                status, retry = outer.statuses.pop(0) if outer.statuses else (202, None)
                self.send_response(status)
                if retry:
                    self.send_header("Retry-After", retry)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def events(self) -> List[Dict[str, Any]]:
        return [e for r in self.requests for e in r["body"].get("events", [])]

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
