"""Pagerless: wake the right person when your app breaks.

    import pagerless
    pagerless.init()  # reads PAGERLESS_KEY

    try:
        charge(order)
    except Exception:
        pagerless.capture()
        raise

Or `import pagerless.auto` to start from the environment and report uncaught exceptions.
"""

from __future__ import annotations

import atexit
import threading
from typing import Any, Mapping, Optional

from ._checkin import FAILED, OK, Monitor, Schedule, ScheduleLike, Seconds, send_checkin
from ._client import Client
from ._scrub import scrub
from ._version import VERSION as __version__
from ._wire import LOG, TELL, WAKE

__all__ = [
    "Client",
    "FAILED",
    "OK",
    "Monitor",
    "Schedule",
    "LOG",
    "TELL",
    "WAKE",
    "__version__",
    "capture",
    "checkin",
    "close",
    "deploy",
    "event",
    "flush",
    "get_client",
    "init",
    "monitor",
    "scrub",
]

_lock = threading.Lock()
_client: Client = Client(enabled=False)
_atexit_registered = False


def init(key: Optional[str] = None, **options: Any) -> Client:
    """Starts the default client. key falls back to PAGERLESS_KEY; endpoint, service, environment and
    release to PAGERLESS_ENDPOINT, PAGERLESS_SERVICE, PAGERLESS_ENV and PAGERLESS_RELEASE. Without a key
    (or with PAGERLESS_DISABLED=1) reporting is off and every call is a no-op. Calling init again
    replaces (and closes) the previous client. Options are those of `Client`."""
    global _client, _atexit_registered
    new = Client(key, **options)
    with _lock:
        old, _client = _client, new
        if not _atexit_registered:
            atexit.register(_close_at_exit)
            _atexit_registered = True
    if old.enabled:
        threading.Thread(target=old.close, name="pagerless-close", daemon=True).start()
    return new


def _close_at_exit() -> None:
    _client.close(timeout=2.0)


def get_client() -> Client:
    """The default client (a disabled one before init)."""
    return _client


def capture(
    exc: Optional[BaseException] = None,
    *,
    route: Optional[str] = None,
    status: Optional[int] = None,
    tags: Optional[Mapping[str, Any]] = None,
) -> None:
    """Reports an exception (default: the one being handled) on the default client."""
    _client.capture(exc, route=route, status=status, tags=tags)


def event(title: str, severity: str = TELL, tags: Optional[Mapping[str, Any]] = None) -> None:
    """Reports a custom event: severity "wake" pages a person, "tell" notifies, "log" only records."""
    _client.event(title, severity, tags)


def deploy(release: str) -> None:
    """Sends a deploy marker for release."""
    _client.deploy(release)


def checkin(
    slug: str,
    *,
    status: str = OK,
    duration: Optional[Seconds] = None,
    message: Optional[str] = None,
    schedule: ScheduleLike = None,
    run_id: Optional[str] = None,
) -> bool:
    """Reports one run of a scheduled job ("ok" or "failed"). `schedule` creates the check-in on first
    use. Returns True when Pagerless accepted it; never raises."""
    return send_checkin(
        _client, slug, status=status, duration=duration, message=message, schedule=schedule, run_id=run_id
    )


def monitor(slug: str, schedule: ScheduleLike = None) -> Monitor:
    """Watches a scheduled job: a decorator or a context manager that reports each run (ok with its run
    time, or failed with the exception, which is re-raised). `schedule` is a Schedule, a cron string
    or the gap between runs in seconds."""
    return Monitor(get_client, slug, schedule)


def flush(timeout: float = 2.0) -> bool:
    """Sends everything buffered, waiting up to timeout seconds. True when nothing is left."""
    return _client.flush(timeout)


def close(timeout: float = 5.0) -> bool:
    """Flushes and stops the default client."""
    return _client.close(timeout)

