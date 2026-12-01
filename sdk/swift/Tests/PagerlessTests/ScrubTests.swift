import XCTest
@testable import Pagerless

// Fake credentials, assembled at run time so secret scanners don't flag this file.
private let stripeKey = ["sk", "live", "51HxYzAbCdEfGhIjKlMn0123"].joined(separator: "_")
private let restricted = ["rk", "test", "51HxYzAbCdEfGhIjKlMn0123"].joined(separator: "_")
private let openai = "sk-proj-" + "Ab3dEf6hIj9lMn2pQr5tUv8x"
private let anthropic = "sk-ant-api03-" + "Ab3dEf6hIj9lMn2pQr5tUv8xYz"
private let github = "ghp_" + String(repeating: "A", count: 36)
private let aws = "AKIA" + "IOSFODNN7EXAMPLE"
private let slack = "xoxb-" + "1234567890-abcdefghij"
private let pagerless = ["pl", "live", "8f2ca91b77d0"].joined(separator: "_")
private let jwt = "eyJhbGciOiJIUzI1NiJ9." + "eyJzdWIiOiIxMjM0NTY3ODkwIn0" + "." + "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"

final class ScrubTests: XCTestCase {
    let scrubber = Scrubber()

    func testRedacts() {
        let cases: [(String, String, String)] = [
            ("stripe secret key", "Stripe auth failed with \(stripeKey)", "Stripe auth failed with [key]"),
            ("stripe restricted key", "key \(restricted) rejected", "key [key] rejected"),
            ("openai key", "OpenAI: invalid \(openai)", "OpenAI: invalid [key]"),
            ("anthropic key", "x \(anthropic) y", "x [key] y"),
            ("github token", "push with \(github)", "push with [key]"),
            ("aws access key", "creds \(aws) denied", "creds [key] denied"),
            ("slack token", "slack \(slack)", "slack [key]"),
            ("pagerless key", "ingest \(pagerless)", "ingest [key]"),
            ("jwt", "token expired: \(jwt)", "token expired: [jwt]"),
            ("bearer header", "Authorization: Bearer abc.def-ghi_jkl123", "Authorization: [redacted] [redacted]"),
            ("bearer inline", "sent Bearer abcdefghijklmnop to api", "sent Bearer [redacted] to api"),
            ("password in db url", "connect postgres://admin:hunter2@db.internal:5432/shop failed",
             "connect postgres://[redacted]@db.internal:5432/shop failed"),
            ("token in git url", "fetch https://x-access-token:abc123@github.com/o/r.git",
             "fetch https://[redacted]@github.com/o/r.git"),
            ("password query param", "GET /login?user=maya&password=hunter2&next=/",
             "GET /login?user=maya&password=[redacted]&next=/"),
            ("api_key query param", "https://api.x.dev/v1?api_key=abc123def&q=1", "https://api.x.dev/v1?api_key=[redacted]&q=1"),
            ("json secret", #"{"client_secret": "s3cr3t value", "ok": true}"#, #"{"client_secret": "[redacted]", "ok": true}"#),
            ("assignment", "DB_PASSWORD=hunter2 not accepted", "DB_PASSWORD=[redacted] not accepted"),
            ("email", "no account for maya.lee+shop@example.co.uk", "no account for [email]"),
            ("visa with spaces", "card 4242 4242 4242 4242 declined", "card [card] declined"),
            ("mastercard dashes", "card 5555-5555-5555-4444 declined", "card [card] declined"),
            ("amex", "card 378282246310005 declined", "card [card] declined"),
            ("us phone", "call (415) 555-0132 now", "call [phone] now"),
            ("intl phone", "sms to +44 20 7946 0958 failed", "sms to [phone] failed"),
            ("e164 phone", "sms to +14155550132 failed", "sms to [phone] failed"),
        ]
        for (name, input, expected) in cases {
            XCTAssertEqual(scrubber.scrub(input), expected, name)
        }
    }

    func testKeeps() {
        let keep: [(String, String)] = [
            ("epoch ms", "at 1792670400000 ms"),
            ("luhn-invalid card-like number", "order 4242 4242 4242 4241"),
            ("swift frame", "3   MyApp   0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123"),
            ("version strings", "MyApp 1.4.0 (112) iOS 18.1"),
            ("dates and times", "2026-10-22 03:08:11"),
            ("plain ids", "order 1234567 not found"),
            ("author is not auth", "author=maya"),
            ("ports and ips", "connect refused 127.0.0.1:5432"),
            ("uuid", "id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc"),
        ]
        for (name, input) in keep {
            XCTAssertEqual(scrubber.scrub(input), input, name)
        }
    }

    func testAllowList() {
        let msg = "contact support@pagerless.dev or maya@example.com"
        XCTAssertEqual(Scrubber(allow: ["support@pagerless.dev"]).scrub(msg), "contact support@pagerless.dev or [email]")
        let re = try! NSRegularExpression(pattern: "@pagerless\\.dev$")
        XCTAssertEqual(Scrubber(allowPatterns: [re]).scrub(msg), "contact support@pagerless.dev or [email]")
    }

    func testExtraPatterns() {
        let re = try! NSRegularExpression(pattern: "ACME-\\d+")
        XCTAssertEqual(Scrubber(patterns: [re]).scrub("tenant ACME-991 failed"), "tenant [redacted] failed")
    }

    func testOptionsCompilePatternsAndSkipBadOnes() {
        var logs: [String] = []
        let config = Config(
            key: "k", options: .init(scrubPatterns: ["ACME-\\d+", "("]), device: Harness.device, log: { logs.append($0) }
        )
        XCTAssertEqual(config.scrubber.scrub("tenant ACME-991"), "tenant [redacted]")
        XCTAssertEqual(logs.count, 1)
    }

    func testScrubsInsideStacks() {
        let stack = "auth failed for maya@example.com\n3   MyApp   0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123"
        XCTAssertEqual(
            scrubber.scrub(stack), "auth failed for [email]\n3   MyApp   0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123"
        )
    }

    func testTags() {
        XCTAssertEqual(
            scrubber.scrubTags(["api_key": "abc", "Authorization": "x", "plan": "pro", "user": "maya@example.com"]),
            ["api_key": "[redacted]", "Authorization": "[redacted]", "plan": "pro", "user": "[email]"]
        )
    }

    // Scrubbing runs inside the app. Patterns that rescanned a run of letters from every position took
    // seconds on one long word and blocked the app; each must only start where a run starts.
    func testLinearOnLongRuns() {
        let shapes = [
            String(repeating: "s", count: 100_000),
            String(repeating: "s.", count: 50_000),
            String(repeating: "a-", count: 50_000),
            String(repeating: "1", count: 100_000),
            String(repeating: "x_", count: 50_000),
            String(repeating: "a+", count: 50_000),
        ]
        let started = Date()
        for s in shapes { XCTAssertEqual(scrubber.scrub(s), s) }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testSecretsAfterALongRunAreStillRedacted() {
        let run = String(repeating: "s", count: 20_000)
        XCTAssertEqual(scrubber.scrub("\(run) maya@example.com"), "\(run) [email]")
        XCTAssertEqual(scrubber.scrub("\(run).password=hunter2"), "\(run).password=[redacted]")
        XCTAssertEqual(scrubber.scrub("\(run) postgres://app:pw@db.internal/x"), "\(run) postgres://[redacted]@db.internal/x")
    }

    func testLuhn() {
        XCTAssertTrue(luhnValid("4242424242424242"))
        XCTAssertFalse(luhnValid("4242424242424241"))
    }
}
