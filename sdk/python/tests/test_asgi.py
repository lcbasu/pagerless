from __future__ import annotations

from typing import Any, List

import pytest
from conftest import make_client

from pagerless import Client

starlette = pytest.importorskip("starlette", reason="starlette not installed")
pytest.importorskip("httpx", reason="httpx (for the test client) not installed")

from starlette.applications import Starlette  # noqa: E402
from starlette.responses import PlainTextResponse  # noqa: E402
from starlette.routing import Route  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

from pagerless.asgi import PagerlessMiddleware, route_of  # noqa: E402


def metrics(c: Client) -> List[Any]:
    c._flush_window()
    return [e for e in c._pending() if e.type == "metric"]


def errors(c: Client) -> List[Any]:
    return [e for e in c._pending() if e.type == "error"]


def test_starlette_routes_errors_and_metrics() -> None:
    async def order(request: Any) -> PlainTextResponse:
        if request.path_params["order_id"] == 0:
            raise ValueError("no order 0")
        return PlainTextResponse("ok")

    async def health(request: Any) -> PlainTextResponse:
        return PlainTextResponse("ok")

    c = make_client()
    app = Starlette(routes=[Route("/orders/{order_id:int}", order), Route("/health", health)])
    app.add_middleware(PagerlessMiddleware, client=c)
    client = TestClient(app, raise_server_exceptions=False)
    assert client.get("/orders/5").status_code == 200
    assert client.get("/orders/0").status_code == 500
    assert client.get("/health").status_code == 200
    assert client.get("/nope/9").status_code == 404
    (err,) = errors(c)
    assert err.route == "GET /orders/{order_id}" and err.status == 500 and err.error.type == "ValueError"
    assert {(m.route, m.status) for m in metrics(c)} == {
        ("GET /orders/{order_id}", 200),
        ("GET /orders/{order_id}", 500),
        ("GET /health", 200),
        ("GET (unmatched)", 404),
    }


def test_fastapi_uses_the_route_path() -> None:
    fastapi = pytest.importorskip("fastapi", reason="fastapi not installed")
    c = make_client()
    app = fastapi.FastAPI()

    @app.get("/users/{user_id}/orders/{order_id}")
    def get(user_id: int, order_id: str) -> dict:  # type: ignore[type-arg]
        if order_id == "bad":
            raise RuntimeError("broken")
        return {"ok": True}

    app.add_middleware(PagerlessMiddleware, client=c)
    client = TestClient(app, raise_server_exceptions=False)
    assert client.get("/users/1/orders/a").status_code == 200
    assert client.get("/users/1/orders/bad").status_code == 500
    (err,) = errors(c)
    assert err.route == "GET /users/{user_id}/orders/{order_id}"
    assert {m.route for m in metrics(c)} == {"GET /users/{user_id}/orders/{order_id}"}


def test_non_http_scopes_pass_through() -> None:
    import asyncio

    seen: List[str] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        seen.append(scope["type"])

    asyncio.run(PagerlessMiddleware(app, make_client())({"type": "lifespan"}, None, None))  # type: ignore[arg-type]
    assert seen == ["lifespan"]


def test_route_of_without_a_router() -> None:
    assert route_of({"method": "GET", "path": "/a/123"}, 200) == "GET /a/:id"
    assert route_of({"method": "GET", "path": "/a/123"}, 404) == "GET (unmatched)"
