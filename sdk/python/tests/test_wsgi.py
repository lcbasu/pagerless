from __future__ import annotations

from typing import Any, Callable, Iterable, List

import pytest
from conftest import Recorder, make_client

from pagerless import Client
from pagerless._http import normalize_path, pattern_from_params
from pagerless.wsgi import PagerlessMiddleware


def metrics(c: Client) -> List[Any]:
    c._flush_window()
    return [e for e in c._pending() if e.type == "metric"]


def errors(c: Client) -> List[Any]:
    return [e for e in c._pending() if e.type == "error"]


def call(app: Any, path: str, method: str = "GET") -> List[str]:
    seen: List[str] = []
    environ = {"REQUEST_METHOD": method, "PATH_INFO": path, "SCRIPT_NAME": ""}

    def start_response(status: str, headers: Any, exc_info: Any = None) -> Callable[[bytes], None]:
        seen.append(status)
        return lambda b: None

    body = app(environ, start_response)
    try:
        list(body)
    finally:
        getattr(body, "close", lambda: None)()
    return seen


def plain_app(environ: Any, start_response: Callable[..., Any]) -> Iterable[bytes]:
    if environ["PATH_INFO"].startswith("/boom"):
        raise RuntimeError("db down")
    if environ["PATH_INFO"] == "/missing":
        start_response("404 Not Found", [])
        return [b"no"]
    start_response("200 OK", [("Content-Type", "text/plain")])
    return [b"ok"]


def test_plain_wsgi_records_requests_with_ids_collapsed() -> None:
    c = make_client()
    app = PagerlessMiddleware(plain_app, c)
    assert call(app, "/orders/123") == ["200 OK"]
    call(app, "/orders/456")
    call(app, "/missing")
    ms = metrics(c)
    assert {(m.route, m.status, m.count) for m in ms} == {("GET /orders/:id", 200, 2), ("GET (unmatched)", 404, 1)}


def test_plain_wsgi_reports_exceptions_and_reraises() -> None:
    c = make_client()
    app = PagerlessMiddleware(plain_app, c)
    with pytest.raises(RuntimeError):
        call(app, "/boom/7", "POST")
    (err,) = errors(c)
    assert err.route == "POST /boom/:id" and err.status == 500 and err.error.type == "RuntimeError"
    assert [(m.route, m.status) for m in metrics(c)] == [("POST /boom/:id", 500)]


def test_disabled_client_passes_through() -> None:
    app = PagerlessMiddleware(plain_app, Client(_environ={}))
    assert call(app, "/") == ["200 OK"]


def test_normalize_path() -> None:
    assert normalize_path("/u/7f9c1e2a-1b2c-4d5e-8f90-123456789abc/x") == "/u/:id/x"
    assert normalize_path("/t/deadbeefdeadbeef00") == "/t/:id"
    assert normalize_path("/p/abcdefghij0123456789xyz") == "/p/:id"
    assert normalize_path("/about") == "/about"
    assert normalize_path("") == "/"


def test_pattern_from_params() -> None:
    assert pattern_from_params("/orders/42/items/a1", {"id": 42, "item": "a1"}) == "/orders/{id}/items/{item}"
    assert pattern_from_params("/static/css/x.css", {"path": "css/x.css"}) is None


flask = pytest.importorskip("flask", reason="flask not installed")


def flask_app(c: Client) -> Any:
    import pagerless.flask

    app = flask.Flask("shop")

    @app.get("/orders/<int:order_id>")
    def order(order_id: int) -> str:
        if order_id == 0:
            raise ValueError("no order 0")
        return "ok"

    pagerless.flask.init_app(app, c)
    return app


def test_flask_reports_handled_500s_with_the_url_rule() -> None:
    c = make_client()
    client = flask_app(c).test_client()
    for path, want in (("/orders/5", 200), ("/orders/0", 500), ("/nope/1", 404)):
        r = client.get(path)
        assert r.status_code == want
        r.close()  # servers close the body when sent; that is when the request is recorded
    (err,) = errors(c)
    assert err.route == "GET /orders/<int:order_id>" and err.status == 500 and err.error.type == "ValueError"
    routes = {(m.route, m.status) for m in metrics(c)}
    assert routes == {("GET /orders/<int:order_id>", 200), ("GET /orders/<int:order_id>", 500), ("GET (unmatched)", 404)}


def test_flask_propagating_exception_is_reported_once() -> None:
    c = make_client()
    app = flask_app(c)
    app.config["PROPAGATE_EXCEPTIONS"] = True
    with pytest.raises(ValueError):
        app.test_client().get("/orders/0")
    assert len(errors(c)) == 1
