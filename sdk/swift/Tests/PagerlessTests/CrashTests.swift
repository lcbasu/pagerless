import XCTest
@testable import Pagerless

final class CrashTests: XCTestCase {
    func testSignalFileFromLastLaunchIsSentAndDeleted() throws {
        let h = Harness()
        let storage = Storage(dir: h.dir)
        try storage.prepare()
        let image = MainImage(name: "MyApp", uuid: "3F2A0000-0000-0000-0000-000000000001", loadAddress: 0x1_0000_0000, textSize: 0x10_0000)
        let file = CrashFile.header(release: "1.3.0+100", image: image)
            + "signal 11\nts 1792670000000\n0x0000000180001000\n0x0000000100004000\n0x0000000100008000\n"
        let url = storage.crashDir.appendingPathComponent("signal-1.crash")
        try Data(file.utf8).write(to: url)

        let core = h.makeCore()
        core.start()
        h.drain(core)
        h.flush(core)

        let events = h.transport.sent.flatMap(\.events)
        XCTAssertEqual(events.count, 1)
        let e = try XCTUnwrap(events.first)
        XCTAssertEqual(e["release"] as? String, "1.3.0+100", "the release that crashed")
        XCTAssertEqual(e["ts"] as? Int, 1_792_670_000_000)
        let error = try XCTUnwrap(e["error"] as? [String: Any])
        XCTAssertEqual(error["type"] as? String, "SIGSEGV")
        let stack = try XCTUnwrap(error["stack"] as? String)
        XCTAssertTrue(stack.contains("MyApp  0x0000000100004000  0x100000000 + 16384"), stack)
        XCTAssertTrue(stack.contains("Image: MyApp 3F2A0000-0000-0000-0000-000000000001"), stack)
        let tags = try XCTUnwrap(e["tags"] as? [String: String])
        XCTAssertEqual(tags["handled"], "no")
        XCTAssertEqual(tags["mechanism"], "signal")
        // No usable names: the fingerprint falls back to the message.
        XCTAssertEqual(
            e["fingerprint"] as? String,
            Fingerprint.error(type: "SIGSEGV", frames: [], message: "Bad memory access (segmentation fault)")
        )
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func testSignalWriterRoundTrip() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pl-crash-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("signal-test.crash")
        let image = try XCTUnwrap(MainImage.current())
        Crash.prepare(path: url, header: CrashFile.header(release: "2.0+7", image: image))
        Crash.writeSignalReport(SIGTRAP)
        Crash.disarm()

        let report = try XCTUnwrap(CrashFile.parse(String(contentsOf: url, encoding: .utf8)))
        XCTAssertEqual(report.signal, SIGTRAP)
        XCTAssertEqual(report.release, "2.0+7")
        XCTAssertEqual(report.image, image)
        XCTAssertGreaterThan(report.addresses.count, 2)
        XCTAssertGreaterThan(report.ts, 1_700_000_000_000)

        // Same build: addresses become names through the current image.
        let lookups = CrashFile.frames(for: report, current: image) { addr in ("sym_\(addr)", 0) }
        XCTAssertTrue(lookups.contains { $0.symbol?.hasPrefix("sym_") == true } || report.addresses.allSatisfy {
            $0 < image.loadAddress || $0 - image.loadAddress >= image.textSize
        })
        // Another build: no names, only image + offset.
        var other = image
        other.uuid = "00000000-0000-0000-0000-000000000000"
        XCTAssertTrue(CrashFile.frames(for: report, current: other).allSatisfy { $0.rawSymbol == nil })
    }

    func testSymbolsForSameBuild() {
        let image = MainImage(name: "MyApp", uuid: "U", loadAddress: 0x1000, textSize: 0x1000)
        let report = CrashFile.SignalReport(signal: SIGABRT, ts: 0, release: nil, image: image, addresses: [0x1100, 0x9000])
        let current = MainImage(name: "MyApp", uuid: "U", loadAddress: 0x5000, textSize: 0x1000)
        var asked: [UInt64] = []
        let frames = CrashFile.frames(for: report, current: current) { addr in
            asked.append(addr)
            return ("$s5MyApp4CartV3payyyKF", 16)
        }
        XCTAssertEqual(asked, [0x5100])
        XCTAssertEqual(frames[0].symbol, "MyApp.Cart.pay() throws -> ()")
        XCTAssertEqual(frames[1].image, "?")
        XCTAssertEqual(Frames.fingerprintParts(frames, appImages: ["MyApp"]).count, 1)
    }

    func testUnreadableCrashFilesAreDeleted() throws {
        let h = Harness()
        let storage = Storage(dir: h.dir)
        try storage.prepare()
        let url = storage.crashDir.appendingPathComponent("signal-2.crash")
        try Data("not a report".utf8).write(to: url)
        let core = h.makeCore()
        core.start()
        h.drain(core)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertTrue(core.queued.events.isEmpty)
    }

    func testExceptionReportIsSentOnNextLaunch() throws {
        let h = Harness()
        let first = h.makeCore()
        first.start()
        h.drain(first)
        first.setScreen("Checkout")
        first.writeExceptionReport(NSException(name: .invalidArgumentException, reason: "bad card 4242 4242 4242 4242", userInfo: nil))
        XCTAssertEqual(Storage(dir: h.dir).crashFiles().count, 1)

        let second = h.makeCore()
        second.start()
        h.drain(second)
        h.flush(second)
        let e = try XCTUnwrap(h.transport.sent.first?.events.first)
        let error = try XCTUnwrap(e["error"] as? [String: Any])
        XCTAssertEqual(error["type"] as? String, "NSInvalidArgumentException")
        XCTAssertEqual(error["message"] as? String, "bad card [card]")
        XCTAssertEqual(e["route"] as? String, "Checkout")
        XCTAssertEqual((e["tags"] as? [String: String])?["mechanism"], "nsexception")
        XCTAssertTrue(Storage(dir: h.dir).crashFiles().isEmpty)
    }
}
