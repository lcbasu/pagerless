"""Celery: task failures, and a check-in for every beat-scheduled task.

    import pagerless, pagerless.celery
    pagerless.init()
    pagerless.celery.install(app)

Each entry of app.conf.beat_schedule becomes a check-in named after the entry ("nightly-backup"), with
its crontab or interval as the schedule, so a run that is missed or fails tells you once. Pass
beat=False to report failures only.
"""

from __future__ import annotations

import re
import threading
import time
from datetime import timedelta
from typing import Any, Dict, Optional, Tuple

import pagerless

from ._checkin import FAILED, OK, Schedule, send_checkin
from ._client import Client
from ._fingerprint import type_name

_SLUG_BAD = re.compile(r"[^a-z0-9._-]+")


def slug_for(name: str) -> str:
    """"Nightly backup" -> "nightly-backup" (check-in names are 1-64 letters, digits, '.', '_', '-')."""
    s = _SLUG_BAD.sub("-", name.strip().lower()).strip("-._")
    return s[:64] or "task"


def cron_of(schedule: Any) -> Optional[str]:
    """A celery crontab as a 5-field cron expression."""
    fields = ("_orig_minute", "_orig_hour", "_orig_day_of_month", "_orig_month_of_year", "_orig_day_of_week")
    parts = [getattr(schedule, f, None) for f in fields]
    if any(p is None for p in parts):
        return None
    return " ".join(str(p).replace(" ", "") for p in parts)


def schedule_of(entry: Dict[str, Any], name: str, tz: str = "UTC") -> Optional[Schedule]:
    s = entry.get("schedule")
    if isinstance(s, (int, float)):
        return Schedule(every=float(s), name=name)
    if isinstance(s, timedelta):
        return Schedule(every=s, name=name)
    run_every = getattr(s, "run_every", None)
    if isinstance(run_every, timedelta) and cron_of(s) is None:
        return Schedule(every=run_every, name=name)
    cron = cron_of(s)
    if cron is not None:
        return Schedule(cron=cron, tz=tz, name=name)
    return None  # solar and custom schedules: failures are still reported


def beat_checkins(app: Any) -> Dict[str, Tuple[str, Optional[Schedule]]]:
    """task name -> (check-in slug, schedule), from app.conf.beat_schedule. A task scheduled by more
    than one entry uses the first."""
    out: Dict[str, Tuple[str, Optional[Schedule]]] = {}
    conf = getattr(app, "conf", None)
    schedule = getattr(conf, "beat_schedule", None) or {}
    # Celery reads crontabs in app.conf.timezone (UTC unless set).
    tz = str(getattr(conf, "timezone", None) or "UTC")
    for entry_name, entry in schedule.items():
        if not isinstance(entry, dict):
            continue
        task = entry.get("task")
        if isinstance(task, str) and task not in out:
            out[task] = (slug_for(str(entry_name)), schedule_of(entry, str(entry_name), tz))
    return out


def install(app: Any = None, *, beat: bool = True, client: Optional[Client] = None) -> None:
    """Connects Celery's signals. Safe to call once per process (in the worker, e.g. from the module
    that creates the app)."""
    from celery import signals

    checkins = beat_checkins(app) if beat and app is not None else {}
    started: Dict[str, float] = {}
    lock = threading.Lock()

    def c() -> Client:
        return client or pagerless.get_client()

    def task_name(sender: Any, task: Any = None) -> str:
        t = task if task is not None else sender
        return str(getattr(t, "name", None) or getattr(sender, "name", None) or "task")

    def on_prerun(sender: Any = None, task_id: Optional[str] = None, task: Any = None, **_: Any) -> None:
        if task_id and task_name(sender, task) in checkins:
            with lock:
                started[task_id] = time.monotonic()

    def took(task_id: Optional[str]) -> Optional[float]:
        if not task_id:
            return None
        with lock:
            t0 = started.pop(task_id, None)
        return None if t0 is None else time.monotonic() - t0

    def on_success(sender: Any = None, **_: Any) -> None:
        name = task_name(sender)
        if name not in checkins:
            return
        request = getattr(sender, "request", None)
        task_id = getattr(request, "id", None)
        slug, sched = checkins[name]
        send_checkin(c(), slug, status=OK, duration=took(task_id), schedule=sched, run_id=task_id)

    def on_failure(
        sender: Any = None, task_id: Optional[str] = None, exception: Optional[BaseException] = None, **_: Any
    ) -> None:
        name = task_name(sender)
        if exception is not None:
            c().capture(exception, route=f"task {name}", tags={"task": name})
        if name in checkins:
            slug, sched = checkins[name]
            message = f"{type_name(type(exception))}: {exception}" if exception is not None else "task failed"
            send_checkin(
                c(), slug, status=FAILED, duration=took(task_id), message=message, schedule=sched, run_id=task_id
            )

    signals.task_prerun.connect(on_prerun, weak=False)
    signals.task_success.connect(on_success, weak=False)
    signals.task_failure.connect(on_failure, weak=False)
