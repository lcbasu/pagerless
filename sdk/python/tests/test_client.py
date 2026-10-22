from __future__ import annotations

import threading
import time
from typing import Any, List

import pytest
from conftest import FakeClock, Recorder, make_client

import pagerless
from pagerless import Client
from pagerless._client import STARTUP_WINDOW_S
from pagerless._wire import MAX_ERR_MESSAGE, MAX_ROUTE, MAX_TAG_KEY, MAX_TAG_VALUE, MAX_TITLE


def boom(msg: str = "card declined") -> None:
    raise ValueError(msg)


def caught(msg: str = "card declined") -> BaseException:
    try:
        boom(msg)
    except ValueError as e:
        return e
    raise AssertionError


def fresh(rec: Recorder, clock: FakeClock, **kw: Any) -> Client:
    c = make_client(rec, clock, **kw)
    c._queue.clear()
    return c


def test_init_sends_heartbeat_and_deploy_marker(rec: Recorder) -> None:
    c = make_client(rec)
    assert c.flush(1)
    types = [e["type"] for e in rec.events()]
    assert types == ["heartbeat", "deploy"]
    deploy = rec.events()[1]
    assert deploy["id"].startswith("dep_") and deploy["release"] == "2026.10.22-1"
    r = rec.requests[0]
    assert r["url"] == "http://ingest.test/v1/events"
    assert r["headers"]["Authorization"] == "Bearer pl_test_key"
    assert r["headers"]["Content-Type"] == "application/json"
    assert r["headers"]["User-Agent"].startswith("pagerless-python/")


