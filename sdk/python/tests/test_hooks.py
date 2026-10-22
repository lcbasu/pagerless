"""Process hooks and `import pagerless.auto`, run in a real subprocess against a local ingest."""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Iterator

import pytest
from fake_ingest import FakeIngest

from pagerless._transport import urllib_transport

SRC = str(Path(__file__).resolve().parent.parent / "src")


@pytest.fixture
def ingest() -> Iterator[FakeIngest]:
    f = FakeIngest()
    yield f
    f.close()


def run(code: str, ingest: FakeIngest, **env: str) -> "subprocess.CompletedProcess[str]":
    e = {k: v for k, v in os.environ.items() if not k.startswith("PAGERLESS_")}
    e.update({"PYTHONPATH": SRC, "PAGERLESS_KEY": "pl_test_key", "PAGERLESS_ENDPOINT": ingest.url, "PAGERLESS_SERVICE": "worker"})
    e.update(env)
    return subprocess.run(
        [sys.executable, "-c", textwrap.dedent(code)], env=e, capture_output=True, text=True, timeout=30
    )


def test_uncaught_exception_is_reported_and_still_crashes(ingest: FakeIngest) -> None:
    p = run(
        """
        import pagerless.auto
        def main():
            raise ValueError("boom for maya@example.com")
        main()
        """,
        ingest,
    )
    assert p.returncode == 1
    assert "ValueError: boom for maya@example.com" in p.stderr  # the app's own traceback is untouched
    errors = [e for e in ingest.events() if e["type"] == "error"]
    assert len(errors) == 1
    ev = errors[0]
    assert ev["error"]["type"] == "ValueError" and ev["error"]["message"] == "boom for [email]"
    assert ev["tags"] == {"handled": "no", "origin": "excepthook", "exit": "1", "phase": "startup"}
    assert ev["service"] == "worker"
    assert ingest.requests[0]["path"] == "/v1/events"
    assert ingest.requests[0]["headers"]["Authorization"] == "Bearer pl_test_key"


def test_thread_and_unraisable_exceptions_are_reported(ingest: FakeIngest) -> None:
    p = run(
        """
        import threading, pagerless.auto
        def work():
            raise KeyError("in a thread")
        t = threading.Thread(target=work); t.start(); t.join()
        class Bad:
            def __del__(self):
                raise RuntimeError("in __del__")
        Bad()
        """,
        ingest,
    )
    assert p.returncode == 0
    origins = sorted(e["tags"]["origin"] for e in ingest.events() if e["type"] == "error")
    assert origins == ["thread", "unraisable"]


def test_heartbeat_and_deploy_sent_at_exit(ingest: FakeIngest) -> None:
    p = run("import pagerless.auto", ingest, PAGERLESS_RELEASE="v42")
    assert p.returncode == 0
    types = [e["type"] for e in ingest.events()]
    assert "heartbeat" in types and "deploy" in types


def test_without_a_key_auto_does_nothing(ingest: FakeIngest) -> None:
    p = run("import pagerless.auto\nraise SystemExit(3)", ingest, PAGERLESS_KEY="")
    assert p.returncode == 3 and ingest.requests == []


def test_keyboard_interrupt_is_not_reported(ingest: FakeIngest) -> None:
    p = run("import pagerless.auto\nraise KeyboardInterrupt", ingest)
    assert p.returncode != 0
    assert not [e for e in ingest.events() if e["type"] == "error"]


def test_urllib_transport_reports_status_and_retry_after(ingest: FakeIngest) -> None:
    ingest.statuses = [(202, None), (503, "7"), (400, None)]
    url = ingest.url + "/v1/events"
    assert urllib_transport(url, b'{"events":[]}', {"Content-Type": "application/json"}, 5) == (202, None)
    assert urllib_transport(url, b"{}", {}, 5) == (503, "7")
    assert urllib_transport(url, b"{}", {}, 5)[0] == 400
    with pytest.raises(OSError):
        urllib_transport("http://127.0.0.1:9/v1/events", b"{}", {}, 1)
