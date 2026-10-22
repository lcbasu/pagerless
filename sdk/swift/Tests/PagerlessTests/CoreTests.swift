import XCTest
@testable import Pagerless

final class CoreTests: XCTestCase {
    func testCustomEventPayload() throws {
        let h = Harness()
        let core = h.makeCore(options: .init(service: "shop-ios", env: "production"))
        core.start()
        core.setScreen("Cart")
        core.event(title: "Checkout slow for maya@example.com", severity: .log, tags: ["plan": "pro", "token": "abc"])
        h.flush(core)

        let sent = try XCTUnwrap(h.transport.sent.first)
        XCTAssertEqual(sent.url.absoluteString, "https://events.pagerless.dev/v1/events")
        XCTAssertEqual(sent.headers["authorization"], "Bearer pl_pub_test123")
        XCTAssertEqual(sent.headers["content-type"], "application/json")
        XCTAssertEqual(sent.headers["x-pagerless-sdk"], "pagerless-swift/0.1.0")
        let body = String(decoding: sent.body, as: UTF8.self)
        let id = try XCTUnwrap(sent.events.first?["id"] as? String)
        let fp = Fingerprint.custom(title: "Checkout slow for [email]")
        XCTAssertEqual(body, """
        {"events":[{"count":1,"env":"production","fingerprint":"\(fp)","id":"\(id)","release":"1.4.0+112",\
        "route":"Cart","service":"shop-ios","severity":"log","tags":{"app.build":"112","app.version":"1.4.0",\
        "device.model":"iPhone16,2","os":"iOS","os.version":"18.1","plan":"pro","screen":"Cart",\
        "sdk":"pagerless-swift/0.1.0","token":"[redacted]"},"title":"Checkout slow for [email]",\
        "ts":1792670400000,"type":"custom","v":1}]}
        """)
        XCTAssertTrue(id.hasPrefix("evt_"))
        XCTAssertEqual(id.count, 28)
        XCTAssertTrue(core.queued.events.isEmpty)
    }

    func testErrorEventPayload() throws {
        let h = Harness()
        let core = h.makeCore()
        core.start()
        core.breadcrumb("Tapped Pay", category: "note")
        core.request(method: "post", url: URL(string: "https://api.example.com/v1/orders?card=4242")!, status: 502, durationMs: 840)
        core.capture(error: CartError.declined, tags: ["handled": "maybe"], stack: Thread.callStackSymbols)
        h.flush(core)

        let event = try XCTUnwrap(h.transport.sent.first?.events.first)
        XCTAssertEqual(event["type"] as? String, "error")
        XCTAssertEqual(event["env"] as? String, "development") // tests build in Debug
        XCTAssertEqual(event["service"] as? String, "dev.example.shop")
        XCTAssertEqual((event["fingerprint"] as? String)?.count, 32)
        XCTAssertNil(event["route"])
        let error = try XCTUnwrap(event["error"] as? [String: Any])
        XCTAssertEqual(error["type"] as? String, "PagerlessTests.CartError.declined")
        XCTAssertEqual(error["message"] as? String, "declined")
        let stack = try XCTUnwrap(error["stack"] as? String)
        XCTAssertTrue(stack.contains("testErrorEventPayload"), stack)
        XCTAssertFalse(stack.contains("Pagerless.Core"), "SDK frames on top are dropped")
        XCTAssertTrue(stack.hasSuffix("""
        Breadcrumbs (oldest first):
        12:00:00.000  [note] Tapped Pay
        12:00:00.000  [http] POST /v1/orders 502 840ms
        """), stack)
        let tags = try XCTUnwrap(event["tags"] as? [String: String])
        XCTAssertEqual(tags["handled"], "maybe", "user tags win")
        XCTAssertEqual(tags["mechanism"], "capture")
    }

    func testMessagesGroupByText() {
        let h = Harness()
        let core = h.makeCore()
        core.start()
        core.capture(message: "user 41 not found", tags: [:], stack: Thread.callStackSymbols)
        core.capture(message: "user 42 not found", tags: [:], stack: [])
        core.capture(message: "cart empty", tags: [:], stack: Thread.callStackSymbols)
        h.drain(core)
        let fps = core.queued.events.map(\.fingerprint)
        XCTAssertEqual(fps[0], fps[1])
        XCTAssertNotEqual(fps[0], fps[2])
    }