def test_capture_sends_new_problem_now_and_counts_repeats(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    for _ in range(3):
        c.capture(caught())
    pending = c._pending()
    assert len(pending) == 1 and pending[0].count == 1
    clock.add(10)
    c._flush_window()
    pending = c._pending()
    assert [e.count for e in pending] == [1, 2]
    assert pending[1].window_s == 10
    assert pending[0].fingerprint == pending[1].fingerprint


def test_capture_defaults_to_the_exception_being_handled(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    try:
        boom("refund to maya@example.com failed")
    except ValueError:
        c.capture(route="POST /refund", status=502, tags={"plan": "pro"})
    (ev,) = c._pending()
    assert ev.error is not None
    assert ev.error.type == "ValueError"
    assert ev.error.message == "refund to [email] failed"
    assert "Traceback (most recent call last)" in ev.error.stack and "in boom" in ev.error.stack
    assert "[email]" in ev.error.stack and "maya@" not in ev.error.stack
    assert ev.route == "POST /refund" and ev.status == 502
    assert ev.tags == {"plan": "pro", "phase": "startup"}


def test_capture_outside_except_is_a_no_op(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.capture()
    assert c._pending() == []


def test_capture_of_an_unraised_exception_uses_the_call_site(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.capture(RuntimeError("never raised"))
    (ev,) = c._pending()
    assert ev.error is not None and "test_capture_of_an_unraised_exception" in ev.error.stack


def test_an_exception_is_reported_once(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    e = caught()
    c.capture(e)
    c.capture(e)
    clock.add(10)
    c._flush_window()
    assert len(c._pending()) == 1


def test_startup_phase_only_inside_the_window_and_grouped_apart(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.capture(caught())
    clock.add(STARTUP_WINDOW_S + 1)
    c.capture(caught())
    c.capture(caught(), tags={"phase": "shutdown"})
    first, later = c._pending()
    assert first.tags == {"phase": "startup"}
    assert later.tags is None
    assert first.fingerprint == later.fingerprint


def test_event_severity_and_invalid_severity_is_tell(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.event("Payments down", "wake")
    c.event("Odd thing", "loud")
    a, b = c._pending()
    assert a.severity == "wake" and a.type == "custom"
    assert b.severity == "tell"


def test_deploy_id_is_stable_across_replicas(rec: Recorder, clock: FakeClock) -> None:
    a = fresh(rec, clock)
    b = fresh(rec, clock)
    a.deploy("v2")
    b.deploy("v2")
    assert a._pending()[0].id == b._pending()[0].id


def test_request_metrics_are_windowed(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.record_request("GET /orders/{id}", 200, 10)
    c.record_request("GET /orders/{id}", 200, 30.25)
    c.record_request("GET /orders/{id}", 500, 5)
    assert c._pending() == []
    clock.add(10)
    c._flush_window()
    ok, err = c._pending()
    assert ok.count == 2 and ok.status == 200 and ok.metric is not None
    assert ok.metric.value == 20.1 and ok.tags == {"max_ms": "30.3"}
    assert err.status == 500 and err.count == 1


def test_payload_stays_inside_wire_limits(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    long = "é" * 5000
    c._capture_error(long, long, [], long, route=long, status=999, tags={long: long})
    c.event(long, "loud")
    for ev in c._pending():
        assert len(ev.route) <= MAX_ROUTE and len(ev.title) <= MAX_TITLE
        assert ev.status == 0
        if ev.error:
            assert len(ev.error.message) <= MAX_ERR_MESSAGE and len(ev.error.type) <= 200
        for k, v in (ev.tags or {}).items():
            assert len(k) <= MAX_TAG_KEY and len(v) <= MAX_TAG_VALUE


def test_truncation_counts_utf16_units() -> None:
    from pagerless._wire import truncate

    s = truncate("😀" * 200, 300)
    assert len(s.encode("utf-16-le")) // 2 <= 300 and s == "😀" * 150


def test_drop_oldest_when_full_and_report_drops_on_heartbeat(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock, max_queue=3)
    for i in range(5):
        c.event(f"e{i}", "log")
    assert [e.title for e in c._pending()] == ["e2", "e3", "e4"]
    c._enqueue_heartbeat()
    assert c._pending()[-1].tags == {"dropped": "2"}
    c._enqueue_heartbeat()  # the first heartbeat itself pushed one more out; the next one says so
    assert c._pending()[-1].tags == {"dropped": "1"}


def test_retries_with_backoff_then_sends(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.event("x", "tell")
    rec.statuses = [503]
    wait, more = c._send_pending()
    assert more and wait == 1.0
    wait, more = c._send_pending()  # still backing off: no request
    assert more and len(rec.requests) == 1
    rec.statuses = [OSError("connection refused")]
    clock.add(1)
    wait, more = c._send_pending()
    assert more and wait == 2.0
    clock.add(2)
    assert c._send_pending() == (0.0, False)
    assert len(rec.requests) == 3 and c._pending() == []


def test_retry_after_is_honoured(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.event("x", "tell")
    rec.statuses = [(429, "30")]
    wait, more = c._send_pending()
    assert more and wait == 30.0


def test_permanent_rejection_drops_the_batch(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.event("x", "tell")
    rec.statuses = [400]
    assert c._send_pending() == (0.0, False)
    assert c._pending() == []


def test_batches_are_at_most_500(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    for i in range(1200):
        c.event(f"e{i}", "log")
    assert c.flush(1)
    assert [len(r["body"]["events"]) for r in rec.requests] == [500, 500, 200]


def test_close_flushes_window_and_ignores_later_events(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.capture(caught())
    c.capture(caught())
    assert c.close(1)
    assert [e["count"] for e in rec.events() if e["type"] == "error"] == [1, 1]
    c.capture(caught("other"))
    c.event("late", "tell")
    assert c._pending() == []


def test_close_gives_up_at_the_deadline(rec: Recorder, clock: FakeClock) -> None:
    c = fresh(rec, clock)
    c.event("x", "tell")
    rec.statuses = [503] * 10
    t0 = time.monotonic()
    assert c.close(0.2) is False
    assert time.monotonic() - t0 < 1


def test_no_key_is_disabled_and_every_call_is_a_no_op() -> None:
    c = Client(_environ={}, transport=Recorder())
    assert not c.enabled
    c.capture(ValueError("x"))
    c.event("x")
    c.deploy("v1")
    c.record_request("GET /", 200, 1)
    assert c.flush() and c.close()
    assert c._pending() == []


def test_disabled_by_env() -> None:
    c = Client("pl_test_key", _environ={"PAGERLESS_DISABLED": "1"}, _background=False)
    assert not c.enabled


def test_settings_from_env() -> None:
    env = {
        "PAGERLESS_KEY": "pl_test_env",
        "PAGERLESS_ENDPOINT": "http://localhost:8787",
        "PAGERLESS_SERVICE": "billing",
        "PAGERLESS_ENV": "staging",
        "PAGERLESS_RELEASE": "abc123",
    }
    c = Client(_environ=env, _background=False, transport=Recorder())
    assert c.enabled and c.key == "pl_test_env"
    assert c.endpoint == "http://localhost:8787/v1/events"  # a bare origin gets the events path
    assert (c.service, c.environment, c.release) == ("billing", "staging", "abc123")
    d = Client(_environ={"PAGERLESS_KEY": "k"}, _background=False, transport=Recorder())
    assert d.endpoint == "https://events.pagerless.dev/v1/events"
    assert d.environment == "production"


def test_host_release_variables(rec: Recorder) -> None:
    c = Client("k", _environ={"RENDER_GIT_COMMIT": "deadbeef"}, _background=False, transport=rec)
    assert c.release == "deadbeef"


def test_a_failing_transport_never_raises_into_the_app(clock: FakeClock) -> None:
    def broken(*_: Any) -> Any:
        raise RuntimeError("bug in transport")

    c = fresh(Recorder(), clock, transport=broken)
    c.capture(caught())
    assert c.flush(0.1) is False


def test_background_thread_sends_without_being_asked() -> None:
    rec = Recorder()
    got = threading.Event()

    def transport(*args: Any) -> Any:
        out = rec(*args)
        got.set()
        return out

    c = Client("pl_test_key", transport=transport, _environ={}, service="shop")
    try:
        c.capture(caught())
        assert got.wait(2)
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline and not any(e["type"] == "error" for e in rec.events()):
            time.sleep(0.01)
        assert any(e["type"] == "error" for e in rec.events())
    finally:
        assert c.close(2)


def test_module_api_uses_the_default_client() -> None:
    rec = Recorder()
    c = pagerless.init("pl_test_key", transport=rec, _environ={}, service="shop", _background=False)
    assert pagerless.get_client() is c
    try:
        boom()
    except ValueError:
        pagerless.capture()
    pagerless.event("Refunds paused", pagerless.TELL)
    pagerless.deploy("v9")
    assert pagerless.flush(1)
    types: List[str] = [e["type"] for e in rec.events()]
    assert types.count("error") == 1 and "custom" in types and types.count("deploy") == 1
    # init again replaces the client and closes the old one
    c2 = pagerless.init("pl_test_key", transport=Recorder(), _environ={}, _background=False)
    assert pagerless.get_client() is c2 and c2 is not c


def test_before_init_the_module_api_is_a_no_op() -> None:
    pagerless.capture(ValueError("x"))
    pagerless.event("x")
    assert pagerless.flush() is True
    assert not pagerless.get_client().enabled


@pytest.mark.skipif(not hasattr(__import__("os"), "fork"), reason="needs fork")
def test_forked_child_gets_its_own_sender() -> None:
    import os

    c = Client("pl_test_key", transport=Recorder(), _environ={})
    try:
        c.event("before fork", "log")
        pid = os.fork()
        if pid == 0:  # child
            ok = c._thread is not None and c._thread.is_alive() and c._pending() == []
            os._exit(0 if ok else 1)
        _, status = os.waitpid(pid, 0)
        assert os.WEXITSTATUS(status) == 0
    finally:
        c.close(1)
