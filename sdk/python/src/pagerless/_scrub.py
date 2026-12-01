"""Scrubbing runs inside the app, before anything is queued or sent.

Rules are ordered: the most specific shapes (URL credentials, JWTs, known key formats) run first so
later, broader rules never see half a secret. Same rules as the JS SDK.
"""

from __future__ import annotations

import re
from typing import Callable, List, Optional, Tuple

REDACTED = "[redacted]"

_KNOWN_KEYS = "|".join(
    [
        r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}",
        r"\bwhsec_[A-Za-z0-9+/=]{16,}",
        r"\bsk-ant-[A-Za-z0-9_-]{16,}",
        r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}",
        r"\bgh[pousr]_[A-Za-z0-9]{30,}",
        r"\bgithub_pat_[A-Za-z0-9_]{20,}",
        r"\bglpat-[A-Za-z0-9_-]{20,}",
        r"\bxox[abposr]-[A-Za-z0-9-]{10,}",
        r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        r"\bAIza[0-9A-Za-z_-]{35}",
        r"\bnpm_[A-Za-z0-9]{36}",
        r"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}",
        r"\bhf_[A-Za-z0-9]{30,}",
        r"\bpl_(?:live|test)_[A-Za-z0-9]{8,}",
    ]
)

# Key names whose value is a secret: password=..., "api_key": "...", X-Auth-Token: ...
_SECRET_NAME = (
    r"[A-Za-z0-9_.-]*?(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key"
    r"|private[_-]?key|auth|authorization|cookie|session[_-]?id|sessionid|sid|signature|sig|credentials?|otp)"
)

_IIN = re.compile(r"^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|35|6(?:011|5|4[4-9]))")

_A = re.ASCII


def luhn_valid(digits: str) -> bool:
    """Reports whether a string of digits passes the Luhn checksum."""
    total = 0
    double = False
    for ch in reversed(digits):
        if not "0" <= ch <= "9":
            return False
        d = ord(ch) - 48
        if double:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        double = not double
    return total % 10 == 0


def _card(m: "re.Match[str]") -> Optional[str]:
    digits = re.sub(r"[ -]", "", m.group(0))
    if 13 <= len(digits) <= 19 and _IIN.match(digits) and luhn_valid(digits):
        return "[card]"
    return None


def _secret_pair(m: "re.Match[str]") -> Optional[str]:
    value = m.group(3)
    q = '"' if value.startswith('"') else "'" if value.startswith("'") else ""
    return f"{m.group(1)}{m.group(2)}{q}{REDACTED}{q}"


_RULES: List[Tuple["re.Pattern[str]", Callable[["re.Match[str]"], Optional[str]]]] = [
    # scheme://user:pass@host and scheme://token@host (DB URLs, git remotes, webhook URLs).
    (re.compile(r"(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*://)[^\s/@?#]+@", re.I | _A), lambda m: f"{m.group(1)}{REDACTED}@"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*", _A), lambda m: "[jwt]"),
    (
        re.compile(r"\b(Bearer|Basic|Token|Bot|Digest)\s+[A-Za-z0-9._~+/=-]{8,}", re.I | _A),
        lambda m: f"{m.group(1)} {REDACTED}",
    ),
    (re.compile(_KNOWN_KEYS, _A), lambda m: "[key]"),
    (
        re.compile(r"(?<![A-Za-z0-9_.-])(" + _SECRET_NAME + r")\b([\"']?\s*[:=]\s*)(\"[^\"]*\"|'[^']*'|[^\s\"'&,;)}\]]+)", re.I | _A),
        _secret_pair,
    ),
    (re.compile(r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", _A), lambda m: "[email]"),
    (re.compile(r"(?<![\w.])(?:\d[ -]?){12,18}\d(?![\w.])", _A), _card),
    # Phones: an international "+" number, or a separated 3-3-4 number. Plain digit runs are left
    # alone so IDs, ports, timestamps and line numbers survive.
    (
        re.compile(
            r"(?<![\w+])(?:\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d){5,12}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?!\w)", _A
        ),
        lambda m: "[phone]",
    ),
]


def _apply(text: str, pattern: "re.Pattern[str]", fn: Callable[["re.Match[str]"], Optional[str]]) -> str:
    def sub(m: "re.Match[str]") -> str:
        out = fn(m)
        return m.group(0) if out is None else out

    return pattern.sub(sub, text)


def scrub(text: str) -> str:
    """Redacts secrets and personal data from free text: URL credentials, JWTs, bearer tokens, vendor
    API keys, secret key=value pairs, emails, card numbers (Luhn-checked) and phone numbers."""
    if not text:
        return text
    for pattern, fn in _RULES:
        text = _apply(text, pattern, fn)
    return text


_SENSITIVE_KEY = re.compile(
    r"pass|secret|token|api[_-]?key|auth|cookie|session|signature|credential|private|ssn|card", re.I
)


def is_sensitive_key(key: str) -> bool:
    """Tag keys whose whole value is a secret."""
    return _SENSITIVE_KEY.search(key) is not None

