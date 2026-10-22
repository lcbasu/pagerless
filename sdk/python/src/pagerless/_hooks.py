"""Process hooks. Each one reports and then hands over to the hook that was there before, so the app
behaves exactly as it did: an uncaught exception still prints its traceback and exits."""

from __future__ import annotations

import sys
import threading
from types import TracebackType
from typing import Any, Callable, Optional, Type

from ._client import Client

# Uncaught exceptions end the process: give the report this long to go out first.
CRASH_FLUSH_S = 2.0

_installed = False


def install(client: Callable[[], Client]) -> None:
    """Installs sys.excepthook, threading.excepthook and sys.unraisablehook. Idempotent."""
    global _installed
    if _installed:
        return
    _installed = True

    prev_except = sys.excepthook

    def excepthook(t: Type[BaseException], v: BaseException, tb: Optional[TracebackType]) -> None:
        try:
            if not issubclass(t, KeyboardInterrupt):
                c = client()
                # exit=1 marks a process exit; Pagerless counts repeated exits across restarts as a crash loop.
                c.capture(v, tags={"handled": "no", "origin": "excepthook", "exit": "1"})
                c.flush(CRASH_FLUSH_S)
        except Exception:
            pass  # never get in the way of the traceback
        prev_except(t, v, tb)

    sys.excepthook = excepthook

    prev_thread = threading.excepthook

    def thread_hook(args: Any) -> None:
        try:
            if args.exc_type is not SystemExit and args.exc_value is not None:
                client().capture(args.exc_value, tags={"handled": "no", "origin": "thread"})
        except Exception:
            pass
        prev_thread(args)

    threading.excepthook = thread_hook

    prev_unraisable = sys.unraisablehook

    def unraisable_hook(u: Any) -> None:
        try:
            if u.exc_value is not None:
                client().capture(u.exc_value, tags={"handled": "no", "origin": "unraisable"})
        except Exception:
            pass
        prev_unraisable(u)

    sys.unraisablehook = unraisable_hook
