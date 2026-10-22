"""Stack frames and the stable grouping key (same algorithm as the Go SDK)."""

from __future__ import annotations

import hashlib
import os
import sys
import sysconfig
from dataclasses import dataclass
from types import FrameType, TracebackType
from typing import Iterable, List, Optional, Tuple

# How many in-app frames feed the grouping key.
FINGERPRINT_FRAMES = 5
MAX_STACK_FRAMES = 64

_SDK_DIR = os.path.dirname(os.path.abspath(__file__)) + os.sep

# Frames that are never the cause: the standard library and the plumbing below user handlers.
_FRAMEWORK_MODULES = (
    "pagerless",
    "flask",
    "werkzeug",
    "django",
    "starlette",
    "fastapi",
    "anyio",
    "asgiref",
    "uvicorn",
    "gunicorn",
    "celery",
    "kombu",
    "billiard",
    "awslambdaric",
    "bootstrap",
)


def _stdlib_dirs() -> Tuple[str, ...]:
    dirs = set()
    for key in ("stdlib", "platstdlib"):
        try:
            p = sysconfig.get_paths().get(key)
        except Exception:  # pragma: no cover - broken sysconfig must never break the app
            p = None
        if p:
            dirs.add(os.path.realpath(p) + os.sep)
            dirs.add(os.path.abspath(p) + os.sep)
    return tuple(dirs)


_STDLIB = _stdlib_dirs()


@dataclass(frozen=True)
class Frame:
    function: str  # module-qualified, e.g. "shop.pay.charge" or "shop.views.Checkout.post"
    file: str
    line: int


def _frame_of(f: FrameType, line: int) -> Frame:
    code = f.f_code
    name = getattr(code, "co_qualname", code.co_name)
    module = f.f_globals.get("__name__")
    fn = f"{module}.{name}" if isinstance(module, str) and module else name
    return Frame(function=fn, file=code.co_filename, line=line)


def frames_from_traceback(tb: Optional[TracebackType]) -> List[Frame]:
    """The traceback's frames, innermost (the raise) first."""
    out: List[Frame] = []
    while tb is not None:
        out.append(_frame_of(tb.tb_frame, tb.tb_lineno))
        tb = tb.tb_next
    out.reverse()
    return out[:MAX_STACK_FRAMES]


def frames_here(skip: int = 0) -> List[Frame]:
    """The current call stack, innermost first, starting at the first frame outside the SDK."""
    try:
        f: Optional[FrameType] = sys._getframe(skip + 1)
    except ValueError:
        return []
    out: List[Frame] = []
    top = True
    while f is not None and len(out) < MAX_STACK_FRAMES:
        if top and is_sdk(f.f_code.co_filename):
            f = f.f_back
            continue
        top = False
        out.append(_frame_of(f, f.f_lineno))
        f = f.f_back
    return out


def is_sdk(file: str) -> bool:
    return os.path.abspath(file).startswith(_SDK_DIR)


def is_framework(fr: Frame) -> bool:
    file = fr.file
    if file.startswith("<"):  # <frozen importlib._bootstrap>, <string>
        return True
    if is_sdk(file):
        return True
    path = os.path.abspath(file)
    if path.startswith(_STDLIB) and "site-packages" not in path and "dist-packages" not in path:
        return True
    top = fr.function.split(".", 1)[0]
    return top in _FRAMEWORK_MODULES


def fingerprint(kind: str, err_type: str, route: str, frames: Iterable[Frame]) -> str:
    """Error type + top in-app frames + route. Line numbers and messages are left out on purpose:
    they change with unrelated edits and carry per-request data, which would split one problem."""
    h = hashlib.sha256()
    for part in (kind, err_type, route):
        h.update(part.encode("utf-8"))
        h.update(b"\x00")
    used = 0
    for fr in frames:
        if used == FINGERPRINT_FRAMES:
            break
        if is_framework(fr):
            continue
        h.update(fr.function.encode("utf-8"))
        h.update(b"\x00")
        h.update(os.path.basename(fr.file).encode("utf-8"))
        h.update(b"\x00")
        used += 1
    return h.hexdigest()[:32]


def format_frames(frames: List[Frame]) -> str:
    """Frames (innermost first) as a Python traceback body (outermost first)."""
    return "".join(f'  File "{fr.file}", line {fr.line}, in {fr.function}\n' for fr in reversed(frames))


def type_name(exc_type: type) -> str:
    """ValueError, or a module-qualified name for anything outside builtins."""
    module = getattr(exc_type, "__module__", "")
    name = getattr(exc_type, "__qualname__", exc_type.__name__)
    if not module or module == "builtins":
        return str(name)
    return f"{module}.{name}"
