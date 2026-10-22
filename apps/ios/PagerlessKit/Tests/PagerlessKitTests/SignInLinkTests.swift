import Foundation
import Testing
@testable import PagerlessKit

/// The same email sign-in link opened twice (Mail re-opens it, or the person taps it again) must
/// not tell a signed-in person "That sign-in link has expired or was used".
@Suite("Email sign-in link opened twice")
@MainActor
struct SignInLinkTests {
    let link = URL(string: "pagerless://auth/verify?token=tok_used")!  // Safe: constant, valid URL.
    let session = Session(token: "ses_1", personId: "per_1", expiresAt: 4_102_444_800_000)

    func model(signedIn: Bool, transport: FakeTransport) -> AppModel {
        let config = AppConfig(
            api: .local, rpId: "localhost", appHosts: ["app.pagerless.dev"], bundleId: "dev.pagerless.app",
            apnsSandbox: true, criticalEntitled: false)
        return AppModel(
            config: config, store: InMemorySessionStore(signedIn ? session : nil), passkey: FakePasskey(),
            transport: transport, defaults: UserDefaults(suiteName: "SignInLinkTests") ?? .standard)
    }

    @Test func usedLinkWhileSignedInIsIgnoredSilently() async {
        let transport = FakeTransport()
        transport.on("POST", "/v1/auth/email/verify", status: 410, json: #"{"error":{"code":"gone"}}"#)
        let m = model(signedIn: true, transport: transport)
        await m.open(url: link)
        #expect(m.banner == nil)
        #expect(m.session == session)
    }

    @Test func sameLinkTwiceAsksTheServerOnce() async {
        let transport = FakeTransport()
        transport.on("POST", "/v1/auth/email/verify", status: 410, json: #"{"error":{"code":"gone"}}"#)
        let m = model(signedIn: true, transport: transport)
        await m.open(url: link)
        await m.open(url: link)
        #expect(transport.requests.count == 1)
        #expect(m.banner == nil)
    }

    @Test func usedLinkWhenSignedOutStillSaysSo() async {
        let transport = FakeTransport()
        transport.on("POST", "/v1/auth/email/verify", status: 410, json: #"{"error":{"code":"gone"}}"#)
        let m = model(signedIn: false, transport: transport)
        await m.open(url: link)
        #expect(m.banner == "That sign-in link has expired or was used. Ask for a new one.")
        #expect(m.session == nil)
    }
}
