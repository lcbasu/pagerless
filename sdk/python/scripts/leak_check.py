#!/usr/bin/env python3
"""Leak check for the published `pagerless` Python package. Runs on the built wheel and sdist before
upload (make publish-sdk-python) and fails on anything internal: internal names and notes, schema
code beyond the wire contract, links to anywhere but pagerless.dev and PyPI, bytecode, repository URLs.
Same markers as the JS SDK's scripts/leak-check.mjs (a test keeps them equal).

    python scripts/leak_check.py dist/*.whl dist/*.tar.gz
"""

from __future__ import annotations

import re
import sys
import tarfile
import zipfile
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence

# Internal names and notes that must never ship.
MARKERS: Sequence["re.Pattern[str]"] = [
    re.compile(r"AccountDO"),
    re.compile(r"DirectoryDO"),
    re.compile(r"pl-prod"),
    re.compile(r"pl-staging"),
    re.compile(r"workers\.dev"),
    re.compile(r"\bFloor\b"),
    re.compile(r"PRESETS"),
    re.compile(r"policy engine", re.I),
    re.compile(r"system prompt", re.I),
    re.compile(r"walkthrough", re.I),
    re.compile(r"bug #\d", re.I),
    re.compile(r"\b[DP]-\d+\b"),
    re.compile(r"\bDecision \d+\b"),
    re.compile(r"proofsource", re.I),
    re.compile(r"kovoslabs", re.I),
    re.compile(r"mayasshop", re.I),
    re.compile(r"lokesh", re.I),
]

# Hosts any shipped file may link to.
ALLOWED_HOST = re.compile(r"(^|\.)pagerless\.dev$|^(pypi\.org|files\.pythonhosted\.org)$|(^|\.)(test|example)$|^localhost(:\d+)?$")

# Snake_case literals the SDK sends on purpose: the public wire contract's own field names.
WIRE_FIELDS = {"window_s"}

# The MIT copyright line names the owner, and must: it is the one allowed mention.
COPYRIGHT = re.compile(r"^Copyright \(c\) \d{4} .+$", re.M)
URL = re.compile(r"https?://([^/\s)\"'`>\]]+)")
PROJECT_URL = re.compile(r"^Project-URL: (.+)$", re.M)


def schema_fingerprints(schema_src: Path) -> List[str]:
    """Snake_case string literals from the schema's internal modules ("payments_failing",
    "undo_update"): if one shows up in the package, schema code was copied in."""
    own: set = set()  # type: ignore[type-arg]
    for f in sorted(schema_src.glob("*.ts")):
        if f.name.endswith(".test.ts") or f.name == "cli.ts":
            continue
        own.update(re.findall(r'"([a-z][a-z0-9]*(?:_[a-z0-9]+)+)"', f.read_text("utf-8")))
    return sorted(l for l in own if len(l) >= 8 and l not in WIRE_FIELDS)


def read_archive(path: Path) -> Dict[str, bytes]:
    files: Dict[str, bytes] = {}
    if path.suffix == ".whl" or path.suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            for name in z.namelist():
                if not name.endswith("/"):
                    files[name] = z.read(name)
    elif path.name.endswith(".tar.gz"):
        with tarfile.open(path, "r:gz") as t:
            for m in t.getmembers():
                if m.isfile():
                    fh = t.extractfile(m)
                    if fh is not None:
                        files[m.name] = fh.read()
    else:
        raise ValueError(f"not a wheel or sdist: {path}")
    return files


def check_files(files: Dict[str, bytes], fingerprints: Iterable[str] = ()) -> List[str]:
    """Every problem in one archive's files, as "file: what". Empty means clean."""
    findings: List[str] = []
    fps = list(fingerprints)
    for name, data in sorted(files.items()):
        if name.endswith((".pyc", ".pyo")) or "__pycache__/" in name:
            findings.append(f"{name}: compiled bytecode in the package")
            continue
        if name.endswith(".map"):
            findings.append(f"{name}: source map in the package")
            continue
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            findings.append(f"{name}: binary file in the package")
            continue
        base = name.rsplit("/", 1)[-1]
        if base.startswith("LICENSE"):
            text = COPYRIGHT.sub("", text)
        for marker in MARKERS:
            m = marker.search(text)
            if m:
                findings.append(f'{name}: internal marker "{m.group(0)}"')
        for m in URL.finditer(text):
            if not ALLOWED_HOST.search(m.group(1)):
                findings.append(f"{name}: link to {m.group(1)}")
        if base in ("METADATA", "PKG-INFO"):
            for m in PROJECT_URL.finditer(text):
                label = m.group(1).split(",", 1)[0].strip().lower()
                if label != "homepage":
                    findings.append(f"{name}: project URL {label!r} (only the homepage is public)")
        if name.endswith(".py"):
            for f in fps:
                if f'"{f}"' in text or f"'{f}'" in text:
                    findings.append(f'{name}: schema code beyond the wire contract ("{f}")')
                    break
    return findings


def check(paths: Sequence[Path], schema_src: Optional[Path] = None) -> List[str]:
    fps = schema_fingerprints(schema_src) if schema_src is not None and schema_src.is_dir() else []
    findings: List[str] = []
    for p in paths:
        files = read_archive(p)
        if not any(n.endswith("pagerless/__init__.py") for n in files):
            findings.append(f"{p.name}: no pagerless package inside")
        findings.extend(f"{p.name}: {f}" for f in check_files(files, fps))
    return findings


def main(argv: Sequence[str]) -> int:
    if not argv:
        print("usage: leak_check.py <wheel-or-sdist>...", file=sys.stderr)
        return 2
    here = Path(__file__).resolve().parent
    schema = here.parent.parent.parent / "packages" / "schema" / "src"
    paths = [Path(a) for a in argv]
    findings = check(paths, schema)
    if findings:
        print(f"Leak check FAILED ({len(findings)}):\n  " + "\n  ".join(findings), file=sys.stderr)
        return 1
    print(f"Leak check passed ({', '.join(p.name for p in paths)}): no internal names, schema internals, bytecode or foreign links.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
