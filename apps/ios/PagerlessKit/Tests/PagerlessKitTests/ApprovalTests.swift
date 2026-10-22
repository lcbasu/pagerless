import Foundation
import Testing
@testable import PagerlessKit

private typealias M = ApprovalMachine

@Suite("Approval state machine")
struct ApprovalMachineTests {
    let action: Action
    let challenge: ApprovalChallenge
    let now: EpochMs = 1_792_638_610_000

    init() throws {
        action = try Action.awaiting()
        challenge = try Fixture.decode(ApprovalChallenge.self, "challenge")
    }

    @Test func happyPath() {
        var (s, fx) = M.reduce(.ready, .approveTapped, action: action, now: now)
        #expect(s == .requestingChallenge)
        #expect(fx == [.requestChallenge(actionId: action.id)])

        (s, fx) = M.reduce(s, .challengeReceived(challenge), action: action, now: now)
        #expect(s == .awaitingPasskey(challenge))
        #expect(fx == [.signWithPasskey(challenge)])

        (s, fx) = M.reduce(s, .passkeySigned(.sample), action: action, now: now)
        #expect(s == .submitting)
        #expect(fx == [.submitApproval(actionId: action.id, proof: PasskeyAssertion.sample.approvalProof)])

        var done = action
        done.state = .approved
        (s, fx) = M.reduce(s, .approveSucceeded(done), action: action, now: now)
        #expect(s == .approved(done))
        #expect(fx.isEmpty)
    }

    @Test func initialStateOnlyAsksWhenAwaitingApproval() {
        #expect(M.initialState(for: action) == .ready)
        var running = action
        running.state = .running
        #expect(M.initialState(for: running) == .notAsking(.running))
        #expect(M.reduce(.notAsking(.running), .approveTapped, action: running, now: now).1.isEmpty)
    }

    @Test func neverSignsAChallengeForAnotherAction() {
        var other = challenge
        other.actionId = "act_SOMETHINGELSE"
        let (s, fx) = M.reduce(.requestingChallenge, .challengeReceived(other), action: action, now: now)
        #expect(s == .failed(.wrongChallenge))
        #expect(fx.isEmpty)
        #expect(!ApprovalFailure.wrongChallenge.canRetry)
    }

    @Test func expiredChallengeIsNotSignedOrSent() {
        let late = challenge.expiresAt + 1
        #expect(M.reduce(.requestingChallenge, .challengeReceived(challenge), action: action, now: late).0
            == .failed(.expired))
        let (s, fx) = M.reduce(.awaitingPasskey(challenge), .passkeySigned(.sample), action: action, now: late)
        #expect(s == .failed(.expired))
        #expect(fx.isEmpty)
        // Expired is retryable: tapping again asks for a fresh challenge.
        #expect(M.reduce(s, .approveTapped, action: action, now: late).1 == [.requestChallenge(actionId: action.id)])
    }

    @Test func cancellingFaceIDGoesBackToReady() {
        #expect(M.reduce(.awaitingPasskey(challenge), .passkeyCancelled, action: action, now: now).0 == .ready)
    }

    @Test func doubleTapsAndLateEventsAreIgnored() {
        for busy: M.State in [.requestingChallenge, .awaitingPasskey(challenge), .submitting, .declining(.notNow)] {
            #expect(M.reduce(busy, .approveTapped, action: action, now: now).1.isEmpty)
            #expect(M.reduce(busy, .declineTapped(.handleIt), action: action, now: now).1.isEmpty)
        }
        var done = action
        done.state = .approved
        let approved = M.State.approved(done)
        #expect(M.reduce(approved, .approveTapped, action: action, now: now) == (approved, []))
        #expect(M.reduce(approved, .failed(.server), action: action, now: now).0 == approved)
        // A passkey result that arrives when nothing is waiting for it is dropped.
        #expect(M.reduce(.ready, .passkeySigned(.sample), action: action, now: now) == (.ready, []))
    }

    @Test func declines() {
        let (s1, fx1) = M.reduce(.ready, .declineTapped(.handleIt), action: action, now: now)
        #expect(s1 == .declining(.handleIt))
        #expect(fx1 == [.takeOver(problemId: action.problemId, actionId: action.id)])
        let (s2, fx2) = M.reduce(.ready, .declineTapped(.notNow), action: action, now: now)
        #expect(s2 == .declining(.notNow))
        #expect(fx2 == [.reject(actionId: action.id)])
    }

    @Test func failuresMapFromAPIErrors() {
        #expect(ApprovalFailure(APIError.gone(code: nil)) == .expired)
        #expect(ApprovalFailure(APIError.http(status: 400, code: "challenge_expired")) == .expired)
        #expect(ApprovalFailure(APIError.http(status: 400, code: "challenge_mismatch")) == .wrongChallenge)
        #expect(ApprovalFailure(APIError.conflict(code: nil)) == .alreadyAnswered)
        #expect(ApprovalFailure(APIError.unauthorized) == .signedOut)
        #expect(ApprovalFailure(APIError.offline) == .offline)
        #expect(ApprovalFailure(APIError.http(status: 503, code: nil)) == .server)
        #expect(ApprovalFailure(PasskeyError.noPasskey) == .noPasskey)
    }
}

