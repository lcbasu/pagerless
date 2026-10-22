"""Settings from arguments, then environment variables, then defaults (same names as the JS and Go SDKs)."""

from __future__ import annotations

import os
import sys
import urllib.parse
from typing import Mapping, Optional, Sequence

DEFAULT_ENDPOINT = "https://events.pagerless.dev/v1/events"
INGEST_PATH = "/v1/events"

# Commit or deployment id, from the host's own variables.
RELEASE_VARS: Sequence[str] = (
    "PAGERLESS_RELEASE",
    "RAILWAY_GIT_COMMIT_SHA",
    "RAILWAY_DEPLOYMENT_ID",
    "RENDER_GIT_COMMIT",
    "HEROKU_SLUG_COMMIT",
    "HEROKU_RELEASE_VERSION",
    "VERCEL_GIT_COMMIT_SHA",
    "FLY_IMAGE_REF",
    "K_REVISION",
    "SOURCE_VERSION",
    "GITHUB_SHA",
    "COMMIT_SHA",
)

SERVICE_VARS: Sequence[str] = (
    "PAGERLESS_SERVICE",
    "RAILWAY_SERVICE_NAME",
    "RENDER_SERVICE_NAME",
    "K_SERVICE",
    "FLY_APP_NAME",
    "HEROKU_APP_NAME",
    "AWS_LAMBDA_FUNCTION_NAME",
)

ENV_VARS: Sequence[str] = ("PAGERLESS_ENV", "RAILWAY_ENVIRONMENT_NAME")


def first_env(names: Sequence[str], environ: Mapping[str, str]) -> Optional[str]:
    for n in names:
        v = environ.get(n)
        if v:
            return v
    return None


def truthy(v: Optional[str]) -> bool:
    return (v or "").strip().lower() in ("1", "true", "yes", "on")


def events_url(endpoint: str) -> str:
    """PAGERLESS_ENDPOINT is the full events URL; a bare origin is forgiven and gets the events path."""
    u = urllib.parse.urlsplit(endpoint.strip())
    if u.scheme not in ("http", "https") or not u.netloc:
        return DEFAULT_ENDPOINT
    if u.path in ("", "/"):
        return f"{u.scheme}://{u.netloc}{INGEST_PATH}"
    return urllib.parse.urlunsplit(u)


def default_service() -> str:
    argv0 = sys.argv[0] if sys.argv and sys.argv[0] else ""
    name = os.path.splitext(os.path.basename(argv0))[0]
    if name in ("", "-c", "-m", "__main__"):
        return "app"
    return name


def checkin_url(events: str, slug: str) -> str:
    """".../v1/events" -> ".../v1/checkins/<slug>" on the same host and prefix."""
    base = events.rstrip("/")
    if base.endswith(INGEST_PATH):
        base = base[: -len(INGEST_PATH)]
    return base.rstrip("/") + "/v1/checkins/" + urllib.parse.quote(slug, safe="")

