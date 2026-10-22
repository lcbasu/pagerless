import Foundation

/// Every REST route the app calls, in one place.
///
/// Only `POST /v1/actions/:id/challenge` and `POST /v1/actions/:id/approve` are named in the
/// plan. The rest are the app's proposal for cloud/api (tracker task 30) and follow the
/// AccountApi contract one-to-one. Auth is `Authorization: Bearer <session token>`.
public enum Endpoint: Sendable, Equatable {
    // Auth (cloud/api: email link, passkeys)
    case emailLinkStart
    case emailLinkVerify
    case passkeyLoginOptions
    case passkeyLoginVerify
    case passkeyRegisterOptions
    case passkeyRegisterVerify
    case signOut

    // Problems and actions (AccountApi)
    case problems(state: ProblemState?)
    case problem(id: String)
    case ack(problemId: String)
    case challenge(actionId: String)
    case approve(actionId: String)
    case reject(actionId: String)

    // People and channels
    case people
    case person(id: String)
    case channels
    case registerDevice
    case testChannel(id: String)

    public var method: String {
        switch self {
        case .problems, .problem, .people, .channels: "GET"
        case .person: "PUT"
        default: "POST"
        }
    }

    public var path: String {
        switch self {
        case .emailLinkStart: "/v1/auth/email/start"
        case .emailLinkVerify: "/v1/auth/email/verify"
        case .passkeyLoginOptions: "/v1/auth/passkey/login/options"
        case .passkeyLoginVerify: "/v1/auth/passkey/login/verify"
        case .passkeyRegisterOptions: "/v1/auth/passkey/register/options"
        case .passkeyRegisterVerify: "/v1/auth/passkey/register/verify"
        case .signOut: "/v1/auth/sign-out"
        case .problems: "/v1/problems"
        case .problem(let id): "/v1/problems/\(Self.escape(id))"
        case .ack(let id): "/v1/problems/\(Self.escape(id))/ack"
        case .challenge(let id): "/v1/actions/\(Self.escape(id))/challenge"
        case .approve(let id): "/v1/actions/\(Self.escape(id))/approve"
        case .reject(let id): "/v1/actions/\(Self.escape(id))/reject"
        case .people: "/v1/people"
        case .person(let id): "/v1/people/\(Self.escape(id))"
        case .channels: "/v1/channels"
        case .registerDevice: "/v1/channels/push-ios"
        case .testChannel(let id): "/v1/channels/\(Self.escape(id))/test"
        }
    }

    public var query: [URLQueryItem] {
        if case .problems(let state?) = self { return [URLQueryItem(name: "state", value: state.rawValue)] }
        return []
    }

    /// Routes callable without a session.
    public var isPublic: Bool {
        switch self {
        case .emailLinkStart, .emailLinkVerify, .passkeyLoginOptions, .passkeyLoginVerify: true
        default: false
        }
    }

    /// IDs come from the server and deep links (untrusted); never let one change the path shape.
    static func escape(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "_-"))) ?? ""
    }
}

// MARK: Request and response bodies that are API-only (not in packages/schema).

public struct Session: Codable, Hashable, Sendable {
    public var token: String
    /// Null for a brand-new user who has no account membership yet (before setup).
    public var personId: String?
    public var expiresAt: EpochMs

    public init(token: String, personId: String?, expiresAt: EpochMs) {
        self.token = token
        self.personId = personId
        self.expiresAt = expiresAt
    }
}

/// What `/v1/auth/email/verify` and `/v1/auth/passkey/login/verify` return to a native caller:
/// `{ user, isNew, next, session: { token, personId, expiresAt } }`. The app needs only `session`.
public struct SignInResponse: Decodable, Sendable {
    public var session: Session
}

public struct EmailLinkStartBody: Codable, Sendable { public var email: String }
public struct EmailLinkVerifyBody: Codable, Sendable { public var token: String }

/// WebAuthn request options, trimmed to what ASAuthorization needs. Binary fields are base64url.
public struct PasskeyOptions: Codable, Hashable, Sendable {
    public var challenge: String
    public var rpId: String
    /// Registration only.
    public var userId: String?
    public var userName: String?
    /// Login only; empty means "any passkey for this site" (discoverable credential).
    public var allowCredentials: [String]?

    public init(challenge: String, rpId: String, userId: String? = nil, userName: String? = nil,
                allowCredentials: [String]? = nil) {
        self.challenge = challenge
        self.rpId = rpId
        self.userId = userId
        self.userName = userName
        self.allowCredentials = allowCredentials
    }
}

public struct PasskeyLoginBody: Codable, Hashable, Sendable {
    public var credentialId: String
    public var clientDataJSON: String
    public var authenticatorData: String
    public var signature: String
    public var userHandle: String?
}

public struct PasskeyRegisterBody: Codable, Hashable, Sendable {
    public var credentialId: String
    public var clientDataJSON: String
    public var attestationObject: String
}

public struct ProblemList: Codable, Sendable { public var problems: [Problem] }

public struct ProblemDetail: Codable, Hashable, Sendable {
    public var problem: Problem
    public var actions: [Action]

    public init(problem: Problem, actions: [Action]) {
        self.problem = problem
        self.actions = actions
    }
}

public struct PeopleList: Codable, Sendable { public var people: [Person] }
public struct ChannelList: Codable, Sendable { public var channels: [Channel] }

/// Body for `POST /v1/channels/push-ios`: upsert this phone's push channel for the signed-in
/// person (matched server-side by deviceToken). `config` becomes `Channel.config` verbatim:
/// deviceToken (hex), apnsEnv ("sandbox" | "production"), bundleId, criticalAlerts and
/// timeSensitive ("true" | "false", what the person allowed on this phone).
public struct RegisterDeviceBody: Codable, Hashable, Sendable {
    public var kind: ChannelKind = .pushIOS
    public var config: [String: String]
    public var levels: [Level]

    public init(config: [String: String], levels: [Level]) {
        self.config = config
        self.levels = levels
    }
}

public struct EmptyBody: Codable, Sendable { public init() {} }
