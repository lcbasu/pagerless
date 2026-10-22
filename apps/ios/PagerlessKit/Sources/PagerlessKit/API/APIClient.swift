import Foundation

/// The single side-effect seam for HTTP. Tests inject a fake; the app uses `URLSession`.
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

extension URLSession: HTTPTransport {
    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await data(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        return (data, http)
    }
}

/// Typed API errors. `code` is the server's machine code (e.g. "challenge_expired"); user-facing
/// text comes from `plainMessage`, never from server-provided strings.
public enum APIError: Error, Equatable, Sendable {
    case unauthorized
    case notFound
    case conflict(code: String?)
    case gone(code: String?)
    case http(status: Int, code: String?)
    case offline
    case transport(String)
    case decoding(String)
    case invalidResponse

    public var code: String? {
        switch self {
        case .conflict(let c), .gone(let c), .http(_, let c): c
        default: nil
        }
    }

    /// Plain words for the person holding the phone.
    public var plainMessage: String {
        switch self {
        case .unauthorized: "You were signed out. Sign in again."
        case .notFound: "That's gone. It may have been closed already."
        case .conflict: "Someone already answered this one."
        case .gone: "This ask timed out. Ask again."
        case .offline: "No internet. Check your connection and try again."
        case .http(let s, _) where s >= 500: "Pagerless had a problem. Try again in a moment."
        case .http, .transport, .decoding, .invalidResponse: "Something went wrong. Try again."
        }
    }
}

public struct APIConfig: Sendable, Equatable {
    public var baseURL: URL
    public var timeout: TimeInterval

    public init(baseURL: URL, timeout: TimeInterval = 15) {
        self.baseURL = baseURL
        self.timeout = timeout
    }

    /// Simulator default: the local api worker (`wrangler dev` on :8787).
    // Force unwrap is safe: a constant, valid URL literal.
    public static let local = APIConfig(baseURL: URL(string: "http://localhost:8787")!)
}

/// REST client for cloud/api. Stateless apart from injected collaborators.
public struct APIClient: Sendable {
    public let config: APIConfig
    let transport: HTTPTransport
    let token: @Sendable () async -> String?
    let onUnauthorized: @Sendable () async -> Void

    public init(
        config: APIConfig,
        transport: HTTPTransport,
        token: @escaping @Sendable () async -> String?,
        onUnauthorized: @escaping @Sendable () async -> Void = {}
    ) {
        self.config = config
        self.transport = transport
        self.token = token
        self.onUnauthorized = onUnauthorized
    }

