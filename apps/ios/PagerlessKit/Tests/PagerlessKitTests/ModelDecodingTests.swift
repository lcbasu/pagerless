import Foundation
import Testing
@testable import PagerlessKit

/// Fixtures are validated against the zod schemas by apps/ios/scripts/fixtures.test.ts.
@Suite("Wire models decode the zod contract")
struct ModelDecodingTests {
    @Test func problemWithDiagnosis() throws {
        let p = try Fixture.decode(Problem.self, "problem")
        #expect(p.id == "prb_01JB2Y3Z4A5B6C7D8E9F0G1H2J")
        #expect(p.state == .open)
        #expect(p.decision.level == .wake)
        #expect(p.decision.decidedBy == .floor)
        #expect(p.decision.floor == .paymentsFailing)
        #expect(p.diagnosis?.plan.map(\.kind) == [.undoUpdate, .openPR])
        #expect(p.diagnosis?.plan.first?.params["toVersionId"] == .string("dpl_141"))
        #expect(p.eventCount == 1912)
        #expect(p.ackedAt == nil && p.ackedBy == nil && p.resolvedAt == nil && p.summary == nil)
    }

    @Test func resolvedProblem() throws {
        let p = try Fixture.decode(Problem.self, "problem-resolved")
        #expect(p.state == .resolved)
        #expect(p.diagnosis == nil)
        #expect(p.resolvedAt == 1_792_638_900_000)
        #expect(p.ackedBy == "per_01JB2Y3Z4A5B6C7D8E9F0G1H2M")
    }

    @Test func actionAppliesParamsDefault() throws {
        let a = try Fixture.decode(Action.self, "action-awaiting")
        #expect(a.params.isEmpty, "zod .default({}) when params is absent")
        #expect(a.state == .awaitingApproval)
        #expect(a.kind == .undoUpdate)
        #expect(a.target?.hostId == "vercel")
        #expect(a.approval == nil && a.result == nil)
    }

    @Test func actionWithApprovalAndArbitraryParams() throws {
        let a = try Fixture.decode(Action.self, "action-done")
        #expect(a.approval?.method == .passkey)
        #expect(a.approval?.at == 1_792_638_609_000)
        #expect(a.result == ActionResult(ok: true, detail: "Version 141 is live again."))
        #expect(a.proposedBy == .agent)
        #expect(a.target == nil)
        #expect(a.params["attempt"] == .number(1))
        #expect(a.params["dryRun"] == .bool(false))
        #expect(a.params["notes"] == .null)
        #expect(a.params["tags"] == .array([.string("payments")]))
    }

    @Test func personAndChannel() throws {
        let p = try Fixture.decode(Person.self, "person")
        #expect(p.role == .owner && p.order == 0 && p.phoneE164 == "+14155550142")
        let backup = try Fixture.decode(Person.self, "person-backup")
        #expect(backup.phoneE164 == nil)
        let c = try Fixture.decode(Channel.self, "channel")
        #expect(c.kind == .pushIOS)
        #expect(c.levels == [.wake, .tell])
        #expect(c.config["apnsEnv"] == "sandbox")
        #expect(c.lastTestOk == nil)
    }

    @Test func contractTypes() throws {
        let ch = try Fixture.decode(ApprovalChallenge.self, "challenge")
        #expect(ch.actionId == "act_01JB2Y3Z4A5B6C7D8E9F0G1H2N")
        #expect(Base64URL.decode(ch.challenge) != nil)
        let r = try Fixture.decode(DeliveryResult.self, "delivery-result")
        #expect(r.ok == false && r.providerId == nil && r.error != nil)
    }

    @Test func envelopes() throws {
        #expect(try Fixture.decode(ProblemList.self, "problems-list").problems.count == 2)
        let d = try Fixture.decode(ProblemDetail.self, "problem-detail")
        #expect(d.actions.first?.problemId == d.problem.id)
        #expect(try Fixture.decode(PeopleList.self, "people-list").people.map(\.order) == [0, 1])
        #expect(try Fixture.decode(ChannelList.self, "channels-list").channels.count == 1)
    }

    @Test(arguments: ["problem", "problem-resolved", "action-done", "person", "person-backup", "channel"])
    func roundTripsExactly(name: String) throws {
        let data = try Fixture.data(name)
        let reencoded: Data =
            switch name {
            case let n where n.hasPrefix("problem"): try JSONEncoder().encode(JSONDecoder().decode(Problem.self, from: data))
            case let n where n.hasPrefix("action"): try JSONEncoder().encode(JSONDecoder().decode(Action.self, from: data))
            case let n where n.hasPrefix("person"): try JSONEncoder().encode(JSONDecoder().decode(Person.self, from: data))
            default: try JSONEncoder().encode(JSONDecoder().decode(Channel.self, from: data))
            }
        #expect(try jsonEqual(data, reencoded), "nullable fields must encode as null, not be dropped")
    }

