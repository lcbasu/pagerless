import Foundation
import Testing
@testable import PagerlessKit

@Suite("API client")
struct APIClientTests {
    let transport = FakeTransport()

    func client(token: String? = "tok_1", unauthorized: (@Sendable () async -> Void)? = nil) -> APIClient {
        APIClient(
            config: .local, transport: transport, token: { token }, onUnauthorized: unauthorized ?? {})
    }

    @Test func listsProblemsWithStateFilterAndBearer() async throws {
        try transport.on("GET", "/v1/problems", fixture: "problems-list")
        let problems = try await client().problems(state: .open)
        #expect(problems.count == 2)
        let req = try #require(transport.requests.first)
        #expect(req.url?.absoluteString == "http://localhost:8787/v1/problems?state=open")
        #expect(req.value(forHTTPHeaderField: "Authorization") == "Bearer tok_1")
    }

    @Test func challengeThenApprovePostsTheProof() async throws {
        let id = "act_01JB2Y3Z4A5B6C7D8E9F0G1H2N"
        try transport.on("POST", "/v1/actions/\(id)/challenge", fixture: "challenge")
        try transport.on("POST", "/v1/actions/\(id)/approve", fixture: "action-done")
        let api = client()
        let ch = try await api.challenge(actionId: id)
        #expect(ch.actionId == id)
        let proof = PasskeyAssertion.sample.approvalProof
        let action = try await api.approve(actionId: id, proof: proof)
        #expect(action.state == .done)
        let body = try #require(transport.requests.last?.httpBody)
        #expect(try JSONDecoder().decode(ApprovalProof.self, from: body) == proof)
        let obj = try #require(try JSONSerialization.jsonObject(with: body) as? [String: String])
        #expect(obj["method"] == "passkey")
        #expect(transport.requests.last?.value(forHTTPHeaderField: "Content-Type") == "application/json")
    }

    @Test func publicAuthRoutesSendNoToken() async throws {
        transport.on("POST", "/v1/auth/email/start", status: 204, json: "")
        try await client().startEmailLink(email: "maya@example.com")
        let req = try #require(transport.requests.first)
        #expect(req.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(String(data: try #require(req.httpBody), encoding: .utf8) == #"{"email":"maya@example.com"}"#)
    }

    @Test func statusCodesMapToTypedErrors() async {
        let id = "act_X1"
        transport.on("POST", "/v1/actions/\(id)/approve", status: 409, json: #"{"error":{"code":"already_answered"}}"#)
        await #expect(throws: APIError.conflict(code: "already_answered")) {
            try await client().approve(actionId: id, proof: .tap(sessionId: "s"))
        }
        transport.on("POST", "/v1/actions/\(id)/challenge", status: 410, json: #"{"code":"challenge_expired"}"#)
        await #expect(throws: APIError.gone(code: "challenge_expired")) { try await client().challenge(actionId: id) }
        transport.on("GET", "/v1/problems/prb_1", status: 500, json: "oops")
        await #expect(throws: APIError.http(status: 500, code: nil)) { try await client().problem(id: "prb_1") }
    }

    @Test func unauthorizedSignsOut() async {
        let flag = Flag()
        transport.on("GET", "/v1/people", status: 401, json: "{}")
        await #expect(throws: APIError.unauthorized) {
            try await client(unauthorized: { flag.set() }).people()
        }
        #expect(flag.value)
    }

    @Test func offlineIsItsOwnError() async {
        transport.error = URLError(.notConnectedToInternet)
        await #expect(throws: APIError.offline) { try await client().channels() }
        #expect(APIError.offline.plainMessage.contains("No internet"))
    }

    @Test func badJSONIsADecodingError() async {
        transport.on("GET", "/v1/channels", json: #"{"channels":[{"id":1}]}"#)
        await #expect {
            try await client().channels()
        } throws: { error in
            if case APIError.decoding = error { return true }
            return false
        }
    }

    @Test func idsCannotChangeThePath() {
        #expect(Endpoint.problem(id: "../people").path == "/v1/problems/%2E%2E%2Fpeople")
        #expect(Endpoint.approve(actionId: "a/b?c").path == "/v1/actions/a%2Fb%3Fc/approve")
    }

    @Test func baseURLWithPathPrefix() async throws {
        let api = APIClient(
            config: APIConfig(baseURL: try #require(URL(string: "https://api.pagerless.dev/edge/"))),
            transport: transport, token: { nil })
        let req = await api.makeRequest(.people, body: nil)
        #expect(req.url?.absoluteString == "https://api.pagerless.dev/edge/v1/people")
    }
}

final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var v = false
    var value: Bool { lock.withLock { v } }
    func set() { lock.withLock { v = true } }
}
