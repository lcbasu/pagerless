from __future__ import annotations

import asyncio
import sys
from datetime import timedelta

import pytest
from conftest import Recorder, make_client

import pagerless
from pagerless import Schedule
from pagerless._checkin import send_checkin


def last(rec: Recorder) -> dict:  # type: ignore[type-arg]
    return rec.requests[-1]


def test_checkin_posts_to_the_checkin_url(rec: Recorder) -> None:
    c = make_client(rec)
    assert send_checkin(c, "Nightly-Backup", duration=1.5, schedule=Schedule(cron="30 3 * * *", tz="Asia/Kolkata"))
    r = last(rec)
    assert r["url"] == "http://ingest.test/v1/checkins/nightly-backup"
    assert r["headers"]["Authorization"] == "Bearer pl_test_key"
    assert r["body"] == {
        "status": "ok",
        "durationMs": 1500,
        "schedule": {"cron": "30 3 * * *", "tz": "Asia/Kolkata", "level": "tell"},
        "env": "production",
    }


def test_failed_checkin_scrubs_the_reason_and_sends_run_id(rec: Recorder) -> None:
    c = make_client(rec)
    assert send_checkin(c, "sync", status="failed", message="auth for maya@example.com failed", run_id="run-00001")
    assert last(rec)["body"] == {
        "status": "failed",
        "message": "auth for [email] failed",
        "id": "run-00001",
        "env": "production",
    }


def test_schedule_wire_shapes() -> None:
    assert Schedule(every=30).to_wire() == {"expectEverySeconds": 60, "level": "tell"}  # at least a minute
    assert Schedule(every=timedelta(hours=1), grace=300, name="Hourly sync", level="wake").to_wire() == {
        "name": "Hourly sync",
        "expectEverySeconds": 3600,
        "graceSeconds": 300,
        "level": "wake",
    }
    assert Schedule(cron="@daily", level="log").to_wire() == {"cron": "@daily", "level": "tell"}  # never "log"


def test_bad_slug_refused_without_a_request(rec: Recorder) -> None:
    c = make_client(rec)
    n = len(rec.requests)
    assert send_checkin(c, "no spaces allowed!") is False
    assert len(rec.requests) == n


def test_refused_or_unreachable_returns_false(rec: Recorder) -> None:
    c = make_client(rec)
    rec.statuses = [404, OSError("down")]
    assert send_checkin(c, "job") is False
    assert send_checkin(c, "job") is False


def test_monitor_decorator_reports_ok_and_failure() -> None:
    rec = Recorder()
    pagerless.init("pl_test_key", transport=rec, _environ={}, _background=False, endpoint="http://ingest.test/v1/events")

    @pagerless.monitor("nightly-backup", "30 3 * * *")
    def job(fail: bool) -> str:
        if fail:
            raise RuntimeError("disk full for maya@example.com")
        return "done"

    assert job(False) == "done"
    ok = last(rec)
    assert ok["url"].endswith("/v1/checkins/nightly-backup")
    assert ok["body"]["status"] == "ok" and ok["body"]["schedule"]["cron"] == "30 3 * * *"
    assert "durationMs" in ok["body"]

    with pytest.raises(RuntimeError):
        job(True)
    failed = last(rec)["body"]
    assert failed["status"] == "failed" and failed["message"] == "RuntimeError: disk full for [email]"


def test_monitor_context_manager_and_sys_exit() -> None:
    rec = Recorder()
    pagerless.init("pl_test_key", transport=rec, _environ={}, _background=False)
    with pagerless.monitor("sync-prices", 3600):
        pass
    assert last(rec)["body"]["schedule"] == {"expectEverySeconds": 3600, "level": "tell"}
    with pytest.raises(SystemExit):
        with pagerless.monitor("sync-prices"):
            sys.exit(0)
    assert last(rec)["body"]["status"] == "ok"
    with pytest.raises(SystemExit):
        with pagerless.monitor("sync-prices"):
            sys.exit(2)
    assert last(rec)["body"]["status"] == "failed"


def test_monitor_async() -> None:
    rec = Recorder()
    pagerless.init("pl_test_key", transport=rec, _environ={}, _background=False)

    @pagerless.monitor("async-job")
    async def job() -> int:
        await asyncio.sleep(0)
        return 7

    assert asyncio.run(job()) == 7
    assert last(rec)["body"]["status"] == "ok"


def test_monitor_without_init_still_runs_the_job() -> None:
    @pagerless.monitor("job")
    def job() -> int:
        return 1

    assert job() == 1
    assert pagerless.checkin("job") is False
