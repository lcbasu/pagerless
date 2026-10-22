"""Flask: request metrics per URL rule and the exceptions Flask turns into 500s.

    import pagerless, pagerless.flask
    pagerless.init()
    pagerless.flask.init_app(app)
"""

from __future__ import annotations

from typing import Any, Optional

import pagerless

from ._client import Client
from ._http import ROUTE_KEY
from .wsgi import PagerlessMiddleware, route_of


def init_app(app: Any, client: Optional[Client] = None) -> None:
    from flask import got_request_exception, request

    app.wsgi_app = PagerlessMiddleware(app.wsgi_app, client)

    def _pagerless_route() -> None:
        rule = request.url_rule
        if rule is not None:
            request.environ[ROUTE_KEY] = rule.rule

    app.before_request(_pagerless_route)

    def on_exception(sender: Any, exception: BaseException, **_: Any) -> None:
        c = client or pagerless.get_client()
        c.capture(exception, route=route_of(request.environ, 500), status=500)

    got_request_exception.connect(on_exception, app, weak=False)
