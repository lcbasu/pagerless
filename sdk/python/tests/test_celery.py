from __future__ import annotations

from datetime import timedelta
from typing import Any, Dict, List

import pytest
from conftest import Recorder

import pagerless

celery = pytest.importorskip("celery", reason="celery not installed")

from celery.schedules import crontab  # noqa: E402

import pagerless.celery as pl_celery  # noqa: E402


def test_beat_schedule_becomes_checkins() -> None:
    app = celery.Celery("shop")
    app.conf.timezone = "Asia/Kolkata"
    app.conf.beat_schedule = {
        "Nightly backup": {"task": "shop.backup", "schedule": crontab(minute="30", hour="3")},
        "sync prices": {"task": "shop.sync", "schedule": timedelta(minutes=15)},
        "every 10s": {"task": "shop.poll", "schedule": 10.0},
        "weekly": {"task": "shop.report", "schedule": crontab(minute=0, hour=9, day_of_week="mon,fri")},
    }
    got = pl_celery.beat_checkins(app)
    slug, sched = got["shop.backup"]
    assert slug == "nightly-backup" and sched is not None
    assert sched.to_wire() == {"name": "Nightly backup", "cron": "30 3 * * *", "tz": "Asia/Kolkata", "level": "tell"}
    assert got["shop.sync"][1].to_wire()["expectEverySeconds"] == 900  # type: ignore[union-attr]
    assert got["shop.poll"][1].to_wire()["expectEverySeconds"] == 60  # type: ignore[union-attr]
    assert got["shop.report"][1].to_wire()["cron"] == "0 9 * * mon,fri"  # type: ignore[union-attr]


def test_task_failure_is_reported_and_beat_tasks_check_in() -> None:
    rec = Recorder()
    c = pagerless.init("pl_test_key", transport=rec, _environ={}, _background=False)
    app = celery.Celery("shop")
    app.conf.task_always_eager = True
    app.conf.beat_schedule = {"nightly-backup": {"task": "shop.backup", "schedule": crontab(minute=30, hour=3)}}

    @app.task(name="shop.backup")
    def backup(fail: bool) -> str:
        if fail:
            raise RuntimeError("disk full")
        return "ok"

    @app.task(name="shop.email")
    def email() -> None:
        raise KeyError("template")

    pl_celery.install(app)
    assert backup.delay(False).get() == "ok"
    with pytest.raises(RuntimeError):
        backup.delay(True).get()
    with pytest.raises(KeyError):
        email.delay().get()

    checkins: List[Dict[str, Any]] = [r for r in rec.requests if "/v1/checkins/" in r["url"]]
    assert [r["url"].rsplit("/", 1)[-1] for r in checkins] == ["nightly-backup", "nightly-backup"]
    assert [r["body"]["status"] for r in checkins] == ["ok", "failed"]
    assert checkins[1]["body"]["message"] == "RuntimeError: disk full"
    assert "durationMs" in checkins[0]["body"] and len(checkins[0]["body"]["id"]) >= 8
    errors = [e for e in c._pending() if e.type == "error"]
    assert sorted(e.route for e in errors) == ["task shop.backup", "task shop.email"]
