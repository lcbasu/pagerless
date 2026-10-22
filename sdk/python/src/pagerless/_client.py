"""The client: groups repeats in-process, scrubs before anything is queued, sends from one background
thread, never blocks the caller and never raises into user code. When the endpoint is down it backs
off and drops the oldest data first once its bounded buffer is full."""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
import traceback
import weakref
from typing import Any, Callable, List, Mapping, Optional, Tuple

from . import _config
from ._aggregate import PHASE_STARTUP, TAG_PHASE, Aggregator
from ._fingerprint import Frame, fingerprint, format_frames, frames_from_traceback, frames_here, type_name
from ._scrub import scrub
from ._transport import (
    PERMANENT,
    RETRYABLE,
    SENT_OK,
    Transport,
    backoff,
    classify,
    equal_jitter,
    parse_retry_after,
    urllib_transport,
)
from ._version import USER_AGENT
from ._wire import (
    MAX_BATCH,
    MAX_RELEASE,
    MAX_TITLE,
    SEVERITIES,
    TELL,
    TYPE_CUSTOM,
    TYPE_DEPLOY,
    TYPE_ERROR,
    TYPE_HEARTBEAT,
    WireError,
    WireEvent,
    clean_tags,
    encode_batch,
    random_id,
    stable_id,
    truncate,
)

logger = logging.getLogger("pagerless")

# Errors captured within this long of the client starting carry the tag phase=startup (unless the app
# set its own phase). Pagerless counts repeated startup errors across restarts as a crash loop.
STARTUP_WINDOW_S = 30.0

DEFAULT_WINDOW_S = 10.0
DEFAULT_HEARTBEAT_S = 60.0
DEFAULT_TIMEOUT_S = 10.0
DEFAULT_MAX_QUEUE = 2_000

# Set on an exception once it is reported, so a middleware and a hook further out don't report it twice.
_REPORTED = "__pagerless_reported__"

_clients: "weakref.WeakSet[Client]" = weakref.WeakSet()


def _after_fork_in_child() -> None:
    for c in list(_clients):
        c._after_fork()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork_in_child)


def _debug_logging() -> None:
    if any(getattr(h, "_pagerless_debug", False) for h in logger.handlers):
        return
    h = logging.StreamHandler(sys.stderr)
    h.setFormatter(logging.Formatter("%(name)s: %(levelname)s %(message)s"))
    setattr(h, "_pagerless_debug", True)
    logger.addHandler(h)
    logger.setLevel(logging.DEBUG)


