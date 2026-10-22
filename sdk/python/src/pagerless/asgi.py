"""ASGI middleware (FastAPI, Starlette, Django ASGI, any ASGI app): request rate, errors and latency per
route, and exceptions that escape the app.

    from pagerless.asgi import PagerlessMiddleware
    app.add_middleware(PagerlessMiddleware)        # FastAPI / Starlette
    application = PagerlessMiddleware(application) # any ASGI app
"""

from __future__ import annotations

import time
from typing import Any, Awaitable, Callable, MutableMapping, Optional

import pagerless

from ._client import Client
from ._http import ROUTE_KEY, pattern_from_params, route_name

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]


def route_of(scope: Scope, status: int) -> str:
    """FastAPI's matched route, else the pattern rebuilt from Starlette's path params, else the path."""
    path = str(scope.get("path") or "/")
    pattern: Optional[str] = None
    explicit = scope.get(ROUTE_KEY)
    if isinstance(explicit, str):
        pattern = explicit
    else:
        r = scope.get("route")
        p = getattr(r, "path_format", None) or getattr(r, "path", None)
        if isinstance(p, str) and p:
            pattern = str(scope.get("root_path") or "") + p
        elif scope.get("endpoint") is not None:
            # Starlette matched a route but doesn't say which: rebuild it from the path params. A route
            # without params is its own path.
            params = scope.get("path_params")
            if not params:
                pattern = path
            elif isinstance(params, dict):
                pattern = pattern_from_params(path, params)  # None (path normalized) for mounts
    return route_name(str(scope.get("method") or "GET"), pattern, path, status)


class PagerlessMiddleware:
    def __init__(self, app: ASGIApp, client: Optional[Client] = None) -> None:
        self.app = app
        self._client = client

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        c = self._client or pagerless.get_client()
        if scope.get("type") != "http" or not c.enabled:
            await self.app(scope, receive, send)
            return
        start = time.monotonic()
        status = 0

        async def send_status(message: Message) -> None:
            nonlocal status
            if message.get("type") == "http.response.start":
                try:
                    status = int(message.get("status") or 0)
                except (TypeError, ValueError):
                    status = 0
            await send(message)

        try:
            await self.app(scope, receive, send_status)
        except Exception as e:
            route = route_of(scope, 500)
            c.capture(e, route=route, status=500)
            c.record_request(route, 500, (time.monotonic() - start) * 1000)
            raise
        code = status or 500
        c.record_request(route_of(scope, code), code, (time.monotonic() - start) * 1000)
