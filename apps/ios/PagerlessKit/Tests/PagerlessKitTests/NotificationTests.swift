import Foundation
import Testing
import UserNotifications
@testable import PagerlessKit

@Suite("Notification actions")
struct NotificationTests {
    let p = "prb_01JB2Y3Z4A5B6C7D8E9F0G1H2J"
    let a = "act_01JB2Y3Z4A5B6C7D8E9F0G1H2N"

    var ask: [AnyHashable: Any] { ["problemId": p, "actionId": a, "aps": ["category": "PL_ASK"]] }

    @Test func approveOpensFaceIDForTheAction() {
        #expect(NotificationRouter.command(actionIdentifier: "PL_APPROVE", userInfo: ask)
            == .approve(problemId: p, actionId: a))
    }

    @Test func approveWithoutAnActionJustOpens() {
        #expect(NotificationRouter.command(actionIdentifier: "PL_APPROVE", userInfo: ["problemId": p])
            == .open(problemId: p))
    }

    @Test func takeOverAndOpen() {
        #expect(NotificationRouter.command(actionIdentifier: "PL_TAKE_OVER", userInfo: ask)
            == .takeOver(problemId: p, actionId: a))
        #expect(NotificationRouter.command(actionIdentifier: "PL_TAKE_OVER", userInfo: ["problemId": p])
            == .takeOver(problemId: p, actionId: nil))
        #expect(NotificationRouter.command(actionIdentifier: "PL_OPEN", userInfo: ask) == .open(problemId: p))
        #expect(NotificationRouter.command(actionIdentifier: PushContract.defaultActionIdentifier, userInfo: ask)
            == .open(problemId: p))
    }

    @Test func dismissAndUnknownDoNothing() {
        #expect(NotificationRouter.command(actionIdentifier: PushContract.dismissActionIdentifier, userInfo: ask)
            == .none)
        #expect(NotificationRouter.command(actionIdentifier: "SOMETHING_ELSE", userInfo: ask) == .none)
    }

    @Test func hostilePayloadsNeverApprove() {
        let cases: [[AnyHashable: Any]] = [
            [:],
            ["problemId": 42, "actionId": a],
            ["problemId": "prb_x/../../people", "actionId": a],
            ["problemId": "act_wrongprefix", "actionId": a],
            ["problemId": p, "actionId": "act_a?b=c"],
            ["problemId": p, "actionId": "prb_notanaction"],
        ]
        for info in cases {
            let cmd = NotificationRouter.command(actionIdentifier: "PL_APPROVE", userInfo: info)
            if case .approve = cmd { Issue.record("approved hostile payload \(info)") }
        }
    }

    @Test func categoriesMatchDeliveryButtons() {
        #expect(PushContract.category(for: [.approve, .takeOver, .open]) == .ask)
        #expect(PushContract.category(for: [.ack, .open]) == .alert)
        let cats = PushSetup.categories()
        let askCat = cats.first { $0.identifier == "PL_ASK" }
        #expect(askCat?.actions.map(\.identifier) == ["PL_APPROVE", "PL_TAKE_OVER", "PL_OPEN"])
        #expect(cats.first { $0.identifier == "PL_ALERT" }?.actions.map(\.identifier) == ["PL_TAKE_OVER", "PL_OPEN"])
    }

    @Test func approveNeedsTheAppOnScreenAndAnUnlockedPhone() throws {
        let approve = PushSetup.notificationAction(.approve)
        #expect(approve.options.contains(.foreground))
        #expect(approve.options.contains(.authenticationRequired))
        let takeOver = PushSetup.notificationAction(.takeOver)
        #expect(!takeOver.options.contains(.foreground))
        #expect(takeOver.options.contains(.authenticationRequired))
        #expect(!takeOver.options.contains(.destructive))
    }

    @Test func criticalOnlyWhenEntitled() {
        #expect(!PushSetup.authorizationOptions(criticalEntitled: false).contains(.criticalAlert))
        #expect(PushSetup.authorizationOptions(criticalEntitled: true).contains(.criticalAlert))
        #expect(PushSetup.authorizationOptions(criticalEntitled: false).contains([.alert, .sound, .badge]))
    }

    @Test func deviceRegistrationBody() {
        let body = PushSetup.registerBody(
            deviceToken: Data([0x0a, 0xff, 0x00]), sandbox: true, bundleId: "dev.pagerless.app",
            settings: PushPermission(allowed: true, critical: false, timeSensitive: true))
        #expect(body.token == "0aff00")
        #expect(body.apnsEnv == "sandbox")
        #expect(body.levels == [.wake, .tell])
        #expect(body.timeSensitive && !body.critical)
    }

    @Test func permissionSummaryIsPlain() {
        #expect(PushPermission(allowed: false, critical: false, timeSensitive: false).summary.contains("can't wake you"))
        #expect(PushPermission(allowed: true, critical: true, timeSensitive: true).summary.contains("Silent"))
    }
}

@Suite("Deep links")
struct DeepLinkTests {
    let hosts: Set<String> = ["app.pagerless.dev"]

    @Test(arguments: [
        "pagerless://auth/verify?token=abc123",
        "pagerless://auth?token=abc123",
        "https://app.pagerless.dev/auth/verify?token=abc123",
    ])
    func emailLink(_ s: String) throws {
        #expect(DeepLink.parse(try #require(URL(string: s)), appHosts: hosts) == .emailSignIn(token: "abc123"))
    }

    @Test func problemLinks() throws {
        let id = "prb_01JB2Y3Z4A5B6C7D8E9F0G1H2J"
        #expect(DeepLink.parse(try #require(URL(string: "pagerless://problems/\(id)")), appHosts: hosts)
            == .problem(id: id))
        #expect(DeepLink.parse(try #require(URL(string: "https://app.pagerless.dev/problems/\(id)")), appHosts: hosts)
            == .problem(id: id))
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
