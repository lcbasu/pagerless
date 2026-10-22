"""Wire contract: the ingest API's event batch (IngestEvent, IngestBatch).

Field names, limits and optionality must match the Go and JS SDKs; the golden test pins the JSON.
"""

from __future__ import annotations

import hashlib
import json
import math
import secrets
from dataclasses import dataclass, replace
from typing import Any, Dict, List, Mapping, Optional

from ._scrub import REDACTED, is_sensitive_key, scrub

# Event types (wire EventType).
TYPE_ERROR = "error"
TYPE_METRIC = "metric"
TYPE_HEARTBEAT = "heartbeat"
TYPE_DEPLOY = "deploy"
TYPE_CUSTOM = "custom"

# Severity of a custom event (wire Level).
WAKE = "wake"
TELL = "tell"
LOG = "log"
SEVERITIES = (WAKE, TELL, LOG)

# Wire limits from IngestEvent.
MAX_ID = 64
MAX_SERVICE = 100
MAX_ENV = 40
MAX_RELEASE = 100
MAX_FINGERPRINT = 128
MAX_ROUTE = 300
MAX_ERR_TYPE = 200
MAX_ERR_MESSAGE = 2000
MAX_STACK = 16000
MAX_METRIC_NAME = 100
MAX_METRIC_UNIT = 20
MAX_TAG_KEY = 64
MAX_TAG_VALUE = 256
MAX_TITLE = 200
MAX_WINDOW_S = 3600
MAX_BATCH = 500
MAX_TAGS = 50


@dataclass
class WireError:
    type: str
    message: str
    stack: str = ""


@dataclass
class WireMetric:
    name: str
    value: float
    unit: str = ""


@dataclass
class WireEvent:
    """One IngestEvent. Field order follows the wire contract."""

    type: str
    id: str = ""
    ts: int = 0
    service: str = ""
    env: str = ""
    release: str = ""
    fingerprint: str = ""
    route: str = ""
    count: int = 1
    window_s: int = 0
    status: int = 0
    error: Optional[WireError] = None
    metric: Optional[WireMetric] = None
    tags: Optional[Dict[str, str]] = None
    severity: str = ""
    title: str = ""

    def copy(self) -> "WireEvent":
        return replace(
            self,
            error=replace(self.error) if self.error else None,
            metric=replace(self.metric) if self.metric else None,
            tags=dict(self.tags) if self.tags is not None else None,
        )

    def clamp(self) -> None:
        """Enforces every wire limit so the SDK never sends a batch ingest rejects."""
        self.id = truncate(self.id, MAX_ID)
        self.service = truncate(self.service, MAX_SERVICE)
        self.env = truncate(self.env, MAX_ENV)
        self.release = truncate(self.release, MAX_RELEASE)
        self.fingerprint = truncate(self.fingerprint, MAX_FINGERPRINT)
        self.route = truncate(self.route, MAX_ROUTE)
        self.title = truncate(self.title, MAX_TITLE)
        self.count = max(self.count, 1)
        self.window_s = min(self.window_s, MAX_WINDOW_S)
        if self.status and not 100 <= self.status <= 599:
            self.status = 0
        if self.error is not None:
            self.error.type = truncate(self.error.type, MAX_ERR_TYPE)
            self.error.message = truncate(self.error.message, MAX_ERR_MESSAGE)
            self.error.stack = truncate(self.error.stack, MAX_STACK)
        if self.metric is not None:
            self.metric.name = truncate(self.metric.name, MAX_METRIC_NAME)
            self.metric.unit = truncate(self.metric.unit, MAX_METRIC_UNIT)
        if self.severity not in SEVERITIES:
            self.severity = ""

    def to_json(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"v": 1, "id": self.id, "type": self.type, "ts": self.ts}
        out["service"] = self.service
        out["env"] = self.env
        if self.release:
            out["release"] = self.release
        if self.fingerprint:
            out["fingerprint"] = self.fingerprint
        if self.route:
            out["route"] = self.route
        out["count"] = self.count
        if self.window_s:
            out["window_s"] = self.window_s
        if self.status:
            out["status"] = self.status
        if self.error is not None:
            err: Dict[str, Any] = {"type": self.error.type, "message": self.error.message}
            if self.error.stack:
                err["stack"] = self.error.stack
            out["error"] = err
        if self.metric is not None:
            m: Dict[str, Any] = {"name": self.metric.name, "value": json_number(self.metric.value)}
            if self.metric.unit:
                m["unit"] = self.metric.unit
            out["metric"] = m
        if self.tags:
            out["tags"] = {k: self.tags[k] for k in sorted(self.tags)}
        if self.severity:
            out["severity"] = self.severity
        if self.title:
            out["title"] = self.title
        return out


def encode_batch(events: List[WireEvent], indent: Optional[int] = None) -> bytes:
    body = {"events": [e.to_json() for e in events]}
    return json.dumps(body, indent=indent, ensure_ascii=False, allow_nan=False).encode("utf-8")


def json_number(v: float) -> Any:
    """Integral floats are sent as integers ("100", not "100.0"), like the other SDKs."""
    if not math.isfinite(v):
        return 0
    return int(v) if float(v).is_integer() else v


def format_number(v: float) -> str:
    return str(json_number(v))


def truncate(s: str, n: int) -> str:
    """Cuts s to at most n UTF-16 code units (how the server counts), never splitting a character."""
    if len(s) <= n // 2:
        return s
    if len(s.encode("utf-16-le")) // 2 <= n:
        return s
    s = s[:n]
    while len(s.encode("utf-16-le")) // 2 > n:
        s = s[:-1]
    return s


def clean_tags(tags: Optional[Mapping[str, Any]]) -> Optional[Dict[str, str]]:
    """Scrubs and bounds caller tags. Values under secret-looking keys are redacted."""
    if not tags:
        return None
    out: Dict[str, str] = {}
    for k, v in tags.items():
        if len(out) >= MAX_TAGS:
            break
        if not isinstance(k, str) or not k:
            continue
        k = truncate(k, MAX_TAG_KEY)
        if is_sensitive_key(k):
            out[k] = REDACTED
            continue
        out[k] = truncate(scrub(v if isinstance(v, str) else str(v)), MAX_TAG_VALUE)
    return out or None


def random_id() -> str:
    """A 32-char hex idempotency key."""
    return secrets.token_hex(16)


def stable_id(prefix: str, *parts: str) -> str:
    """A deterministic idempotency key, so repeated sends (restarts, replicas) dedupe at ingest."""
    h = hashlib.sha256()
    for p in parts:
        h.update(p.encode("utf-8"))
        h.update(b"\x00")
    return prefix + h.hexdigest()[:32]


__all__ = ["WireEvent", "WireError", "WireMetric"]
