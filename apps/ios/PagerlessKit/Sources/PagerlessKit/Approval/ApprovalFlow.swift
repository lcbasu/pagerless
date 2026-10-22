import Foundation
import Observation

/// The api calls the approval flow needs. `APIClient` conforms; tests use a fake.
public protocol ApprovalService: Sendable {
    func challenge(actionId: String) async throws(APIError) -> ApprovalChallenge
    func approve(actionId: String, proof: ApprovalProof) async throws(APIError) -> Action
    func reject(actionId: String) async throws(APIError) -> Action
    func ack(problemId: String) async throws(APIError) -> Problem
}

extension APIClient: ApprovalService {}

/// Runs `ApprovalMachine` effects against the api and the passkey. One instance per action on screen.
@MainActor
@Observable
public final class ApprovalFlow {
    public private(set) var state: ApprovalMachine.State
    public private(set) var action: Action
    /// Seconds from when the person opened the ask to when the approval landed (the LCD's "you spent").
    public private(set) var spentSeconds: Int?

    private let service: ApprovalService
    private let passkey: PasskeyAuthorizing
    private let rpId: String
    private let now: @Sendable () -> Date
    private let openedAt: Date

    public init(
        action: Action, service: ApprovalService, passkey: PasskeyAuthorizing, rpId: String,
        openedAt: Date? = nil, now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.action = action
        self.service = service
        self.passkey = passkey
        self.rpId = rpId
        self.now = now
        self.openedAt = openedAt ?? now()
        self.state = ApprovalMachine.initialState(for: action)
    }

    public func approve() async { await send(.approveTapped) }
    public func handleIt() async { await send(.declineTapped(.handleIt)) }
    public func notNow() async { await send(.declineTapped(.notNow)) }

    func send(_ event: ApprovalMachine.Event) async {
        let (next, effects) = ApprovalMachine.reduce(state, event, action: action, now: now().epochMs)
        state = next
        if case .approved(let a) = next {
            action = a
            spentSeconds = max(0, Int(now().timeIntervalSince(openedAt).rounded()))
        }
        if case .declined(_, let a) = next { action = a }
        for effect in effects {
            await send(await run(effect))
        }
    }

    private func run(_ effect: ApprovalMachine.Effect) async -> ApprovalMachine.Event {
        do {
            switch effect {
            case .requestChallenge(let id):
                return .challengeReceived(try await service.challenge(actionId: id))
            case .signWithPasskey(let ch):
                guard let bytes = Base64URL.decode(ch.challenge), !bytes.isEmpty else {
                    return .failed(.wrongChallenge)
                }
                do {
                    let assertion = try await passkey.assert(
                        challenge: bytes, rpId: rpId, allowedCredentials: [], deviceOnly: true)
                    return .passkeySigned(assertion)
                } catch {
                    return error == .cancelled ? .passkeyCancelled : .failed(ApprovalFailure(error))
                }
            case .submitApproval(let id, let proof):
                return .approveSucceeded(try await service.approve(actionId: id, proof: proof))
            case .reject(let id):
                return .declineSucceeded(try await service.reject(actionId: id))
            case .takeOver(let problemId, let actionId):
                _ = try await service.ack(problemId: problemId)
                return .declineSucceeded(try await service.reject(actionId: actionId))
            }
        } catch {
            return .failed(ApprovalFailure(error))
        }
    }
}
