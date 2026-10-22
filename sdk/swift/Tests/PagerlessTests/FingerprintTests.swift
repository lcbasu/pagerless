import XCTest
@testable import Pagerless

final class FingerprintTests: XCTestCase {
    func testMatchesTheOtherSDKs() {
        // Same bytes as the Go, Python and JS device fingerprints (checked with hashlib).
        let parts = [
            Fingerprint.Part(fn: "MyApp.Cart.pay() throws -> ()", file: "MyApp"),
            Fingerprint.Part(fn: "MyApp.CheckoutView.buy() -> ()", file: "MyApp"),
        ]
        XCTAssertEqual(
            Fingerprint.error(type: "MyApp.CartError.declined", frames: parts, message: "ignored"),
            "be5e89dcb8ab20bc27a79e675d74a8a5"
        )
        XCTAssertEqual(
            Fingerprint.error(type: "SIGSEGV", frames: [], message: "user 41 not found \"maya\""),
            "991d1a8b33e0b74d6cdc4127daaed943"
        )
        XCTAssertEqual(Fingerprint.custom(title: "Checkout slow"), "991916ef4ad2ce8d5a435e12f6934472")
    }

    func testNormalizeMessage() {
        XCTAssertEqual(Fingerprint.normalizeMessage("user 41 not found"), "user <n> not found")
        XCTAssertEqual(Fingerprint.normalizeMessage("id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc gone"), "id <uuid> gone")
        XCTAssertEqual(Fingerprint.normalizeMessage("bad ptr 0xdeadbeef"), "bad ptr <hex>")
        XCTAssertEqual(Fingerprint.normalizeMessage("sha 0123456789abcdef0 x"), "sha <hex> x")
        XCTAssertEqual(Fingerprint.normalizeMessage("no key 'cart' in \"x\""), "no key <str> in <str>")
        XCTAssertEqual(Fingerprint.normalizeMessage("took 1.5 s"), "took <n> s")
        XCTAssertEqual(Fingerprint.normalizeMessage(String(repeating: "z", count: 300)).count, 200)
    }

    func testAddressesAndOffsetsDoNotChangeIt() {
        let a = Frames.parse([
            "0   MyApp   0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123",
            "1   MyApp   0x0000000100abc456 $s5MyApp12CheckoutViewV3buyyyF + 40",
        ])
        let b = Frames.parse([
            "0   MyApp   0x0000000104def000 $s5MyApp4CartV3payyyKF + 999",
            "1   MyApp   0x0000000104def999 $s5MyApp12CheckoutViewV3buyyyF + 8",
        ])
        let pa = Frames.fingerprintParts(a, appImages: ["MyApp"])
        let pb = Frames.fingerprintParts(b, appImages: ["MyApp"])
        XCTAssertEqual(pa.count, 2)
        XCTAssertEqual(Fingerprint.error(type: "E", frames: pa, message: "x"), Fingerprint.error(type: "E", frames: pb, message: "y"))
    }

    func testSameErrorSameSiteGroups() {
        let h = Harness()
        let core = h.makeCore()
        core.start()
        for i in 0..<2 {
            core.capture(error: CartError.outOfStock(sku: "sku-\(i)"), tags: [:], stack: Thread.callStackSymbols)
        }
        h.drain(core)
        let events = core.queued.events
        XCTAssertEqual(events.count, 2)
        XCTAssertEqual(events[0].fingerprint, events[1].fingerprint)
        XCTAssertEqual(events[0].error?.type, "PagerlessTests.CartError.outOfStock")
        XCTAssertNotEqual(events[0].error?.message, events[1].error?.message)
    }

    func testOnlyAppFramesCount() {
        let frames = Frames.parse([
            "0   Pagerless   0x0000000100000010 $s9Pagerless4CoreC7captureyyF + 1",
            "1   MyApp       0x0000000100abc123 $s9Pagerless4CoreC7captureyyF + 5",
            "2   MyApp       0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123",
            "3   UIKitCore   0x0000000180000000 -[UIApplication sendAction:to:from:forEvent:] + 96",
            "4   MyApp       0x0000000100000000 0x100000000 + 4096",
            "5   MyApp       0x0000000100000000 main + 900000",
        ])
        let parts = Frames.fingerprintParts(frames, appImages: ["MyApp"])
        XCTAssertEqual(parts.map(\.file), ["MyApp"])
        XCTAssertTrue(parts[0].fn.contains("Cart"))
        XCTAssertEqual(Frames.droppingSDKPrefix(frames).count, 4)
    }

    func testFrameParsingAndDemangling() throws {
        let f = try XCTUnwrap(Frames.parseLine("3   My App                              0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123"))
        XCTAssertEqual(f.image, "My App")
        XCTAssertEqual(f.address, 0x100abc123)
        XCTAssertEqual(f.offset, 123)
        XCTAssertEqual(f.rawSymbol, "$s5MyApp4CartV3payyyKF")
        XCTAssertEqual(f.symbol, "MyApp.Cart.pay() throws -> ()")
        XCTAssertNil(Frames.parseLine("garbage"))
    }

    func testErrorDescriptions() {
        let url = ErrorDescription.of(URLError(.notConnectedToInternet))
        XCTAssertEqual(url.type, "NSURLErrorDomain(-1009)")
        let ns = ErrorDescription.of(NSError(domain: "Shop", code: 7, userInfo: [NSLocalizedDescriptionKey: "Out of milk"]))
        XCTAssertEqual(ns.type, "Shop(7)")
        XCTAssertEqual(ns.message, "Out of milk")
        XCTAssertEqual(ErrorDescription.of(CartError.declined).type, "PagerlessTests.CartError.declined")
        XCTAssertEqual(ErrorDescription.of(TestError()).type, "PagerlessTests.TestError")
    }
}
