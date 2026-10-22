from __future__ import annotations

from typing import Any, Dict

from django.apps import AppConfig

import pagerless


class PagerlessConfig(AppConfig):  # type: ignore[misc]  # django ships no type hints
    """Starts reporting when Django is ready. Options come from settings.PAGERLESS (a dict of
    `pagerless.init` arguments), then the PAGERLESS_* environment variables."""

    name = "pagerless.django"
    label = "pagerless"
    verbose_name = "Pagerless"

    def ready(self) -> None:
        if pagerless.get_client().enabled:
            return
        from django.conf import settings

        options: Dict[str, Any] = dict(getattr(settings, "PAGERLESS", None) or {})
        pagerless.init(**options)
