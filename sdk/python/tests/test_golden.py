"""Pins the exact JSON sent to ingest. Same inputs as the Go SDK's golden test, so the payloads (ids,
fingerprints, scrubbing, windows) match field for field; only the stack text is Python-shaped."""

from __future__ import annotations

import json
import os
from pathlib import Path

from conftest import FakeClock, make_client

from pagerless._fingerprint import Frame, format_frames
from pagerless._wire import encode_batch

HERE = Path(__file__).parent
GOLDEN = HERE / "testdata" / "golden_batch.json"
GO_GOLDEN = HERE.parent.parent / "go" / "testdata" / "golden_batch.json"


def build_payload() -> bytes:
    clock = FakeClock()
    c = make_client(clock=clock)
    c._queue.clear()  # drop the init heartbeat and deploy marker so the test starts empty
    frames = [Frame(function="shop/pay.Charge", file="/src/shop/pay/charge.go", line=42)]
    c._capture_error(
        "*stripe.CardError",
        "card 4242 4242 4242 4242 declined for maya@example.com",
        frames,
        format_frames(frames),
        route="POST /checkout",
        status=502,
        tags={"plan": "pro", "api_key": "sk_live_x"},
    )
    c.event("Refunds paused", "tell", {"by": "ops"})
    c.deploy("2026.10.22-2")
    c.record_request("POST /checkout", 502, 120)
    c.record_request("POST /checkout", 502, 80)
    clock.add(10)
    c._flush_window()
    c._enqueue_heartbeat()
    return encode_batch(c._pending(), indent=2) + b"\n"


def test_payload_golden() -> None:
    got = build_payload()
    if os.environ.get("UPDATE_GOLDEN") == "1":
        GOLDEN.write_bytes(got)
    assert got.decode() == GOLDEN.read_text()


def test_payload_matches_go_sdk() -> None:
    """Cross-SDK parity: identical to the Go golden except the stack text."""
    if not GO_GOLDEN.exists():  # the published sdist has no Go SDK next to it
        return
    ours = json.loads(build_payload())
    go = json.loads(GO_GOLDEN.read_text())
    for ev in ours["events"] + go["events"]:
        if "error" in ev:
            ev["error"].pop("stack", None)
    assert ours == go
