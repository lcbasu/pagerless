import Foundation

// Mirrors of the types in packages/schema/src/contracts.ts that reach the phone.

/// `ApprovalChallenge`: issued by `POST /v1/actions/:id/challenge`, bound to one action.
public struct ApprovalChallenge: Codable, Hashable, Sendable {
    public var actionId: String
    /// base64url of the raw WebAuthn challenge bytes.
    public var challenge: String
    public var expiresAt: EpochMs

    public init(actionId: String, challenge: String, expiresAt: EpochMs) {
        self.actionId = actionId
        self.challenge = challenge
        self.expiresAt = expiresAt
    }
}

/// `ApprovalProof`: a discriminated union on `method`. Binary fields are base64url.
public enum ApprovalProof: Codable, Hashable, Sendable {
    case passkey(credentialId: String, clientDataJSON: String, authenticatorData: String, signature: String)
    case tap(sessionId: String)

    enum CodingKeys: String, CodingKey {
        case method, credentialId, clientDataJSON, authenticatorData, signature, sessionId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .method) {
        case "passkey":
            self = .passkey(
                credentialId: try c.decode(String.self, forKey: .credentialId),
                clientDataJSON: try c.decode(String.self, forKey: .clientDataJSON),
                authenticatorData: try c.decode(String.self, forKey: .authenticatorData),
                signature: try c.decode(String.self, forKey: .signature))
        case "tap":
            self = .tap(sessionId: try c.decode(String.self, forKey: .sessionId))
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .method, in: c, debugDescription: "Unknown approval method \(other)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .passkey(credentialId, clientDataJSON, authenticatorData, signature):
            try c.encode("passkey", forKey: .method)
            try c.encode(credentialId, forKey: .credentialId)
            try c.encode(clientDataJSON, forKey: .clientDataJSON)
            try c.encode(authenticatorData, forKey: .authenticatorData)
            try c.encode(signature, forKey: .signature)
        case let .tap(sessionId):
            try c.encode("tap", forKey: .method)
            try c.encode(sessionId, forKey: .sessionId)
        }
    }
}

/// `DeliveryResult`: what "Test my phone" returns.
public struct DeliveryResult: Codable, Hashable, Sendable {
    public var ok: Bool
    public var providerId: String?
    public var error: String?
    public var at: EpochMs

    public init(ok: Bool, providerId: String? = nil, error: String? = nil, at: EpochMs) {
        self.ok = ok
        self.providerId = providerId
        self.error = error
        self.at = at
    }
}

/// `DeliveryRequest.buttons`: what the server offers on the device.
public enum DeliveryButton: String, LenientStringEnum {
    case approve, ack, open
    case takeOver = "take_over"
    case unknown = "_unknown"
}

/// `Timing` defaults from contracts.ts that the app relies on.
public enum Timing {
    public static let escalateStepS = 300
    public static let approvalTtlS = 600
}