    @Test func approvalProofEncodesTheDiscriminatedUnion() throws {
        for name in ["proof-passkey", "proof-tap"] {
            let data = try Fixture.data(name)
            let proof = try JSONDecoder().decode(ApprovalProof.self, from: data)
            #expect(try jsonEqual(data, JSONEncoder().encode(proof)))
        }
        let unknown = Data(#"{"method":"sms","code":"1234"}"#.utf8)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(ApprovalProof.self, from: unknown) }
    }

    @Test func missingNullableFieldIsAnError() throws {
        var obj = try Fixture.object("problem")
        obj.removeValue(forKey: "ackedAt")
        let data = try JSONSerialization.data(withJSONObject: obj)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(Problem.self, from: data) }
    }

    @Test func unknownEnumValuesDoNotBreakOldApps() throws {
        var obj = try Fixture.object("action-awaiting")
        obj["state"] = "paused_by_host"
        obj["kind"] = "rotate_keys"
        let a = try JSONDecoder().decode(Action.self, from: JSONSerialization.data(withJSONObject: obj))
        #expect(a.state == .unknown)
        #expect(a.kind == .unknown)
    }

    @Test func enumRawValuesMatchZod() {
        #expect(Level.wireCases.map(\.rawValue) == ["wake", "tell", "log"])
        #expect(FloorKind.wireCases.map(\.rawValue) == ["app_silent", "crash_loop", "http_5xx", "payments_failing"])
        #expect(ProblemState.wireCases.map(\.rawValue) == ["open", "acked", "fixing", "resolved"])
        #expect(DecidedBy.wireCases.map(\.rawValue) == ["floor", "baseline", "jev", "claude", "haiku", "rules", "human"])
        #expect(ActionKind.wireCases.map(\.rawValue) == [
            "undo_update", "restart", "add_capacity", "pause", "open_pr", "email_customers", "data_change", "custom",
        ])
        #expect(PolicyMode.wireCases.map(\.rawValue) == ["alone", "ask", "never"])
        #expect(ActionState.wireCases.map(\.rawValue) == [
            "proposed", "awaiting_approval", "approved", "rejected", "refused", "running", "verifying", "done",
            "failed", "reverted",
        ])
        #expect(ChannelKind.wireCases.map(\.rawValue) == [
            "push_ios", "push_android", "web", "slack", "telegram", "email", "webhook", "call",
        ])
        #expect(Approval.Method.wireCases.map(\.rawValue) == ["passkey", "tap"])
        #expect(DeliveryButton.wireCases.map(\.rawValue) == ["approve", "ack", "open", "take_over"])
    }

    @Test func base64url() {
        let bytes = Data([0xfb, 0xff, 0xfe, 0x00, 0x01])
        let s = Base64URL.encode(bytes)
        #expect(!s.contains("+") && !s.contains("/") && !s.contains("="))
        #expect(Base64URL.decode(s) == bytes)
        #expect(Base64URL.decode("a") == nil)
    }
}

/// Regression (walkthrough, 22 Oct): the app decoded the sign-in response as a bare `Session`, but the API
/// wraps it (`{ user, isNew, next, session }`), so every email-link and passkey sign-in failed with
/// "That sign-in link has expired or was used" even though the server had signed the user in.
@Suite("Sign-in responses decode the API shape")
struct SignInResponseTests {
    @Test func returningUserSession() throws {
        let json = #"{"user":{"id":"usr_1","email":"maya@mayasshop.com","name":"Maya","createdAt":1},"isNew":false,"next":"/home","session":{"token":"tok_abc","personId":"per_maya","expiresAt":1792640000000}}"#
        let r = try JSONDecoder().decode(SignInResponse.self, from: Data(json.utf8))
        #expect(r.session.token == "tok_abc")
        #expect(r.session.personId == "per_maya")
    }

    @Test func brandNewUserHasNoPersonYet() throws {
        let json = #"{"user":{"id":"usr_2","email":"new@x.test","name":null,"createdAt":1},"isNew":true,"next":"/setup","session":{"token":"tok_new","personId":null,"expiresAt":1792640000000}}"#
        let r = try JSONDecoder().decode(SignInResponse.self, from: Data(json.utf8))
        #expect(r.session.token == "tok_new")
        #expect(r.session.personId == nil)
    }
}