    static let decoder = JSONDecoder()
    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return e
    }()

    // MARK: Requests

    public func makeRequest(_ endpoint: Endpoint, body: Data?) async -> URLRequest {
        var components = URLComponents(url: config.baseURL, resolvingAgainstBaseURL: false)
            ?? URLComponents()
        let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.percentEncodedPath = basePath + endpoint.path
        let query = endpoint.query
        components.queryItems = query.isEmpty ? nil : query
        // Force unwrap is safe: components come from a valid base URL plus an escaped path.
        var req = URLRequest(url: components.url!, timeoutInterval: config.timeout)
        req.httpMethod = endpoint.method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if !endpoint.isPublic, let t = await token() {
            req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization")
        }
        return req
    }

    public func send<Response: Decodable>(
        _ endpoint: Endpoint, as: Response.Type = Response.self
    ) async throws(APIError) -> Response {
        try await send(endpoint, body: Optional<EmptyBody>.none, as: Response.self)
    }

    public func send<Body: Encodable, Response: Decodable>(
        _ endpoint: Endpoint, body: Body?, as: Response.Type = Response.self
    ) async throws(APIError) -> Response {
        let data = try await raw(endpoint, body: body)
        if Response.self == EmptyBody.self, let empty = EmptyBody() as? Response { return empty }
        do {
            return try Self.decoder.decode(Response.self, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    func raw<Body: Encodable>(_ endpoint: Endpoint, body: Body?) async throws(APIError) -> Data {
        let encoded: Data?
        do {
            encoded = try body.map { try Self.encoder.encode($0) }
        } catch {
            throw APIError.decoding("encode: \(error)")
        }
        let request = await makeRequest(endpoint, body: encoded)
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport.send(request)
        } catch let e as APIError {
            throw e
        } catch let e as URLError
            where [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost]
            .contains(e.code)
        {
            throw APIError.offline
        } catch {
            throw APIError.transport(String(describing: error))
        }
        switch response.statusCode {
        case 200..<300:
            return data
        case 401:
            await onUnauthorized()
            throw APIError.unauthorized
        case 404:
            throw APIError.notFound
        case 409:
            throw APIError.conflict(code: Self.errorCode(data))
        case 410:
            throw APIError.gone(code: Self.errorCode(data))
        default:
            throw APIError.http(status: response.statusCode, code: Self.errorCode(data))
        }
    }

    /// Reads `{"error":{"code":"..."}}` or `{"code":"..."}` or `{"error":"..."}`; nil otherwise.
    static func errorCode(_ data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let err = obj["error"] as? [String: Any], let code = err["code"] as? String { return code }
        if let code = obj["code"] as? String { return code }
        if let err = obj["error"] as? String { return err }
        return nil
    }
}

// MARK: Typed calls

extension APIClient {
    public func problems(state: ProblemState? = nil) async throws(APIError) -> [Problem] {
        try await send(.problems(state: state), as: ProblemList.self).problems
    }

    public func problem(id: String) async throws(APIError) -> ProblemDetail {
        try await send(.problem(id: id))
    }

    public func ack(problemId: String) async throws(APIError) -> Problem {
        try await send(.ack(problemId: problemId), body: EmptyBody())
    }

    public func challenge(actionId: String) async throws(APIError) -> ApprovalChallenge {
        try await send(.challenge(actionId: actionId), body: EmptyBody())
    }

    public func approve(actionId: String, proof: ApprovalProof) async throws(APIError) -> Action {
        try await send(.approve(actionId: actionId), body: proof)
    }

    public func reject(actionId: String) async throws(APIError) -> Action {
        try await send(.reject(actionId: actionId), body: EmptyBody())
    }

    public func people() async throws(APIError) -> [Person] {
        try await send(.people, as: PeopleList.self).people
    }

    public func updatePerson(_ person: Person) async throws(APIError) -> Person {
        try await send(.person(id: person.id), body: person)
    }

    public func channels() async throws(APIError) -> [Channel] {
        try await send(.channels, as: ChannelList.self).channels
    }

    public func registerDevice(_ body: RegisterDeviceBody) async throws(APIError) -> Channel {
        try await send(.registerDevice, body: body)
    }

    public func testChannel(id: String) async throws(APIError) -> DeliveryResult {
        try await send(.testChannel(id: id), body: EmptyBody())
    }

    public func startEmailLink(email: String) async throws(APIError) {
        let _: EmptyBody = try await send(.emailLinkStart, body: EmailLinkStartBody(email: email))
    }

    public func verifyEmailLink(token: String) async throws(APIError) -> Session {
        let r: SignInResponse = try await send(.emailLinkVerify, body: EmailLinkVerifyBody(token: token))
        return r.session
    }

    public func passkeyLoginOptions() async throws(APIError) -> PasskeyOptions {
        try await send(.passkeyLoginOptions, body: EmptyBody())
    }

    public func passkeyLoginVerify(_ body: PasskeyLoginBody) async throws(APIError) -> Session {
        let r: SignInResponse = try await send(.passkeyLoginVerify, body: body)
        return r.session
    }

    public func passkeyRegisterOptions() async throws(APIError) -> PasskeyOptions {
        try await send(.passkeyRegisterOptions, body: EmptyBody())
    }

    public func passkeyRegisterVerify(_ body: PasskeyRegisterBody) async throws(APIError) {
        let _: EmptyBody = try await send(.passkeyRegisterVerify, body: body)
    }

    public func signOut() async throws(APIError) {
        let _: EmptyBody = try await send(.signOut, body: EmptyBody())
    }
}
