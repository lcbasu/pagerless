import Foundation
@testable import PagerlessKit

enum Fixture {
    static func data(_ name: String) throws -> Data {
        guard let url = Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures") else {
            throw CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: name])
        }
        return try Data(contentsOf: url)
    }

    static func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try JSONDecoder().decode(T.self, from: data(name))
    }

    static func object(_ name: String) throws -> [String: Any] {
        // Force cast is safe in tests: every fixture is a JSON object.
        try JSONSerialization.jsonObject(with: data(name)) as! [String: Any]
    }
}

/// Re-encode and compare as JSON objects, so key order and number formatting don't matter.
func jsonEqual(_ a: Data, _ b: Data) throws -> Bool {
    let x = try JSONSerialization.jsonObject(with: a) as? NSDictionary
    let y = try JSONSerialization.jsonObject(with: b) as? NSDictionary
    return x == y
}

extension Action {
    static func awaiting() throws -> Action { try Fixture.decode(Action.self, "action-awaiting") }
}

/// Records requests and replays canned responses.
final class FakeTransport: HTTPTransport, @unchecked Sendable {
    struct Reply {
        var status: Int
        var body: Data
    }

    private let lock = NSLock()
    private var replies: [String: [Reply]] = [:]
    private(set) var requests: [URLRequest] = []
    var error: Error?

    func on(_ method: String, _ path: String, status: Int = 200, json: String) {
        lock.withLock { replies["\(method) \(path)", default: []].append(Reply(status: status, body: Data(json.utf8))) }
    }

    func on(_ method: String, _ path: String, status: Int = 200, fixture: String) throws {
        let body = try Fixture.data(fixture)
        lock.withLock { replies["\(method) \(path)", default: []].append(Reply(status: status, body: body)) }
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let reply: Reply? = try lock.withLock {
            requests.append(request)
            if let error { throw error }
            let key = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
            guard var queue = replies[key], !queue.isEmpty else { return nil }
            let r = queue.removeFirst()
            replies[key] = queue.isEmpty ? [r] : queue
            return r
        }
        let r = reply ?? Reply(status: 404, body: Data(#"{"error":{"code":"no_route"}}"#.utf8))
        // Force unwraps are safe: the request URL is always set by APIClient.
        let http = HTTPURLResponse(url: request.url!, statusCode: r.status, httpVersion: nil, headerFields: nil)!
        return (r.body, http)
    }
}

/// Scripted approval API.
final class FakeApprovalService: ApprovalService, @unchecked Sendable {
    private let lock = NSLock()
    var challengeResult: Result<ApprovalChallenge, APIError>
    var approveResult: Result<Action, APIError>
    var rejectResult: Result<Action, APIError>
    var ackResult: Result<Problem, APIError>
    private(set) var calls: [String] = []
    private(set) var proofs: [ApprovalProof] = []

    init(challenge: ApprovalChallenge, action: Action, problem: Problem) {
        var approved = action
        approved.state = .approved
        approved.approval = Approval(personId: "per_me", at: 1, method: .passkey)
        var rejected = action
        rejected.state = .rejected
        challengeResult = .success(challenge)
        approveResult = .success(approved)
        rejectResult = .success(rejected)
        ackResult = .success(problem)
    }

    private func record(_ s: String) { lock.withLock { calls.append(s) } }

    func challenge(actionId: String) async throws(APIError) -> ApprovalChallenge {
        record("challenge \(actionId)")
        return try challengeResult.get()
    }

    func approve(actionId: String, proof: ApprovalProof) async throws(APIError) -> Action {
        record("approve \(actionId)")
        lock.withLock { proofs.append(proof) }
        return try approveResult.get()
    }

    func reject(actionId: String) async throws(APIError) -> Action {
        record("reject \(actionId)")
        return try rejectResult.get()
    }

    func ack(problemId: String) async throws(APIError) -> Problem {
        record("ack \(problemId)")
        return try ackResult.get()
    }
}

final class FakePasskey: PasskeyAuthorizing, @unchecked Sendable {
    private let lock = NSLock()
    var result: Result<PasskeyAssertion, PasskeyError>
    private(set) var challenges: [Data] = []
    private(set) var deviceOnlyFlags: [Bool] = []
    /// Called while "Face ID is showing", to simulate time passing.
    var whileShowing: (@Sendable () -> Void)?

    init(_ result: Result<PasskeyAssertion, PasskeyError> = .success(.sample)) { self.result = result }

    func assert(challenge: Data, rpId: String, allowedCredentials: [Data], deviceOnly: Bool)
        async throws(PasskeyError) -> PasskeyAssertion
    {
        lock.withLock {
            challenges.append(challenge)
            deviceOnlyFlags.append(deviceOnly)
        }
        whileShowing?()
        return try result.get()
    }

    func register(challenge: Data, rpId: String, userId: Data, userName: String)
        async throws(PasskeyError) -> PasskeyRegistration
    {
        PasskeyRegistration(credentialId: Data([1]), clientDataJSON: Data([2]), attestationObject: Data([3]))
    }
}

extension PasskeyAssertion {
    static let sample = PasskeyAssertion(
        credentialId: Data([1, 2, 3]), clientDataJSON: Data(#"{"type":"webauthn.get"}"#.utf8),
        authenticatorData: Data([0x49, 0x96, 0x0d]), signature: Data([0x30, 0x45, 0x02, 0x21]))
}

/// A settable clock.
final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var ms: EpochMs
    init(_ ms: EpochMs) { self.ms = ms }
    var now: Date { lock.withLock { Date(epochMs: ms) } }
    func advance(seconds: Int) { lock.withLock { ms += EpochMs(seconds) * 1000 } }
}
