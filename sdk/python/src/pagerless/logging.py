"""A logging handler that reports ERROR and above.

    import logging, pagerless.logging
    logging.getLogger().addHandler(pagerless.logging.PagerlessHandler())

A record with an exception (logger.exception, exc_info=True) is reported as that exception. Any
other record is grouped by where it was logged, so each log call is one problem however its
arguments vary.
"""

from __future__ import annotations

import logging
from typing import Optional

import pagerless

from ._client import Client
from ._fingerprint import Frame, format_frames


class PagerlessHandler(logging.Handler):
    def __init__(self, level: int = logging.ERROR, client: Optional[Client] = None) -> None:
        super().__init__(level)
        self._client = client

    def emit(self, record: logging.LogRecord) -> None:
        # The SDK's own diagnostics never report themselves.
        if record.name == "pagerless" or record.name.startswith("pagerless."):
            return
        c = self._client or pagerless.get_client()
        if not c.enabled:
            return
        try:
            tags = {"logger": record.name, "level": record.levelname.lower()}
            if record.exc_info and record.exc_info[1] is not None:
                c.capture(record.exc_info[1], tags=tags)
                return
            frames = [Frame(function=f"{record.module}.{record.funcName}", file=record.pathname, line=record.lineno)]
            c._capture_error(f"log.{record.levelname}", record.getMessage(), frames, format_frames(frames), tags=tags)
        except Exception:
            self.handleError(record)
