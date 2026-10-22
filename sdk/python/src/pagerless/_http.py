"""Route naming shared by the web integrations. A framework's matched pattern is used when there is one
("GET /orders/{id}"); otherwise the path with ID-like segments collapsed, so cardinality stays bounded."""

from __future__ import annotations

import re
from typing import Any, Mapping, Optional

_NUMERIC = re.compile(r"^\d+$")
_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_HEX = re.compile(r"^[0-9a-fA-F]{16,}$")
_DIGIT = re.compile(r"\d")

# The WSGI environ / ASGI scope key a framework integration sets to the matched pattern.
ROUTE_KEY = "pagerless.route"


def normalize_path(path: str) -> str:
    """Replaces ID-like path segments with ":id"."""
    if not path:
        return "/"
    segs = path.split("/")
    for i, s in enumerate(segs):
        if not s:
            continue
        if _NUMERIC.match(s) or _UUID.match(s) or _HEX.match(s):
            segs[i] = ":id"
        elif len(s) >= 20 and _DIGIT.search(s):
            segs[i] = ":id"  # long mixed tokens: slugs with IDs, base62 keys
    return "/".join(segs)


def route_name(method: str, pattern: Optional[str], path: str, status: int) -> str:
    if pattern:
        if not pattern.startswith("/"):
            pattern = "/" + pattern
        return f"{method} {pattern}"
    if status == 404:
        return f"{method} (unmatched)"
    return f"{method} {normalize_path(path)}"


def pattern_from_params(path: str, params: Mapping[str, Any]) -> Optional[str]:
    """Rebuilds "/orders/{id}" from "/orders/42" and {"id": 42} when the router doesn't expose its
    pattern (Starlette). Only whole segments are replaced."""
    if not params:
        return None
    by_value = {str(v): k for k, v in params.items() if isinstance(v, (str, int)) and str(v)}
    segs = path.split("/")
    changed = False
    for i, s in enumerate(segs):
        name = by_value.get(s)
        if s and name is not None:
            segs[i] = "{" + name + "}"
            changed = True
    return "/".join(segs) if changed else None
