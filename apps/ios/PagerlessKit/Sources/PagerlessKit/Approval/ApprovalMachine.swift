import Foundation

/// Why an approval did not go through, in terms the screen can act on.
public enum ApprovalFailure: Error, Equatable, Sendable {
    /// The server's challenge timed out (Timing.approvalTtlS). Ask again.
    case expired
    /// Someone else already approved or declined, or the action moved on.
    case alreadyAnswered
    /// The challenge was not for this action. Never sign it.
    case wrongChallenge
    case signedOut
    case noPasskey
    case passkeyFailed
    case offline
    case server

    public var canRetry: Bool {
        switch self {
        case .expired, .passkeyFailed, .offline, .server: true
        case .alreadyAnswered, .wrongChallenge, .signedOut, .noPasskey: false
        }
    }

    public var plainMessage: String {
        switch self {
        case .expired: "That took too long, so the ask expired. Try again."
        case .alreadyAnswered: "Someone already answered this one."
        case .wrongChallenge: "Something didn't match, so nothing was approved. Open the problem and try again."
        case .signedOut: "You were signed out. Sign in, then approve."
        case .noPasskey: "Face ID isn't set up for Pagerless on this phone yet. Turn it on in Settings."
        case .passkeyFailed: "Face ID didn't work. Try again."
        case .offline: "No internet. Nothing was approved. Try again."
        case .server: "Pagerless had a problem. Nothing was approved. Try again."
        }
    }

    public init(_ error: APIError) {
        switch error {
        case .gone: self = .expired
        case .conflict, .notFound: self = .alreadyAnswered
        case .unauthorized: self = .signedOut
        case .offline: self = .offline
        case .http(let status, let code):
            if code == "challenge_expired" { self = .expired }
            else if status == 400 && code == "challenge_mismatch" { self = .wrongChallenge }
            else { self = .server }
        case .transport, .decoding, .invalidResponse: self = .server
        }
    }

    public init(_ error: PasskeyError) {
        switch error {
        case .noPasskey: self = .noPasskey
        case .badChallenge: self = .wrongChallenge
        case .cancelled, .failed: self = .passkeyFailed
        }
    }
}

/// The approve / "I'll handle it" / "Not now" flow for one action, as a pure state machine.
/// `reduce` has no side effects; it returns the effects for the driver (`ApprovalFlow`) to run.
public enum ApprovalMachine {
    public enum Decline: Equatable, Sendable {
        /// "I'll handle it": take the problem (ack) and tell the helper not to act.
        case handleIt
        /// "Not now": say no to this fix. The problem keeps alerting as normal.
        case notNow
    }

    public enum State: Equatable, Sendable {
        /// The action is not waiting for anyone (already approved, running, done...).
        case notAsking(ActionState)
        case ready
        case requestingChallenge
        case awaitingPasskey(ApprovalChallenge)
        case submitting
        case approved(Action)
        case declining(Decline)
        case declined(Decline, Action)
        case failed(ApprovalFailure)

        public var isBusy: Bool {
            switch self {
            case .requestingChallenge, .awaitingPasskey, .submitting, .declining: true
            default: false
            }
        }

        public var canAct: Bool {
            switch self {
            case .ready: true
            case .failed(let f): f.canRetry
            default: false
            }
        }
    }

    public enum Event: Equatable, Sendable {
        case approveTapped
        case challengeReceived(ApprovalChallenge)
        case passkeySigned(PasskeyAssertion)
        case passkeyCancelled
        case approveSucceeded(Action)
        case declineTapped(Decline)
        case declineSucceeded(Action)
        case failed(ApprovalFailure)
    }

    public enum Effect: Equatable, Sendable {
        case requestChallenge(actionId: String)
        case signWithPasskey(ApprovalChallenge)
        case submitApproval(actionId: String, proof: ApprovalProof)
        case reject(actionId: String)
        case takeOver(problemId: String, actionId: String)
    }

    public static func initialState(for action: Action) -> State {
        action.state == .awaitingApproval ? .ready : .notAsking(action.state)
    }

    public static func reduce(
        _ state: State, _ event: Event, action: Action, now: EpochMs
    ) -> (State, [Effect]) {
        switch (state, event) {
        case (_, .approveTapped) where state.canAct:
            return (.requestingChallenge, [.requestChallenge(actionId: action.id)])

        case (.requestingChallenge, .challengeReceived(let ch)):
            // A challenge for another action must never be signed: that would approve the wrong fix.
            guard ch.actionId == action.id else { return (.failed(.wrongChallenge), []) }
            guard ch.expiresAt > now else { return (.failed(.expired), []) }
            return (.awaitingPasskey(ch), [.signWithPasskey(ch)])

        case (.awaitingPasskey(let ch), .passkeySigned(let assertion)):
            // The Face ID sheet can sit open; don't send a proof the server will refuse.
            guard ch.expiresAt > now else { return (.failed(.expired), []) }
            return (.submitting, [.submitApproval(actionId: action.id, proof: assertion.approvalProof)])

        case (.awaitingPasskey, .passkeyCancelled):
            return (.ready, [])

        case (.submitting, .approveSucceeded(let a)):
            return (.approved(a), [])

        case (_, .declineTapped(let d)) where state.canAct:
            switch d {
            case .handleIt: return (.declining(d), [.takeOver(problemId: action.problemId, actionId: action.id)])
            case .notNow: return (.declining(d), [.reject(actionId: action.id)])
            }

        case (.declining(let d), .declineSucceeded(let a)):
            return (.declined(d, a), [])

        case (let s, .failed(let f)) where s.isBusy:
            return (.failed(f), [])

        default:
            // Double taps, late callbacks and out-of-order events are ignored, never acted on twice.
            return (state, [])
        }
    }
}
