"""Scheduled-job check-ins: a job reports each run, and Pagerless tells (or wakes) you once when a run
is missed or fails.

    @pagerless.monitor("nightly-backup", pagerless.Schedule(cron="30 3 * * *"))
    def backup() -> None: ...
"""

from __future__ import annotations

import functools
import inspect
import json
import logging
import re
import time
from dataclasses import dataclass
from datetime import timedelta
from types import TracebackType
from typing import TYPE_CHECKING, Any, Callable, Dict, Optional, Type, TypeVar, Union, cast

from . import _config
from ._fingerprint import type_name
from ._scrub import scrub
from ._version import USER_AGENT
from ._wire import MAX_ID, WAKE, truncate

if TYPE_CHECKING:
    from ._client import Client

logger = logging.getLogger("pagerless")

_SLUG = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

OK = "ok"
FAILED = "failed"

Seconds = Union[int, float, timedelta]


def _seconds(v: Optional[Seconds]) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, timedelta):
        return v.total_seconds()
    return float(v)


@dataclass(frozen=True)
class Schedule:
    """When a job should report. Give exactly one of `every` (seconds or a timedelta, at least a
    minute) or `cron` (5 fields, "30 3 * * *", or a macro like "@daily", in `tz`; default the account's
    time zone, else UTC). `grace` is how late a run may be before it counts as missed (default a tenth
    of the gap, 5 minutes to 1 hour). `level` is "tell" (default) or "wake"."""

    every: Optional[Seconds] = None
    cron: Optional[str] = None
    tz: Optional[str] = None
    grace: Optional[Seconds] = None
    name: Optional[str] = None
    level: str = "tell"

    def to_wire(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if self.name:
            out["name"] = truncate(self.name, 100)
        cron = (self.cron or "").strip()
        every = _seconds(self.every)
        if not cron and every and every > 0:
            out["expectEverySeconds"] = max(int(every), 60)
        if cron:
            out["cron"] = cron
        if self.tz:
            out["tz"] = self.tz
        grace = _seconds(self.grace)
        if grace is not None and grace > 0:
            out["graceSeconds"] = int(grace)
        # Never "log": a job nobody hears about isn't watched.
        out["level"] = WAKE if self.level == WAKE else "tell"
        return out


ScheduleLike = Union[Schedule, str, int, float, timedelta, None]


def as_schedule(s: ScheduleLike) -> Optional[Schedule]:
    """A Schedule, a cron string, or the gap between runs (seconds or a timedelta)."""
    if s is None or isinstance(s, Schedule):
        return s
    if isinstance(s, str):
        return Schedule(cron=s)
    return Schedule(every=s)


def send_checkin(
    client: "Client",
    slug: str,
    *,
    status: str = OK,
    duration: Optional[Seconds] = None,
    message: Optional[str] = None,
    schedule: ScheduleLike = None,
    run_id: Optional[str] = None,
    timeout: Optional[float] = None,
) -> bool:
    """Reports one run at once (not batched: jobs often exit right after). Returns True when Pagerless
    accepted it; never raises."""
    if not client.enabled:
        return False
    try:
        name = str(slug).strip().lower()
        if not _SLUG.match(name):
            logger.warning("check-in name %r must be 1-64 letters, digits, '.', '_' or '-'", slug)
            return False
        body: Dict[str, Any] = {"status": FAILED if status == FAILED else OK}
        d = _seconds(duration)
        if d is not None:
            body["durationMs"] = max(int(d * 1000), 0)
        if body["status"] == FAILED and message:
            body["message"] = truncate(scrub(message), 500)
        sched = as_schedule(schedule)
        if sched is not None:
            body["schedule"] = sched.to_wire()
        if run_id and len(run_id) >= 8:
            body["id"] = truncate(run_id, MAX_ID)
        body["env"] = client.environment
        headers = {
            "Authorization": "Bearer " + client.key,
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        }
        url = _config.checkin_url(client.endpoint, name)
        code, _ = client._transport(url, json.dumps(body).encode("utf-8"), headers, timeout or client.timeout)
        if not 200 <= code < 300:
            logger.warning("check-in %s refused: %d", name, code)
            return False
        return True
    except Exception as e:
        logger.warning("check-in %s not sent: %s", slug, type(e).__name__)
        return False


F = TypeVar("F", bound=Callable[..., Any])


class Monitor:
    """Runs a job and reports the run: ok with its run time, or failed with the exception (which is
    re-raised). Use as a decorator (sync or async functions) or a context manager. A check-in that
    couldn't be sent is logged, never raised, so it can't hide the job's own result."""

    def __init__(self, client: Callable[[], "Client"], slug: str, schedule: ScheduleLike = None) -> None:
        self._client = client
        self.slug = slug
        self.schedule = as_schedule(schedule)
        self._start = 0.0

    def _report(self, start: float, exc: Optional[BaseException]) -> None:
        took = time.monotonic() - start
        if isinstance(exc, SystemExit) and exc.code in (0, None):
            exc = None  # sys.exit() / sys.exit(0) is a clean finish
        if exc is None:
            send_checkin(self._client(), self.slug, duration=took, schedule=self.schedule)
        else:
            send_checkin(
                self._client(),
                self.slug,
                status=FAILED,
                duration=took,
                message=f"{type_name(type(exc))}: {exc}",
                schedule=self.schedule,
            )

    def __enter__(self) -> "Monitor":
        self._start = time.monotonic()
        return self

    def __exit__(
        self, exc_type: Optional[Type[BaseException]], exc: Optional[BaseException], tb: Optional[TracebackType]
    ) -> None:
        self._report(self._start, exc)

    async def __aenter__(self) -> "Monitor":
        return self.__enter__()

    async def __aexit__(
        self, exc_type: Optional[Type[BaseException]], exc: Optional[BaseException], tb: Optional[TracebackType]
    ) -> None:
        self.__exit__(exc_type, exc, tb)

    def __call__(self, fn: F) -> F:
        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def run_async(*args: Any, **kwargs: Any) -> Any:
                start = time.monotonic()
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as e:
                    self._report(start, e)
                    raise
                self._report(start, None)
                return result

            return cast(F, run_async)

        @functools.wraps(fn)
        def run(*args: Any, **kwargs: Any) -> Any:
            start = time.monotonic()
            try:
                result = fn(*args, **kwargs)
            except BaseException as e:
                self._report(start, e)
                raise
            self._report(start, None)
            return result

        return cast(F, run)