@MainActor
@Suite("Approval flow runs effects")
struct ApprovalFlowTests {
    let action: Action
    let challenge: ApprovalChallenge
    let problem: Problem
    let clock = TestClock(1_792_638_600_000)

    init() throws {
        action = try Action.awaiting()
        challenge = try Fixture.decode(ApprovalChallenge.self, "challenge")
        problem = try Fixture.decode(Problem.self, "problem")
    }

    func flow(_ service: FakeApprovalService, _ passkey: FakePasskey) -> ApprovalFlow {
        let clock = clock
        return ApprovalFlow(
            action: action, service: service, passkey: passkey, rpId: "pagerless.dev", now: { clock.now })
    }

    @Test func approveSignsTheServerChallengeOnThisDevice() async throws {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        let passkey = FakePasskey()
        let clock = clock
        passkey.whileShowing = { clock.advance(seconds: 9) }
        let f = flow(service, passkey)

        await f.approve()

        guard case .approved(let a) = f.state else { Issue.record("state \(f.state)"); return }
        #expect(a.state == .approved)
        #expect(f.action.state == .approved)
        #expect(f.spentSeconds == 9)
        #expect(service.calls == ["challenge \(action.id)", "approve \(action.id)"])
        #expect(passkey.challenges == [try #require(Base64URL.decode(challenge.challenge))])
        #expect(passkey.deviceOnlyFlags == [true], "approvals never fall back to another device's passkey")
        #expect(service.proofs == [PasskeyAssertion.sample.approvalProof])
    }

    @Test func cancelledFaceIDSendsNothing() async {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        let f = flow(service, FakePasskey(.failure(.cancelled)))
        await f.approve()
        #expect(f.state == .ready)
        #expect(service.calls == ["challenge \(action.id)"])
    }

    @Test func slowFaceIDExpiresWithoutSending() async {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        let passkey = FakePasskey()
        let clock = clock
        passkey.whileShowing = { clock.advance(seconds: Timing.approvalTtlS + 60) }
        let f = flow(service, passkey)
        await f.approve()
        #expect(f.state == .failed(.expired))
        #expect(!service.calls.contains("approve \(action.id)"))
    }

    @Test func serverRefusalIsLoud() async {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        service.approveResult = .failure(.conflict(code: "already_answered"))
        let f = flow(service, FakePasskey())
        await f.approve()
        #expect(f.state == .failed(.alreadyAnswered))
        #expect(f.action.state == .awaitingApproval)
    }

    @Test func noPasskeyOnThisPhone() async {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        let f = flow(service, FakePasskey(.failure(.noPasskey)))
        await f.approve()
        #expect(f.state == .failed(.noPasskey))
    }

    @Test func handleItAcksThenRejects() async {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        let f = flow(service, FakePasskey())
        await f.handleIt()
        guard case .declined(.handleIt, let a) = f.state else { Issue.record("state \(f.state)"); return }
        #expect(a.state == .rejected)
        #expect(service.calls == ["ack \(problem.id)", "reject \(action.id)"])
    }

    @Test func notNowOnlyRejects() async {
        let service = FakeApprovalService(challenge: challenge, action: action, problem: problem)
        let f = flow(service, FakePasskey())
        await f.notNow()
        #expect(service.calls == ["reject \(action.id)"])
    }

    @Test func undecodableChallengeIsNeverSigned() async {
        var bad = challenge
        bad.challenge = "not base64url!"
        let service = FakeApprovalService(challenge: bad, action: action, problem: problem)
        let passkey = FakePasskey()
        let f = flow(service, passkey)
        await f.approve()
        #expect(f.state == .failed(.wrongChallenge))
        #expect(passkey.challenges.isEmpty)
    }
}
