from __future__ import annotations

import threading
from typing import Any, Dict, List, Mapping, Optional, Tuple

import pytest

import pagerless
from pagerless import Client

EPOCH = 1792670400.0  # 2026-10-22 12:00:00 UTC, same as the Go SDK's tests


class FakeClock:
    def __init__(self, t: float = EPOCH) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t

    def add(self, s: float) -> None:
        self.t += s


class Recorder:
    """A fake transport: records every request and answers with queued statuses (default 202)."""

    def __init__(self) -> None:
        self.requests: List[Dict[str, Any]] = []
        self.statuses: List[Any] = []
        self.lock = threading.Lock()

    def __call__(self, url: str, body: bytes, headers: Mapping[str, str], timeout: float) -> Tuple[int, Optional[str]]:
        import json

        with self.lock:
            self.requests.append({"url": url, "body": json.loads(body), "headers": dict(headers), "timeout": timeout})
            nxt = self.statuses.pop(0) if self.statuses else 202
        if isinstance(nxt, BaseException):
            raise nxt
        if isinstance(nxt, tuple):
            return nxt
        return int(nxt), None

    def events(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for r in self.requests:
            out.extend(r["body"].get("events", []))
        return out


def make_client(rec: Optional[Recorder] = None, clock: Optional[FakeClock] = None, **kw: Any) -> Client:
    """No background thread, a fake clock, sequential ids and no jitter; tests drive sends by hand."""
    seq = [0]

    def new_id() -> str:
        seq[0] += 1
        return f"evt_{seq[0]:08d}"

    opts: Dict[str, Any] = dict(
        endpoint="http://ingest.test/v1/events",
        service="shop",
        environment="production",
        release="2026.10.22-1",
        transport=rec or Recorder(),
        _now=clock or FakeClock(),
        _new_id=new_id,
        _jitter=lambda d: d,
        _background=False,
        _environ={},
    )
    opts.update(kw)
    return Client("pl_test_key", **opts)


@pytest.fixture
def rec() -> Recorder:
    return Recorder()


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture(autouse=True)
def reset_default_client() -> Any:
    yield
    pagerless.get_client().close(0.1)
    pagerless._client = Client(enabled=False)