    func testBreadcrumbsKeepLast30AndFitTheStack() {
        let h = Harness()
        let core = h.makeCore()
        core.start()
        for i in 0..<35 { core.breadcrumb("step \(i)", category: "note") }
        core.capture(error: TestError(), tags: [:], stack: Thread.callStackSymbols)
        h.drain(core)
        let stack = core.queued.events[0].error?.stack ?? ""
        XCTAssertFalse(stack.contains("step 4\n"))
        XCTAssertTrue(stack.contains("step 5\n"))
        XCTAssertTrue(stack.hasSuffix("step 34"))

        let crumbs = (0..<30).map { Breadcrumb(ts: 0, category: "note", message: String(repeating: "x", count: 200) + "\($0)") }
        let frames = (0..<300).map { "\($0)  MyApp  0x0000000100abc123  frame\($0)" }.joined(separator: "\n")
        let composed = Stack.compose(frames: frames, breadcrumbs: crumbs)
        XCTAssertLessThanOrEqual(composed.utf16.count, Limits.stack)
        XCTAssertTrue(composed.contains("frame299"), "frames are kept before breadcrumbs")
        XCTAssertTrue(composed.hasSuffix("29"), "the newest breadcrumbs stay")
        XCTAssertFalse(composed.contains("x0\n"), "the oldest breadcrumbs go")

        let huge = (0..<2000).map { "\($0)  MyApp  0x0000000100abc123  frame\($0)" }.joined(separator: "\n")
        let cut = Stack.compose(frames: huge, breadcrumbs: crumbs)
        XCTAssertLessThanOrEqual(cut.utf16.count, Limits.stack)
        XCTAssertTrue(cut.hasPrefix("0  MyApp"))
    }

    func testQueueCapDropsOldestAndReportsDropped() throws {
        let h = Harness()
        let core = h.makeCore(options: .init(maxQueue: 3))
        core.start()
        for i in 0..<5 { core.event(title: "e\(i)", severity: .tell, tags: [:]) }
        h.drain(core)
        XCTAssertEqual(core.queued.events.map(\.title), ["e2", "e3", "e4"])
        XCTAssertEqual(core.queued.dropped, 2)

        h.flush(core)
        let events = try XCTUnwrap(h.transport.sent.first?.events)
        XCTAssertEqual(events.count, 3)
        XCTAssertEqual((events[0]["tags"] as? [String: String])?["dropped"], "2")
        XCTAssertNil((events[1]["tags"] as? [String: String])?["dropped"])
        XCTAssertEqual(core.queued.dropped, 0)
    }

    func testQueueByteCap() {
        var q = EventQueue()
        let big = String(repeating: "a", count: 150_000)
        for i in 0..<5 {
            q.push(WireEvent(id: "evt_\(i)0000000", type: "custom", ts: 0, service: "s", env: "e", title: big), maxEvents: 200)
        }
        XCTAssertLessThanOrEqual(q.byteSize, EventQueue.maxBytes)
        XCTAssertEqual(q.events.map(\.id), ["evt_20000000", "evt_30000000", "evt_40000000"])
        XCTAssertEqual(q.dropped, 2)
    }

    func testQueueSurvivesRestart() {
        let h = Harness()
        let first = h.makeCore()
        first.start()
        first.event(title: "offline", severity: .tell, tags: [:])
        h.drain(first)

        let second = h.makeCore()
        second.start()
        h.drain(second)
        XCTAssertEqual(h.transport.sent.flatMap(\.events).compactMap { $0["title"] as? String }, ["offline"])
    }

    func testOptOutDeletesQueueAndStopsCapture() throws {
        let h = Harness()
        let core = h.makeCore()
        core.start()
        core.event(title: "queued", severity: .tell, tags: [:])
        h.drain(core)
        let storage = Storage(dir: h.dir)
        XCTAssertTrue(FileManager.default.fileExists(atPath: storage.queueFile.path))
        try Data("x".utf8).write(to: storage.crashDir.appendingPathComponent("old.crash"))

        core.setEnabled(false)
        h.drain(core)
        XCTAssertFalse(core.isEnabled)
        XCTAssertFalse(FileManager.default.fileExists(atPath: storage.queueFile.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: storage.crashDir.path))
        core.event(title: "ignored", severity: .tell, tags: [:])
        h.flush(core)
        XCTAssertTrue(h.transport.sent.isEmpty)

        // Remembered on the next launch.
        let next = h.makeCore()
        next.start()
        XCTAssertFalse(next.isEnabled)
        next.setEnabled(true)
        next.event(title: "back", severity: .tell, tags: [:])
        h.flush(next)
        XCTAssertEqual(h.transport.sent.count, 1)
    }

