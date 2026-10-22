import Foundation
import XCTest
@testable import Pagerless

final class MockTransport: PagerlessTransport {
    struct Sent {
        var url: URL
        var headers: [String: String]
        var body: Data
        var events: [[String: Any]] {
            let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            return obj?["events"] as? [[String: Any]] ?? []
        }
    }

    private let lock = NSLock()
    private var _sent: [Sent] = []
    /// Responses to give, in order; when empty, 202.
    var responses: [Result<PagerlessResponse, Error>] = []

    var sent: [Sent] {
        lock.lock()
        defer { lock.unlock() }
        return _sent
    }

    func post(url: URL, headers: [String: String], body: Data, completion: @escaping (Result<PagerlessResponse, Error>) -> Void) {
        lock.lock()
        _sent.append(Sent(url: url, headers: headers, body: body))
        let r = responses.isEmpty ? .success(PagerlessResponse(status: 202)) : responses.removeFirst()
        lock.unlock()
        completion(r)
    }
}

final class TestClock {
    var now = Date(timeIntervalSince1970: 1_792_670_400) // 2026-10-22T12:00:00Z
    func advance(_ s: TimeInterval) { now = now.addingTimeInterval(s) }
}

/// Deterministic numbers (SplitMix64).
final class TestRandom {
    var state: UInt64 = 42
    func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

final class Harness {
    let transport = MockTransport()
    let clock = TestClock()
    let random = TestRandom()
    let dir: URL
    var logs: [String] = []
    var scheduled: [(TimeInterval, () -> Void)] = []
    private let logLock = NSLock()

    static let device = DeviceInfo(
        os: "iOS", osVersion: "18.1", model: "iPhone16,2", appVersion: "1.4.0", appBuild: "112", bundleID: "dev.example.shop"
    )

    /// The image these tests run in, which counts as the "app".
    static let testImage: String = Frames.parse(Thread.callStackSymbols).first?.image ?? "PagerlessPackageTests"

    init(dir: URL? = nil) {
        self.dir = dir ?? FileManager.default.temporaryDirectory
            .appendingPathComponent("pagerless-tests-\(UUID().uuidString)", isDirectory: true)
    }

    func makeCore(key: String = "pl_pub_test123", options: Pagerless.Options = .init(), mainImage: MainImage? = nil) -> Core {
        let env = Environment(
            transport: options.transport ?? transport,
            now: { [clock] in clock.now },
            random: { [random] in random.next() },
            dir: dir,
            device: Harness.device,
            appImages: AppImages(names: [Harness.testImage], main: mainImage),
            log: { [weak self] msg in
                guard let self = self else { return }
                self.logLock.lock()
                self.logs.append(msg)
                self.logLock.unlock()
            },
            schedule: { [weak self] delay, work in self?.scheduled.append((delay, work)) },
            installCrashHandlers: false,
            observeLifecycle: false
        )
        return Core(key: key, options: options, env: env)
    }

    /// Lets queued work (and the work it queues) finish.
    func drain(_ core: Core) {
        for _ in 0..<20 { core.sync {} }
    }

    func flush(_ core: Core) {
        core.flush()
        drain(core)
    }

    deinit { try? FileManager.default.removeItem(at: dir) }
}

struct TestError: Error {}

enum CartError: Error {
    case declined
    case outOfStock(sku: String)
}
