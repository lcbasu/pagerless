"""Django: request metrics per URL pattern and the exceptions Django turns into 500s.

    INSTALLED_APPS = [..., "pagerless.django"]        # starts reporting (settings.PAGERLESS or env)
    MIDDLEWARE = ["pagerless.django.PagerlessMiddleware", ...]   # first, so it sees every request
"""

from __future__ import annotations

import time
from typing import Any, Callable, Optional

import pagerless

from .._http import route_name


def route_of(request: Any, status: int) -> str:
    match = getattr(request, "resolver_match", None)
    pattern = getattr(match, "route", None) if match is not None else None
    return route_name(
        str(getattr(request, "method", None) or "GET"),
        pattern if isinstance(pattern, str) and pattern else None,
        str(getattr(request, "path", None) or "/"),
        status,
    )


class PagerlessMiddleware:
    sync_capable = True
    async_capable = False

    def __init__(self, get_response: Callable[[Any], Any]) -> None:
        self.get_response = get_response

    def __call__(self, request: Any) -> Any:
        c = pagerless.get_client()
        if not c.enabled:
            return self.get_response(request)
        start = time.monotonic()
        response = self.get_response(request)
        status = int(getattr(response, "status_code", 500) or 500)
        c.record_request(route_of(request, status), status, (time.monotonic() - start) * 1000)
        return response

    def process_exception(self, request: Any, exception: BaseException) -> Optional[Any]:
        pagerless.get_client().capture(exception, route=route_of(request, 500), status=500)
        return None  # Django's own handling (the 500 page, logging) carries on
