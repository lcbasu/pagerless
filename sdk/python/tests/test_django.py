from __future__ import annotations

from typing import Any, List

import pytest
from conftest import Recorder

import pagerless

django = pytest.importorskip("django", reason="django not installed")

from django.conf import settings  # noqa: E402
from django.http import HttpResponse  # noqa: E402
from django.urls import path  # noqa: E402


def order(request: Any, order_id: int) -> HttpResponse:
    if order_id == 0:
        raise ValueError("no order 0")
    return HttpResponse("ok")


urlpatterns = [path("orders/<int:order_id>/", order)]

if not settings.configured:
    settings.configure(
        DEBUG=False,
        SECRET_KEY="test-only",
        ROOT_URLCONF=__name__,
        ALLOWED_HOSTS=["testserver"],
        INSTALLED_APPS=["pagerless.django"],
        MIDDLEWARE=["pagerless.django.PagerlessMiddleware"],
        PAGERLESS={"key": "pl_test_key", "transport": Recorder(), "_environ": {}, "_background": False},
        LOGGING_CONFIG=None,
    )
    django.setup()

from django.test import Client as DjangoClient  # noqa: E402


@pytest.fixture
def client() -> pagerless.Client:
    return pagerless.init("pl_test_key", transport=Recorder(), _environ={}, _background=False)


def test_app_config_starts_reporting_from_settings() -> None:
    from django.apps import apps

    pagerless._client = pagerless.Client(enabled=False)
    apps.get_app_config("pagerless").ready()
    assert pagerless.get_client().enabled


def test_django_records_routes_and_reports_500s(client: pagerless.Client) -> None:
    web = DjangoClient(raise_request_exception=False)
    assert web.get("/orders/5/").status_code == 200
    assert web.get("/orders/0/").status_code == 500
    assert web.get("/nope/").status_code == 404
    errors = [e for e in client._pending() if e.type == "error"]
    assert len(errors) == 1
    assert errors[0].route == "GET /orders/<int:order_id>/" and errors[0].status == 500
    assert errors[0].error is not None and errors[0].error.type == "ValueError"
    client._flush_window()
    routes: List[Any] = sorted((e.route, e.status) for e in client._pending() if e.type == "metric")
    assert routes == [("GET (unmatched)", 404), ("GET /orders/<int:order_id>/", 200), ("GET /orders/<int:order_id>/", 500)]
