"""Same cases as the JS SDK's scrub tests."""

from __future__ import annotations

import pytest

from pagerless import scrub
from pagerless._scrub import luhn_valid
from pagerless._wire import clean_tags

# Fake credentials, assembled at runtime so secret scanners don't flag the test file.
stripe_key = "_".join(["sk", "live", "51HxYzAbCdEfGhIjKlMn0123"])
restricted = "_".join(["rk", "test", "51HxYzAbCdEfGhIjKlMn0123"])
openai = "sk-proj-" + "Ab3dEf6hIj9lMn2pQr5tUv8x"
anthropic = "sk-ant-api03-" + "Ab3dEf6hIj9lMn2pQr5tUv8xYz"
github = "ghp_" + "A" * 36
aws = "AKIA" + "IOSFODNN7EXAMPLE"
slack = "xoxb-" + "1234567890-abcdefghij"
pl_key = "_".join(["pl", "live", "8f2ca91b77d0"])
jwt = "eyJhbGciOiJIUzI1NiJ9." + "eyJzdWIiOiIxMjM0NTY3ODkwIn0" + "." + "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"

CASES = [
    ("stripe secret key", f"Stripe auth failed with {stripe_key}", "Stripe auth failed with [key]"),
    ("stripe restricted key", f"key {restricted} rejected", "key [key] rejected"),
    ("openai key", f"OpenAI: invalid {openai}", "OpenAI: invalid [key]"),
    ("anthropic key", f"x {anthropic} y", "x [key] y"),
    ("github token", f"push with {github}", "push with [key]"),
    ("aws access key", f"creds {aws} denied", "creds [key] denied"),
    ("slack token", f"slack {slack}", "slack [key]"),
    ("pagerless key", f"ingest {pl_key}", "ingest [key]"),
    ("jwt", f"token expired: {jwt}", "token expired: [jwt]"),
    ("bearer header", "Authorization: Bearer abc.def-ghi_jkl123", "Authorization: [redacted] [redacted]"),
    ("bearer inline", "sent Bearer abcdefghijklmnop to api", "sent Bearer [redacted] to api"),
    (
        "password in db url",
        "connect postgres://admin:hunter2@db.internal:5432/shop failed",
        "connect postgres://[redacted]@db.internal:5432/shop failed",
    ),
    (
        "token in git url",
        "fetch https://x-access-token:abc123@github.com/o/r.git",
        "fetch https://[redacted]@github.com/o/r.git",
    ),
    (
        "password query param",
        "GET /login?user=maya&password=hunter2&next=/",
        "GET /login?user=maya&password=[redacted]&next=/",
    ),
    ("api_key query param", "https://api.x.dev/v1?api_key=abc123def&q=1", "https://api.x.dev/v1?api_key=[redacted]&q=1"),
    ("json secret", '{"client_secret": "s3cr3t value", "ok": true}', '{"client_secret": "[redacted]", "ok": true}'),
    ("python dict secret", "{'password': 'hunter2', 'user': 'bob'}", "{'password': '[redacted]', 'user': 'bob'}"),
    ("assignment", "DB_PASSWORD=hunter2 not accepted", "DB_PASSWORD=[redacted] not accepted"),
    ("email", "no account for maya.lee+shop@example.co.uk", "no account for [email]"),
    ("visa with spaces", "card 4242 4242 4242 4242 declined", "card [card] declined"),
    ("mastercard dashes", "card 5555-5555-5555-4444 declined", "card [card] declined"),
    ("amex", "card 378282246310005 declined", "card [card] declined"),
    ("us phone", "call (415) 555-0132 now", "call [phone] now"),
    ("intl phone", "sms to +44 20 7946 0958 failed", "sms to [phone] failed"),
    ("e164 phone", "sms to +14155550132 failed", "sms to [phone] failed"),
]

KEEP = [
    ("epoch ms", "at 1792670400000 ms"),
    ("luhn-invalid card-like number", "order 4242 4242 4242 4241"),
    ("traceback line", '  File "/app/shop/pay.py", line 41, in charge'),
    ("version strings", "django 4.2.30 python 3.12.4"),
    ("dates and times", "2026-10-22 03:08:11"),
    ("plain ids", "order 1234567 not found"),
    ("author is not auth", "author=maya"),
    ("ports and ips", "connection refused 127.0.0.1:5432"),
    ("uuid", "id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc"),
    ("empty", ""),
]


@pytest.mark.parametrize("name,given,want", CASES, ids=[c[0] for c in CASES])
def test_redacts(name: str, given: str, want: str) -> None:
    assert scrub(given) == want


@pytest.mark.parametrize("name,given", KEEP, ids=[k[0] for k in KEEP])
def test_keeps(name: str, given: str) -> None:
    assert scrub(given) == given


def test_scrubs_secrets_inside_tracebacks() -> None:
    tb = 'Traceback (most recent call last):\n  File "/app/auth.py", line 3, in login\nValueError: no user maya@example.com'
    assert scrub(tb).endswith("ValueError: no user [email]")
    assert '"/app/auth.py", line 3' in scrub(tb)


def test_tags_drop_sensitive_values_and_scrub_the_rest() -> None:
    assert clean_tags({"api_key": "abc", "Authorization": "x", "plan": "pro", "user": "maya@example.com", "n": 3}) == {
        "api_key": "[redacted]",
        "Authorization": "[redacted]",
        "plan": "pro",
        "user": "[email]",
        "n": "3",
    }


def test_tags_are_bounded() -> None:
    tags = clean_tags({f"k{i}": "v" for i in range(80)})
    assert tags is not None and len(tags) == 50
    long = clean_tags({"x" * 100: "é" * 1000})
    assert long is not None
    (k, v), = long.items()
    assert len(k) == 64 and len(v) == 256


def test_luhn() -> None:
    assert luhn_valid("4242424242424242")
    assert not luhn_valid("4242424242424241")
    assert luhn_valid("378282246310005")
    assert not luhn_valid("12a4")


HOSTILE = [
    "s" * 100_000,
    "s." * 50_000,
    "a-" * 50_000,
    "1" * 100_000,
    "x_" * 50_000,
    "a+" * 50_000,
]


def test_scrub_is_linear_on_long_runs() -> None:
    # Scrubbing runs inside the app. Patterns that rescanned a run of letters from every position took
    # seconds on one long word and blocked the app; each must only start where a run starts.
    import time

    started = time.perf_counter()
    for s in HOSTILE:
        assert scrub(s) == s
    assert time.perf_counter() - started < 2.0


def test_secrets_after_a_long_run_are_still_redacted() -> None:
    run = "s" * 20_000
    assert scrub(f"{run} maya@example.com") == f"{run} [email]"
    assert scrub(f"{run}.password=hunter2") == f"{run}.password=[redacted]"
    assert scrub(f"{run} postgres://app:pw@db.internal/x") == f"{run} postgres://[redacted]@db.internal/x"
