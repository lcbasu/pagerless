import Foundation
import Testing
import UserNotifications
@testable import PagerlessKit

@Suite("Notification actions")
struct NotificationTests {
    let p = "prb_01JB2Y3Z4A5B6C7D8E9F0G1H2J"
    let a = "act_01JB2Y3Z4A5B6C7D8E9F0G1H2N"

    /// Shape of cloud/deliver's `buildApnsPayload` (see apns-payload.json).
    var ask: [AnyHashable: Any] { (try? Fixture.object("apns-payload")) ?? [:] }

    func info(problemId: Any?, actionId: Any?) -> [AnyHashable: Any] {
        var pl: [AnyHashable: Any] = [:]
        pl["problemId"] = problemId
        pl["actionId"] = actionId
        return ["aps": ["category": "PL_APPROVE"], "pl": pl]
    }

    @Test func payloadFixtureIsDeliverShaped() throws {
        let pl = try #require(ask["pl"] as? [String: Any])
        #expect(pl["problemId"] as? String == p)
        #expect(pl["actionId"] as? String == a)
        let aps = try #require(ask["aps"] as? [String: Any])
        #expect(aps["category"] as? String == "PL_APPROVE")
        #expect(aps["thread-id"] as? String == p)
    }

    @Test func approveOpensFaceIDForTheAction() {
        #expect(NotificationRouter.command(actionIdentifier: "approve", userInfo: ask)
            == .approve(problemId: p, actionId: a))
    }

    @Test func approveWithoutAnActionJustOpens() {
        #expect(NotificationRouter.command(actionIdentifier: "approve", userInfo: info(problemId: p, actionId: NSNull()))
            == .open(problemId: p))
    }

    @Test func takeOverAckAndOpen() {
        #expect(NotificationRouter.command(actionIdentifier: "take_over", userInfo: ask)
            == .takeOver(problemId: p, actionId: a))
        #expect(NotificationRouter.command(actionIdentifier: "take_over", userInfo: info(problemId: p, actionId: NSNull()))
            == .takeOver(problemId: p, actionId: nil))
        #expect(NotificationRouter.command(actionIdentifier: "ack", userInfo: ask) == .ack(problemId: p))
        #expect(NotificationRouter.command(actionIdentifier: "open", userInfo: ask) == .open(problemId: p))
        #expect(NotificationRouter.command(actionIdentifier: PushContract.defaultActionIdentifier, userInfo: ask)
            == .open(problemId: p))
    }

    @Test func dismissAndUnknownDoNothing() {
        #expect(NotificationRouter.command(actionIdentifier: PushContract.dismissActionIdentifier, userInfo: ask)
            == .none)
        #expect(NotificationRouter.command(actionIdentifier: "SOMETHING_ELSE", userInfo: ask) == .none)
    }

    @Test func idsOutsideThePlDictionaryAreIgnored() {
        let topLevel: [AnyHashable: Any] = ["problemId": p, "actionId": a]
        #expect(NotificationRouter.command(actionIdentifier: "approve", userInfo: topLevel) == .none)
    }

    @Test func hostilePayloadsNeverApprove() {
        let cases: [[AnyHashable: Any]] = [
            [:],
            ["pl": "not a dictionary"],
            info(problemId: 42, actionId: a),
            info(problemId: "prb_x/../../people", actionId: a),
            info(problemId: "act_wrongprefix", actionId: a),
            info(problemId: p, actionId: "act_a?b=c"),
            info(problemId: p, actionId: "prb_notanaction"),
        ]
        for i in cases {
            let cmd = NotificationRouter.command(actionIdentifier: "approve", userInfo: i)
            if case .approve = cmd { Issue.record("approved hostile payload \(i)") }
        }
    }

    @Test func categoriesMatchDeliver() {
        // cloud/deliver: PL_APPROVE when buttons include approve or take_over, else PL_ALERT.
        #expect(PushContract.category(for: [.approve, .takeOver]) == .approve)
        #expect(PushContract.category(for: [.takeOver]) == .approve)
        #expect(PushContract.category(for: [.ack, .open]) == .alert)
        let cats = PushSetup.categories()
        #expect(Set(cats.map(\.identifier)) == ["PL_APPROVE", "PL_ALERT"])
        let approve = cats.first { $0.identifier == "PL_APPROVE" }
        #expect(approve?.actions.map(\.identifier) == ["approve", "take_over"])
        #expect(approve?.actions.map(\.title) == ["Approve", "Take over"])
        let alert = cats.first { $0.identifier == "PL_ALERT" }
        #expect(alert?.actions.map(\.identifier) == ["ack", "open"])
        #expect(alert?.actions.map(\.title) == ["I'm on it", "Open"])
        // Action identifiers are the DeliveryRequest button values.
        #expect(PushContract.ActionID.allCases.map(\.rawValue).allSatisfy { DeliveryButton(rawValue: $0) != nil })
    }

    @Test func approveNeedsTheAppOnScreenAndAnUnlockedPhone() {
        let approve = PushSetup.notificationAction(.approve)
        #expect(approve.options.contains(.foreground))
        #expect(approve.options.contains(.authenticationRequired))
        for id in [PushContract.ActionID.takeOver, .ack] {
            let action = PushSetup.notificationAction(id)
            #expect(!action.options.contains(.foreground))
            #expect(action.options.contains(.authenticationRequired))
            #expect(!action.options.contains(.destructive))
        }
    }

    @Test func criticalOnlyWhenEntitled() {
        #expect(!PushSetup.authorizationOptions(criticalEntitled: false).contains(.criticalAlert))
        #expect(PushSetup.authorizationOptions(criticalEntitled: true).contains(.criticalAlert))
        #expect(PushSetup.authorizationOptions(criticalEntitled: false).contains([.alert, .sound, .badge]))
    }

    @Test func deviceRegistrationMatchesDeliverConfigKeys() throws {
        let token = Data(repeating: 0xab, count: 32)
        let body = PushSetup.registerBody(
            deviceToken: token, sandbox: true, bundleId: "dev.pagerless.app",
            settings: PushPermission(allowed: true, critical: false, timeSensitive: true))
        #expect(body.kind == .pushIOS)
        #expect(body.config["deviceToken"] == String(repeating: "ab", count: 32))
        // deliver checks /^[0-9a-fA-F]{64,200}$/
        #expect(body.config["deviceToken"]?.range(of: "^[0-9a-fA-F]{64,200}$", options: .regularExpression) != nil)
        #expect(body.config["apnsEnv"] == "sandbox")
        #expect(body.config["criticalAlerts"] == "false")
        #expect(body.config["timeSensitive"] == "true")
        #expect(body.levels == [.wake, .tell])
        let json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        #expect(json["kind"] as? String == "push_ios")
    }

    @Test func permissionSummaryIsPlain() {
        #expect(PushPermission(allowed: false, critical: false, timeSensitive: false).summary.contains("can't wake you"))
        #expect(PushPermission(allowed: true, critical: true, timeSensitive: true).summary.contains("Silent"))
    }
}

