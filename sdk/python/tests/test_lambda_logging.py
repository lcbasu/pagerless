from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import Any

import pytest
from conftest import Recorder

import pagerless
import pagerless.aws_lambda
import pagerless.logging as pl_logging


def ctx() -> Any:
    return SimpleNamespace(function_name="charge", function_version="$LATEST", aws_request_id="req-1")


def test_lambda_handler_reports_and_flushes_before_returning() -> None:
    rec = Recorder()
    pagerless.init("pl_test_key", transport=rec, _environ={}, _background=False)

    @pagerless.aws_lambda.handler
    def handle(event: Any, context: Any) -> Any:
        if event.get("fail"):
            raise ValueError("bad event")
        return {"ok": True}

    assert handle({}, ctx()) == {"ok": True}
    assert pagerless.get_client()._pending() == []  # flushed: heartbeat sent before return
    with pytest.raises(ValueError):
        handle({"fail": True}, ctx())
    (err,) = [e for e in rec.events() if e["type"] == "error"]
    assert err["tags"] == {"function": "charge", "version": "$LATEST", "request_id": "req-1", "phase": "startup"}


def test_lambda_async_handler_and_init_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PAGERLESS_KEY", "pl_test_key")
    monkeypatch.setenv("PAGERLESS_ENDPOINT", "http://127.0.0.1:9/v1/events")  # unreachable: must not raise

    @pagerless.aws_lambda.handler
    async def handle(event: Any, context: Any) -> int:
        return 1

    assert asyncio.run(handle({}, ctx())) == 1
    assert pagerless.get_client().enabled


def test_logging_handler_reports_errors_only() -> None:
    rec = Recorder()
    c = pagerless.init("pl_test_key", transport=rec, _environ={}, _background=False)
    c._queue.clear()
    log = logging.getLogger("shop.pay")
    log.propagate = False
    handler = pl_logging.PagerlessHandler()
    log.addHandler(handler)
    try:
        log.warning("just a warning")
        for i in range(3):
            log.error("charge %s failed for %s", i, "maya@example.com")
        try:
            raise KeyError("sku")
        except KeyError:
            log.exception("lookup failed")
        logging.getLogger("pagerless").error("the SDK's own messages are never reported")
    finally:
        log.removeHandler(handler)
    events = [e for e in c._pending() if e.type == "error"]
    assert len(events) == 2  # the three log.error calls are one problem, counted in the window
    msg, exc = events
    assert msg.error is not None and msg.error.type == "log.ERROR"
    assert msg.error.message == "charge 0 failed for [email]"
    assert msg.tags == {"logger": "shop.pay", "level": "error", "phase": "startup"}
    assert exc.error is not None and exc.error.type == "KeyError"
