"""In-process grouping. Errors and custom events with a fingerprint not seen before go out at once;
repeats are counted and flushed once per window. Request metrics are always windowed. Memory is
bounded by MAX_SEEN + MAX_BUCKETS. Not thread-safe; the client holds its lock around every call."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Set

from ._wire import MAX_WINDOW_S, TYPE_METRIC, WireEvent, WireMetric, format_number

# Bounds the set of fingerprints already sent once. When full it resets, which at worst re-sends a
# known fingerprint at once (ingest groups it anyway).
MAX_SEEN = 10_000
# Bounds distinct groups per window. Overflow is counted, never stored.
MAX_BUCKETS = 1_000
# Collects metrics once MAX_BUCKETS distinct routes exist in a window.
OVERFLOW_ROUTE = "(other)"

TAG_PHASE = "phase"
PHASE_STARTUP = "startup"


@dataclass
class _Bucket:
    sample: WireEvent
    count: int = 0
    lat_sum: float = 0.0
    lat_max: float = 0.0


def group_key(ev: WireEvent) -> str:
    """The fingerprint, plus the phase for startup errors, so a startup error and the same error later
    on are counted apart and each keeps its own tags."""
    if ev.tags and ev.tags.get(TAG_PHASE) == PHASE_STARTUP:
        return ev.fingerprint + "\x00" + PHASE_STARTUP
    return ev.fingerprint


def round1(f: float) -> float:
    return math.floor(f * 10 + 0.5) / 10


class Aggregator:
    def __init__(self, now: float) -> None:
        self.seen: Set[str] = set()
        self.buckets: Dict[str, _Bucket] = {}
        self.window_start = now
        self.overflow = 0

    def add_occurrence(self, ev: WireEvent) -> bool:
        """Records an error or custom event. True when it is new and must be sent now."""
        key = group_key(ev)
        if key not in self.seen:
            if len(self.seen) >= MAX_SEEN:
                self.seen.clear()
            self.seen.add(key)
            return True
        b = self.buckets.get(key)
        if b is not None:
            b.count += 1
            return False
        if len(self.buckets) >= MAX_BUCKETS:
            self.overflow += 1
            return False
        self.buckets[key] = _Bucket(sample=ev, count=1)
        return False

    def add_request(self, route: str, status: int, latency_ms: float) -> None:
        key = f"m\x00{route}\x00{status}"
        b = self.buckets.get(key)
        if b is None:
            if len(self.buckets) >= MAX_BUCKETS:
                route = OVERFLOW_ROUTE
                key = f"m\x00{route}\x00{status}"
                b = self.buckets.get(key)
            if b is None:
                b = _Bucket(sample=WireEvent(type=TYPE_METRIC, route=route, status=status))
                self.buckets[key] = b
        b.count += 1
        b.lat_sum += latency_ms
        b.lat_max = max(b.lat_max, latency_ms)

    def flush(self, now: float) -> List[WireEvent]:
        """One event per group in the window ending at now; starts a new window."""
        window_s = int(math.floor(now - self.window_start + 0.5))
        window_s = min(max(window_s, 1), MAX_WINDOW_S)
        self.window_start = now
        out: List[WireEvent] = []
        for b in self.buckets.values():  # dicts keep insertion order: flushes are deterministic
            ev = b.sample.copy()
            ev.count = b.count
            ev.window_s = window_s
            if ev.type == TYPE_METRIC:
                ev.metric = WireMetric(name="http.server.duration", value=round1(b.lat_sum / b.count), unit="ms")
                ev.tags = {"max_ms": format_number(round1(b.lat_max))}
            out.append(ev)
        self.buckets.clear()
        return out

    def take_overflow(self) -> int:
        n = self.overflow
        self.overflow = 0
        return n