@Suite("Deep links")
struct DeepLinkTests {
    let hosts: Set<String> = ["app.pagerless.dev"]
    let id = "prb_01JB2Y3Z4A5B6C7D8E9F0G1H2J"

    @Test(arguments: [
        "pagerless://auth/verify?token=abc123",
        "pagerless://auth?token=abc123",
        "https://app.pagerless.dev/auth/verify?token=abc123",
    ])
    func emailLink(_ s: String) throws {
        #expect(DeepLink.parse(try #require(URL(string: s)), appHosts: hosts) == .emailSignIn(token: "abc123"))
    }

    @Test func problemLinks() throws {
        func parse(_ s: String) throws -> DeepLink? { DeepLink.parse(try #require(URL(string: s)), appHosts: hosts) }
        #expect(try parse("pagerless://problems/\(id)") == .problem(id: id, approve: false))
        // cloud/flows builds `${appUrl}/problems/:id`; deliver's buttons add `?do=<button>`.
        #expect(try parse("https://app.pagerless.dev/problems/\(id)") == .problem(id: id, approve: false))
        #expect(try parse("https://app.pagerless.dev/p/\(id)?do=approve") == .problem(id: id, approve: true))
        // A link never takes over or acks on its own; it only opens the problem.
        #expect(try parse("https://app.pagerless.dev/p/\(id)?do=take_over") == .problem(id: id, approve: false))
    }

    @Test(arguments: [
        "https://evil.example/auth/verify?token=abc",
        "http://app.pagerless.dev/auth/verify?token=abc",
        "pagerless://auth/verify",
        "pagerless://problems/act_123",
        "pagerless://problems/prb_1/extra",
        "mailto:x@y.z",
    ])
    func rejected(_ s: String) throws {
        #expect(DeepLink.parse(try #require(URL(string: s)), appHosts: hosts) == nil)
    }
}
