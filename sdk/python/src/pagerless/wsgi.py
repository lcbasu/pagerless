"""WSGI middleware: request rate, errors and latency per route, and exceptions that reach it.

    from pagerless.wsgi import PagerlessMiddleware
    application = PagerlessMiddleware(application)

Flask and Django catch view exceptions themselves and answer 500; use `pagerless.flask.init_app` or
the Django middleware to report those too.
"""

from __future__ import annotations

import time
from typing import Any, Callable, Iterable, Iterator, List, Optional

import pagerless

from ._client import Client
from ._http import ROUTE_KEY, route_name

WSGIApp = Callable[[Any, Callable[..., Any]], Iterable[bytes]]


def route_of(environ: Any, status: int) -> str:
    pattern = environ.get(ROUTE_KEY)
    path = (environ.get("SCRIPT_NAME") or "") + (environ.get("PATH_INFO") or "/")
    return route_name(str(environ.get("REQUEST_METHOD") or "GET"), pattern if isinstance(pattern, str) else None, path, status)


class PagerlessMiddleware:
    def __init__(self, app: WSGIApp, client: Optional[Client] = None) -> None:
        self.app = app
        self._client = client

    def __call__(self, environ: Any, start_response: Callable[..., Any]) -> Iterable[bytes]:
        c = self._client or pagerless.get_client()
        if not c.enabled:
            return self.app(environ, start_response)
        start = time.monotonic()
        status: List[int] = [0]

        def sr(status_line: str, headers: Any, exc_info: Any = None) -> Any:
            try:
                status[0] = int(str(status_line).split(" ", 1)[0])
            except ValueError:
                status[0] = 0
            if exc_info is None:
                return start_response(status_line, headers)
            return start_response(status_line, headers, exc_info)

        try:
            body = self.app(environ, sr)
        except Exception as e:
            _failed(c, environ, e, start)
            raise
        return _Body(body, c, environ, status, start)


def _failed(c: Client, environ: Any, e: BaseException, start: float) -> None:
    route = route_of(environ, 500)
    c.capture(e, route=route, status=500)
    c.record_request(route, 500, (time.monotonic() - start) * 1000)


class _Body:
    """Passes the response through and records the request once the server has sent it."""

    def __init__(self, body: Iterable[bytes], c: Client, environ: Any, status: List[int], start: float) -> None:
        self._body = body
        self._c = c
        self._environ = environ
        self._status = status
        self._start = start
        self._done = False

    def __iter__(self) -> Iterator[bytes]:
        try:
            for chunk in self._body:
                yield chunk
        except Exception as e:
            self._done = True
            _failed(self._c, self._environ, e, self._start)
            raise

    def close(self) -> None:
        try:
            close = getattr(self._body, "close", None)
            if close is not None:
                close()
        finally:
            if not self._done:
                self._done = True
                code = self._status[0] or 500
                self._c.record_request(route_of(self._environ, code), code, (time.monotonic() - self._start) * 1000)
