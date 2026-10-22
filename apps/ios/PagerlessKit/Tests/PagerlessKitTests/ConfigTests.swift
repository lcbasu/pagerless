import Foundation
import Testing
@testable import PagerlessKit

/// Bug #16: sign-in emails link to `https://<web host>/auth/verify?token=…`. The app must accept
/// that exact form from the web host in its build config, and keep `pagerless://` for local dev.
@Suite("Build config and sign-in links")
struct ConfigTests {
    static let webHost = "app.pagerless.dev"

    /// apps/ios/Config, found from this file (works under `swift test` and the Simulator).
    static let configDir = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // PagerlessKitTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // PagerlessKit
        .deletingLastPathComponent()  // apps/ios
        .appendingPathComponent("Config")

    static func read(_ name: String) throws -> String {
        try String(contentsOf: configDir.appendingPathComponent(name), encoding: .utf8)
    }

    @Test func appHostsComeFromTheWebHost() {
        let config = AppConfig.from(info: ["PLWebHost": "App.Pagerless.dev"], criticalEntitled: false)
        #expect(config.appHosts == [Self.webHost])
    }

    @Test(arguments: [
        "https://app.pagerless.dev/auth/verify?token=tok_abc",  // the email in production
        "pagerless://auth/verify?token=tok_abc",  // local dev and the Simulator
    ])
    func signInLinkFromTheEmailOpensTheApp(_ link: String) throws {
        let config = AppConfig.from(info: ["PLWebHost": Self.webHost], criticalEntitled: false)
        let url = try #require(URL(string: link))
        #expect(DeepLink.parse(url, appHosts: config.appHosts) == .emailSignIn(token: "tok_abc"))
    }

    @Test func linksFromOtherHostsAreIgnored() throws {
        let config = AppConfig.from(info: ["PLWebHost": Self.webHost], criticalEntitled: false)
        for link in ["https://pagerless.dev.evil.example/auth/verify?token=t", "https://evil.example/auth/verify?token=t"] {
            #expect(DeepLink.parse(try #require(URL(string: link)), appHosts: config.appHosts) == nil)
        }
    }

    /// The universal-link entitlement, Info.plist and the xcconfig all name the same web host.
    @Test func entitlementsAndInfoPlistUseTheWebHost() throws {
        let xcconfig = try Self.read("Pagerless.xcconfig")
        #expect(xcconfig.contains("PAGERLESS_WEB_HOST = \(Self.webHost)\n"))
        for name in ["Pagerless.entitlements", "Pagerless-Critical.entitlements"] {
            let ent = try Self.read(name)
            #expect(ent.contains("<string>applinks:$(PAGERLESS_WEB_HOST)</string>"), "\(name)")
            #expect(ent.contains("<string>webcredentials:$(PAGERLESS_PASSKEY_RP_ID)</string>"), "\(name)")
        }
        let info = try Self.read("Info.plist")
        #expect(info.contains("<key>PLWebHost</key>\n\t<string>$(PAGERLESS_WEB_HOST)</string>"))
        #expect(info.contains("<string>pagerless</string>"))  // custom scheme kept for local dev
    }
}
