from __future__ import annotations

import json
import os

from pagerless._fingerprint import Frame, fingerprint, frames_from_traceback, frames_here, is_framework, type_name


def fail(n: int) -> None:
    raise ValueError(f"order {n} failed")


def caught(fn: object) -> BaseException:
    try:
        fn()  # type: ignore[operator]
    except Exception as e:
        return e
    raise AssertionError("did not raise")


def test_same_call_site_groups_whatever_the_message() -> None:
    a = caught(lambda: fail(1))
    b = caught(lambda: fail(2))
    fa = fingerprint("error", "ValueError", "", frames_from_traceback(a.__traceback__))
    fb = fingerprint("error", "ValueError", "", frames_from_traceback(b.__traceback__))
    assert fa == fb and len(fa) == 32


def test_line_numbers_do_not_change_the_fingerprint() -> None:
    a = [Frame("shop.pay.charge", "/app/shop/pay.py", 10)]
    b = [Frame("shop.pay.charge", "/srv/other/shop/pay.py", 99)]
    assert fingerprint("error", "ValueError", "", a) == fingerprint("error", "ValueError", "", b)


def test_type_route_and_function_split_groups() -> None:
    base = [Frame("shop.pay.charge", "/app/shop/pay.py", 10)]
    f = fingerprint("error", "ValueError", "POST /checkout", base)
    assert f != fingerprint("error", "KeyError", "POST /checkout", base)
    assert f != fingerprint("error", "ValueError", "POST /refund", base)
    assert f != fingerprint("error", "ValueError", "POST /checkout", [Frame("shop.pay.refund", "/app/shop/pay.py", 10)])


def test_framework_and_stdlib_frames_are_skipped() -> None:
    app = Frame("shop.views.checkout", "/app/shop/views.py", 5)
    stdlib = Frame("json.decoder.raw_decode", json.decoder.__file__, 1)
    flask = Frame("flask.app.Flask.dispatch_request", "/venv/site-packages/flask/app.py", 1)
    assert is_framework(stdlib) and is_framework(flask) and not is_framework(app)
    assert fingerprint("error", "E", "", [stdlib, app, flask]) == fingerprint("error", "E", "", [app])


def test_traceback_frames_are_innermost_first_with_qualified_names() -> None:
    e = caught(lambda: fail(1))
    frames = frames_from_traceback(e.__traceback__)
    assert frames[0].function.endswith("fail")
    assert os.path.basename(frames[0].file) == "test_fingerprint.py"


def test_frames_here_starts_at_the_caller() -> None:
    frames = frames_here()
    assert frames[0].function.endswith("test_frames_here_starts_at_the_caller")


class CardError(Exception):
    pass


def test_type_name() -> None:
    assert type_name(ValueError) == "ValueError"
    assert type_name(CardError) == "test_fingerprint.CardError"
