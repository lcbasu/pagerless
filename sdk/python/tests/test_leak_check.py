from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "scripts"))

leak_check = pytest.importorskip("leak_check", reason="scripts/ is not shipped in the sdist")
JS_CHECK = HERE.parent.parent / "js" / "scripts" / "leak-check.mjs"


def test_markers_match_the_js_sdk() -> None:
    if not JS_CHECK.exists():
        pytest.skip("JS SDK not next to this one")
    block = JS_CHECK.read_text().split("export const MARKERS = [", 1)[1].split("];", 1)[0]
    js = re.findall(r"/(.+?)/(i?),", block)
    ours = [(m.pattern, "i" if m.flags & re.I else "") for m in leak_check.MARKERS]
    assert ours == js


def test_clean_package_passes() -> None:
    files = {
        "pagerless/__init__.py": b'"""Wake the right person. https://pagerless.dev"""\nX = "window_s"\n',
        "pagerless-0.1.0.dist-info/METADATA": b"Name: pagerless\nProject-URL: Homepage, https://pagerless.dev\n",
        "pagerless-0.1.0.dist-info/licenses/LICENSE": b"MIT License\n\nCopyright (c) 2026 Lokesh Basu\n",
    }
    assert leak_check.check_files(files, ["payments_failing"]) == []


@pytest.mark.parametrize(
    "name,content,finding",
    [
        ("pagerless/x.py", b"# see AccountDO\n", 'internal marker "AccountDO"'),
        ("pagerless/x.py", b"# per D-12\n", 'internal marker "D-12"'),
        ("README.md", b"see https://github.com/someone/repo\n", "link to github.com"),
        ("pagerless/x.py", b'K = "payments_failing"\n', "schema code beyond the wire contract"),
        ("pagerless/__pycache__/x.cpython-39.pyc", b"\x00", "compiled bytecode"),
        ("PKG-INFO", b"Project-URL: Repository, https://pagerless.dev/x\n", "project URL 'repository'"),
        ("README.md", b"mail lokesh about it\n", 'internal marker "lokesh"'),
    ],
)
def test_findings(name: str, content: bytes, finding: str) -> None:
    out = leak_check.check_files({name: content}, ["payments_failing"])
    assert any(finding in f for f in out), out


def test_check_reads_wheels(tmp_path: Path) -> None:
    whl = tmp_path / "pagerless-0.1.0-py3-none-any.whl"
    with zipfile.ZipFile(whl, "w") as z:
        z.writestr("pagerless/__init__.py", "# pl-prod\n")
    assert leak_check.check([whl]) == [f'{whl.name}: pagerless/__init__.py: internal marker "pl-prod"']