    func testRefusedKeyTurnsOffAndClears() {
        let h = Harness()
        h.transport.responses = [.success(PagerlessResponse(status: 401))]
        let core = h.makeCore()
        core.start()
        core.event(title: "a", severity: .tell, tags: [:])
        h.flush(core)
        XCTAssertEqual(h.transport.sent.count, 1)
        XCTAssertFalse(core.isEnabled)
        XCTAssertTrue(core.queued.events.isEmpty)
        core.event(title: "b", severity: .tell, tags: [:])
        h.flush(core)
        XCTAssertEqual(h.transport.sent.count, 1)
        XCTAssertEqual(h.logs.filter { $0.contains("refused") }.count, 1)
    }

    func testRetryAfterIsHonoured() {
        let h = Harness()
        h.transport.responses = [.success(PagerlessResponse(status: 429, retryAfter: "30"))]
        let core = h.makeCore()
        core.start()
        core.event(title: "a", severity: .tell, tags: [:])
        h.flush(core)
        XCTAssertEqual(h.transport.sent.count, 1)
        XCTAssertEqual(core.queued.events.count, 1)

        h.clock.advance(10)
        h.flush(core)
        XCTAssertEqual(h.transport.sent.count, 1, "waits out Retry-After")
        XCTAssertTrue(h.scheduled.contains { abs($0.0 - 30) < 0.001 }, "a retry is scheduled for when it ends")

        h.clock.advance(21)
        h.flush(core)
        XCTAssertEqual(h.transport.sent.count, 2)
        XCTAssertTrue(core.queued.events.isEmpty)
    }

    func testServerErrorsBackOffAndOtherClientErrorsDrop() {
        let h = Harness()
        h.transport.responses = [
            .failure(URLError(.notConnectedToInternet)),
            .success(PagerlessResponse(status: 400)),
        ]
        let core = h.makeCore()
        core.start()
        core.event(title: "a", severity: .tell, tags: [:])
        h.flush(core)
        XCTAssertEqual(core.queued.events.count, 1, "kept after a network error")
        h.clock.advance(301)
        h.flush(core)
        XCTAssertEqual(h.transport.sent.count, 2)
        XCTAssertTrue(core.queued.events.isEmpty, "dropped after a 400")
        XCTAssertEqual(core.queued.dropped, 1)
    }

    func testBackoffMath() {
        XCTAssertEqual(Backoff.delay(failures: 1, random: 0), 0.5)
        XCTAssertEqual(Backoff.delay(failures: 4, random: 0.5), 4)
        XCTAssertEqual(Backoff.delay(failures: 30, random: 1), 300)
        let now = Date(timeIntervalSince1970: 1_792_670_400)
        XCTAssertEqual(Backoff.retryAfter("Thu, 22 Oct 2026 12:01:00 GMT", now: now), 60)
        XCTAssertEqual(Backoff.retryAfter("9999", now: now), 300)
        XCTAssertNil(Backoff.retryAfter("soon", now: now))
    }

    func testServerKeyWarnsOnce() {
        let h = Harness()
        let core = h.makeCore(key: ["pl", "live", "abcdef123456"].joined(separator: "_"))
        core.start()
        core.start()
        for _ in 0..<3 { core.event(title: "x", severity: .tell, tags: [:]) }
        h.flush(core)
        XCTAssertEqual(h.logs.filter { $0.contains("server key") }.count, 1)
        XCTAssertEqual(h.transport.sent.count, 1, "still sends")
    }

    func testTagLimits() {
        var many: [String: String] = [:]
        for i in 0..<80 { many["k\(i)"] = String(repeating: "v", count: 400) }
        many[String(repeating: "x", count: 100)] = "long key"
        let h = Harness()
        let core = h.makeCore()
        core.start()
        core.event(title: "t", severity: .tell, tags: many)
        h.drain(core)
        let tags = core.queued.events[0].tags ?? [:]
        XCTAssertEqual(tags.count, Limits.tagCount - 1)
        XCTAssertEqual(tags["sdk"], "pagerless-swift/0.1.0")
        XCTAssertTrue(tags.keys.allSatisfy { $0.count <= 64 })
        XCTAssertTrue(tags.values.allSatisfy { $0.count <= 256 })
    }
}
