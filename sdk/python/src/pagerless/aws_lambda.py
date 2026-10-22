"""AWS Lambda: reports a handler's exception and sends everything before the invocation returns
(Lambda freezes the process right after, so nothing may be left in the buffer).

    import pagerless.aws_lambda

    @pagerless.aws_lambda.handler
    def handle(event, context): ...

Starts the client from the environment on first use when init() wasn't called.
"""

from __future__ import annotations

import functools
import inspect
from typing import Any, Callable, Dict, TypeVar, cast

import pagerless

from ._client import Client

# Lambda's own timeout still applies; keep the flush well inside a short one.
FLUSH_TIMEOUT_S = 2.0

F = TypeVar("F", bound=Callable[..., Any])


def _client() -> Client:
    c = pagerless.get_client()
    if not c.enabled:
        c = pagerless.init()
    return c


def _tags(context: Any) -> Dict[str, str]:
    tags: Dict[str, str] = {}
    for attr, tag in (("function_name", "function"), ("function_version", "version"), ("aws_request_id", "request_id")):
        v = getattr(context, attr, None)
        if isinstance(v, str) and v:
            tags[tag] = v
    return tags


def handler(fn: F) -> F:
    """Wraps a Lambda handler (sync or async). The exception is re-raised after it is reported."""
    if inspect.iscoroutinefunction(fn):

        @functools.wraps(fn)
        async def run_async(event: Any, context: Any = None, *args: Any, **kwargs: Any) -> Any:
            c = _client()
            try:
                return await fn(event, context, *args, **kwargs)
            except Exception as e:
                c.capture(e, tags=_tags(context))
                raise
            finally:
                c.flush(FLUSH_TIMEOUT_S)

        return cast(F, run_async)

    @functools.wraps(fn)
    def run(event: Any, context: Any = None, *args: Any, **kwargs: Any) -> Any:
        c = _client()
        try:
            return fn(event, context, *args, **kwargs)
        except Exception as e:
            c.capture(e, tags=_tags(context))
            raise
        finally:
            c.flush(FLUSH_TIMEOUT_S)

    return cast(F, run)