class Client:
    """Reports to one Pagerless project. Use the module-level functions unless you need more than one
    client. Every method is safe to call from any thread, and a disabled client (no key) is a no-op."""

    def __init__(
        self,
        key: Optional[str] = None,
        *,
        endpoint: Optional[str] = None,
        service: Optional[str] = None,
        environment: Optional[str] = None,
        release: Optional[str] = None,
        window: float = DEFAULT_WINDOW_S,
        heartbeat: float = DEFAULT_HEARTBEAT_S,
        max_queue: int = DEFAULT_MAX_QUEUE,
        timeout: float = DEFAULT_TIMEOUT_S,
        debug: Optional[bool] = None,
        enabled: Optional[bool] = None,
        transport: Optional[Transport] = None,
        _now: Optional[Callable[[], float]] = None,
        _new_id: Optional[Callable[[], str]] = None,
        _jitter: Optional[Callable[[float], float]] = None,
        _background: bool = True,
        _environ: Optional[Mapping[str, str]] = None,
    ) -> None:
        env = os.environ if _environ is None else _environ
        if debug is None:
            debug = _config.truthy(env.get("PAGERLESS_DEBUG"))
        if debug:
            _debug_logging()
        self.key = key or env.get("PAGERLESS_KEY") or ""
        self.endpoint = _config.events_url(endpoint or env.get("PAGERLESS_ENDPOINT") or _config.DEFAULT_ENDPOINT)
        self.service = (service or _config.first_env(_config.SERVICE_VARS, env) or _config.default_service())[:100]
        self.environment = (environment or _config.first_env(_config.ENV_VARS, env) or "production")[:40]
        self.release = (release or _config.first_env(_config.RELEASE_VARS, env) or "")[:MAX_RELEASE]
        self.window = window if window > 0 else DEFAULT_WINDOW_S
        self.heartbeat = heartbeat if heartbeat > 0 else DEFAULT_HEARTBEAT_S
        self.max_queue = max_queue if max_queue > 0 else DEFAULT_MAX_QUEUE
        self.timeout = timeout if timeout > 0 else DEFAULT_TIMEOUT_S
        self._transport: Transport = transport or urllib_transport
        self._now = _now or time.time
        self._new_id = _new_id or random_id
        self._jitter = _jitter or equal_jitter
        self._background = _background

        disabled = enabled is False or _config.truthy(env.get("PAGERLESS_DISABLED"))
        self.enabled = bool(self.key) and not disabled
        self.started_at = self._now()

        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._send_lock = threading.Lock()
        self._agg = Aggregator(self.started_at)
        self._queue: List[WireEvent] = []
        self._dropped = 0
        self._failures = 0
        self._next_attempt = 0.0
        self._closed = False
        self._stopping = False
        self._woken = False
        self._thread: Optional[threading.Thread] = None

        if not self.enabled:
            if not self.key and not disabled:
                logger.debug("no key (pass one to init() or set PAGERLESS_KEY); reporting is off")
            return
        _clients.add(self)
        self._enqueue_heartbeat()
        if self.release:
            self.deploy(self.release)
        self._start_thread()

    # ───────────── public API ─────────────

    def capture(
        self,
        exc: Optional[BaseException] = None,
        *,
        route: Optional[str] = None,
        status: Optional[int] = None,
        tags: Optional[Mapping[str, Any]] = None,
    ) -> None:
        """Reports an exception (default: the one being handled). Repeats of the same problem (type +
        call site + route) are counted, not re-sent. An exception is reported once, however many
        layers catch it."""
        if not self.enabled:
            return
        try:
            if exc is None:
                exc = sys.exc_info()[1]
                if exc is None:
                    return
            if getattr(exc, _REPORTED, False):
                return
            try:
                setattr(exc, _REPORTED, True)
            except Exception:
                pass  # exceptions with __slots__ or read-only attributes still get reported
            tb = exc.__traceback__
            if tb is None:
                frames = frames_here(1)
                stack = format_frames(frames)
            else:
                frames = frames_from_traceback(tb)
                stack = "".join(traceback.format_exception(type(exc), exc, tb))
            self._capture_error(type_name(type(exc)), _safe_str(exc), frames, stack, route, status, tags)
        except Exception:
            logger.exception("internal error, event dropped")

    def event(self, title: str, severity: str = TELL, tags: Optional[Mapping[str, Any]] = None) -> None:
        """Reports a custom event. severity is "wake", "tell" or "log"; anything else is sent as "tell"
        (unsure means tell, never log)."""
        if not self.enabled:
            return
        try:
            if severity not in SEVERITIES:
                severity = TELL
            ev = WireEvent(type=TYPE_CUSTOM, title=str(title), severity=severity, tags=clean_tags(tags))
            ev.fingerprint = fingerprint(TYPE_CUSTOM, severity, scrub(ev.title), [])
            self._record(ev)
        except Exception:
            logger.exception("internal error, event dropped")

    def deploy(self, release: str) -> None:
        """Sends a deploy marker. The id comes from service, environment and release, so every replica
        and restart of one release collapses to a single marker."""
        if not self.enabled or not release:
            return
        try:
            ev = WireEvent(
                type=TYPE_DEPLOY,
                id=stable_id("dep_", self.service, self.environment, release),
                title=truncate("Deployed " + release, MAX_TITLE),
            )
            self._stamp(ev)
            ev.release = truncate(release, MAX_RELEASE)
            with self._lock:
                self._enqueue_locked(ev)
            self._signal()
        except Exception:
            logger.exception("internal error, deploy marker dropped")

    def record_request(self, route: str, status: int, latency_ms: float) -> None:
        """Feeds one finished HTTP request into the window (the middlewares call this)."""
        if not self.enabled:
            return
        try:
            with self._lock:
                if not self._closed:
                    self._agg.add_request(route, int(status), float(latency_ms))
        except Exception:
            logger.exception("internal error, request dropped")

    def flush(self, timeout: float = 2.0) -> bool:
        """Sends the current window and everything buffered, waiting up to timeout seconds. True when
        nothing is left to send. The client keeps running."""
        if not self.enabled:
            return True
        try:
            self._flush_window()
            with self._lock:
                self._next_attempt = 0.0  # the caller asked for now, even while backing off
            return self._drain(time.monotonic() + max(timeout, 0.0))
        except Exception:
            logger.exception("internal error during flush")
            return False

    def close(self, timeout: float = 5.0) -> bool:
        """Flushes and stops. Events recorded after close are ignored. True when everything was sent."""
        if not self.enabled:
            return True
        try:
            deadline = time.monotonic() + max(timeout, 0.0)
            with self._lock:
                if self._closed:
                    return not self._queue
                self._stopping = True
                self._wake.notify_all()
                thread = self._thread
            if thread is not None and thread is not threading.current_thread():
                thread.join(max(deadline - time.monotonic(), 0.0))
            self._flush_window()
            with self._lock:
                self._closed = True
                self._next_attempt = 0.0  # last chance: try now even if backing off
            ok = self._drain(deadline)
            if not ok:
                with self._lock:
                    n = len(self._queue)
                logger.warning("close: %d events not delivered", n)
            return ok
        except Exception:
            logger.exception("internal error during close")
            return False

    # ───────────── internals used by integrations ─────────────

    def _capture_error(
        self,
        err_type: str,
        message: str,
        frames: List[Frame],
        stack: str,
        route: Optional[str] = None,
        status: Optional[int] = None,
        tags: Optional[Mapping[str, Any]] = None,
    ) -> None:
        ev = WireEvent(
            type=TYPE_ERROR,
            route=route or "",
            status=int(status or 0),
            error=WireError(type=err_type, message=message, stack=stack),
            tags=clean_tags(tags),
        )
        if (ev.tags is None or TAG_PHASE not in ev.tags) and self._now() - self.started_at < STARTUP_WINDOW_S:
            ev.tags = dict(ev.tags or {})
            ev.tags[TAG_PHASE] = PHASE_STARTUP
        ev.fingerprint = fingerprint(TYPE_ERROR, err_type, ev.route, frames)
        self._record(ev)

    # ───────────── queue ─────────────

    def _stamp(self, ev: WireEvent) -> None:
        """Fills the envelope, scrubs free text and enforces wire limits."""
        if not ev.id:
            ev.id = self._new_id()
        if not ev.ts:
            ev.ts = int(self._now() * 1000)
        ev.service = self.service
        ev.env = self.environment
        ev.release = self.release
        ev.route = scrub(ev.route)
        ev.title = scrub(ev.title)
        if ev.error is not None:
            ev.error.message = scrub(ev.error.message)
            ev.error.stack = scrub(ev.error.stack)
        ev.clamp()

    def _record(self, ev: WireEvent) -> None:
        with self._lock:
            if self._closed:
                return
            send_now = self._agg.add_occurrence(ev)
            if send_now:
                self._stamp(ev)
                self._enqueue_locked(ev)
        if send_now:
            self._signal()

    def _enqueue_locked(self, ev: WireEvent) -> None:
        """Drops the oldest event when full: under a long outage the latest state is what matters."""
        if len(self._queue) >= self.max_queue:
            over = len(self._queue) - self.max_queue + 1
            del self._queue[:over]
            self._dropped += over
        self._queue.append(ev)

    def _enqueue_heartbeat(self) -> None:
        with self._lock:
            ev = WireEvent(type=TYPE_HEARTBEAT)
            dropped = self._dropped + self._agg.take_overflow()
            if dropped > 0:
                ev.tags = {"dropped": str(dropped)}
                self._dropped = 0
            self._stamp(ev)
            self._enqueue_locked(ev)

    def _flush_window(self) -> None:
        with self._lock:
            for ev in self._agg.flush(self._now()):
                self._stamp(ev)
                self._enqueue_locked(ev)

    def _pending(self) -> List[WireEvent]:
        with self._lock:
            return list(self._queue)

    # ───────────── sending ─────────────

    def _send_pending(self, deadline: Optional[float] = None) -> Tuple[float, bool]:
        """Posts buffered events in batches. Returns (wait, True) when events remain."""
        with self._send_lock:
            while True:
                with self._lock:
                    if not self._queue:
                        return 0.0, False
                    now = self._now()
                    if now < self._next_attempt:
                        return self._next_attempt - now, True
                    batch = self._queue[:MAX_BATCH]
                timeout = self.timeout
                if deadline is not None:
                    timeout = min(timeout, max(deadline - time.monotonic(), 0.1))
                res, retry_after, err = self._post(batch, timeout)
                with self._lock:
                    if res in (SENT_OK, PERMANENT):
                        # The queue may have dropped from its head while we sent; remove only what is ours.
                        sent = {e.id for e in batch}
                        i = 0
                        while i < len(self._queue) and self._queue[i].id in sent:
                            i += 1
                        del self._queue[:i]
                        self._failures = 0
                        self._next_attempt = 0.0
                        if res == PERMANENT:
                            logger.error("ingest rejected a batch of %d events, dropped: %s", len(batch), err)
                        continue
                    self._failures += 1
                    d = backoff(self._failures, self._jitter)
                    if retry_after > d:
                        d = min(retry_after, 300.0)
                    self._next_attempt = self._now() + d
                    logger.warning("send of %d events failed, retry in %.1fs: %s", len(batch), d, err)
                    return d, True

    def _post(self, batch: List[WireEvent], timeout: float) -> Tuple[int, float, str]:
        try:
            body = encode_batch(batch)
        except Exception as e:  # pragma: no cover - every field is a plain str/int
            return PERMANENT, 0.0, f"encode batch: {e}"
        headers = {
            "Authorization": "Bearer " + self.key,
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        }
        try:
            status, retry_after = self._transport(self.endpoint, body, headers, timeout)
        except Exception as e:
            return RETRYABLE, 0.0, type(e).__name__
        res = classify(status)
        if res == SENT_OK:
            return res, 0.0, ""
        return res, parse_retry_after(retry_after) if res == RETRYABLE else 0.0, f"ingest returned {status}"

    def _drain(self, deadline: float) -> bool:
        while True:
            wait, more = self._send_pending(deadline)
            if not more:
                return True
            left = deadline - time.monotonic()
            if left <= 0 or wait > left:
                return False
            time.sleep(wait)

    # ───────────── background thread ─────────────

    def _signal(self) -> None:
        with self._lock:
            self._woken = True
            self._wake.notify()

    def _start_thread(self) -> None:
        if not self._background:
            return
        t = threading.Thread(target=self._run, name="pagerless-sender", daemon=True)
        self._thread = t
        t.start()

    def _run(self) -> None:
        mono = time.monotonic
        next_window = mono() + self.window
        next_hb = mono() + self.heartbeat
        retry_at: Optional[float] = None
        while True:
            try:
                with self._lock:
                    if self._stopping:
                        return
                    due = min(next_window, next_hb, retry_at if retry_at is not None else next_hb)
                    wait = due - mono()
                    if wait > 0 and not self._woken:
                        self._wake.wait(wait)
                    self._woken = False
                    if self._stopping:
                        return
                t = mono()
                if t >= next_window:
                    self._flush_window()
                    next_window = t + self.window
                if t >= next_hb:
                    self._enqueue_heartbeat()
                    next_hb = t + self.heartbeat
                wait_s, more = self._send_pending()
                retry_at = mono() + wait_s if more else None
            except Exception:
                logger.exception("internal error in sender; continuing")
                time.sleep(1.0)

    def _after_fork(self) -> None:
        """A forked worker (gunicorn, celery) gets fresh locks and its own sender thread. The parent
        sends what was buffered before the fork."""
        self._lock = threading.Lock()
        self._wake = threading.Condition(self._lock)
        self._send_lock = threading.Lock()
        self._queue = []
        self._agg.buckets.clear()
        self._woken = False
        if self.enabled and not self._closed and not self._stopping:
            self._start_thread()


def _safe_str(exc: BaseException) -> str:
    try:
        return str(exc)
    except Exception:
        return f"<unprintable {type(exc).__name__}>"
