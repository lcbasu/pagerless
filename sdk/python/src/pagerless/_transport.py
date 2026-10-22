"""HTTP for the SDK: standard library only, injectable for tests."""

from __future__ import annotations

import email.utils
import random
import time
import urllib.error
import urllib.request
from typing import Callable, Mapping, Optional, Tuple

# (url, body, headers, timeout_s) -> (status, Retry-After header). Raises OSError on network errors.
Transport = Callable[[str, bytes, Mapping[str, str], float], Tuple[int, Optional[str]]]

BACKOFF_BASE = 1.0
BACKOFF_MAX = 300.0

SENT_OK = 0
RETRYABLE = 1  # network error, 408, 429, 5xx: keep the batch, back off
PERMANENT = 2  # other 4xx: the batch can never succeed, drop it loudly


def urllib_transport(url: str, body: bytes, headers: Mapping[str, str], timeout: float) -> Tuple[int, Optional[str]]:
    req = urllib.request.Request(url, data=body, headers=dict(headers), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - https endpoint from config
            resp.read(64 << 10)
            return int(resp.status), resp.headers.get("Retry-After")
    except urllib.error.HTTPError as e:
        try:
            e.read(64 << 10)
        finally:
            e.close()
        return int(e.code), e.headers.get("Retry-After") if e.headers else None


def classify(status: int) -> int:
    if 200 <= status < 300:
        return SENT_OK
    if status in (408, 429) or status >= 500:
        return RETRYABLE
    return PERMANENT


def parse_retry_after(value: Optional[str], now: Callable[[], float] = time.time) -> float:
    if not value:
        return 0.0
    value = value.strip()
    if value.isdigit():
        return float(int(value))
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError):
        return 0.0
    if when is None:
        return 0.0
    return max(when.timestamp() - now(), 0.0)


def backoff(failures: int, jitter: Callable[[float], float]) -> float:
    """Exponential from 1 s, capped at 5 min, with jitter so a fleet doesn't retry in step."""
    d = BACKOFF_BASE * (2 ** min(failures - 1, 16))
    return jitter(min(d, BACKOFF_MAX))


def equal_jitter(d: float) -> float:
    """A duration in [d/2, d)."""
    return d / 2 + random.random() * d / 2
