"""`import pagerless.auto`: starts reporting from the environment (PAGERLESS_KEY, PAGERLESS_ENDPOINT,
PAGERLESS_SERVICE, PAGERLESS_ENV, PAGERLESS_RELEASE) and reports uncaught exceptions in the main
thread, in other threads, and unraisable ones. Without a key it does nothing."""

from __future__ import annotations

import pagerless

from ._hooks import install

if not pagerless.get_client().enabled:
    pagerless.init()
if pagerless.get_client().enabled:
    install(pagerless.get_client)
