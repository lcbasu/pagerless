import AuthenticationServices
import Foundation

/// A WebAuthn assertion, raw bytes as returned by the platform.
public struct PasskeyAssertion: Equatable, Sendable {
    public var credentialId: Data
    public var clientDataJSON: Data
    public var authenticatorData: Data
    public var signature: Data
    public var userHandle: Data?

    public init(credentialId: Data, clientDataJSON: Data, authenticatorData: Data, signature: Data,
                userHandle: Data? = nil) {
        self.credentialId = credentialId
        self.clientDataJSON = clientDataJSON
        self.authenticatorData = authenticatorData
        self.signature = signature
        self.userHandle = userHandle
    }

    /// `ApprovalProof` for `POST /v1/actions/:id/approve`.
    public var approvalProof: ApprovalProof {
        .passkey(
            credentialId: Base64URL.encode(credentialId),
            clientDataJSON: Base64URL.encode(clientDataJSON),
            authenticatorData: Base64URL.encode(authenticatorData),
            signature: Base64URL.encode(signature))
    }

    public var loginBody: PasskeyLoginBody {
        PasskeyLoginBody(
            credentialId: Base64URL.encode(credentialId),
            clientDataJSON: Base64URL.encode(clientDataJSON),
            authenticatorData: Base64URL.encode(authenticatorData),
            signature: Base64URL.encode(signature),
            userHandle: userHandle.map(Base64URL.encode))
    }
}

public struct PasskeyRegistration: Equatable, Sendable {
    public var credentialId: Data
    public var clientDataJSON: Data
    public var attestationObject: Data

    public var body: PasskeyRegisterBody {
        PasskeyRegisterBody(
            credentialId: Base64URL.encode(credentialId),
            clientDataJSON: Base64URL.encode(clientDataJSON),
            attestationObject: Base64URL.encode(attestationObject))
    }
}

public enum PasskeyError: Error, Equatable, Sendable {
    /// The person closed the Face ID sheet. Not an error to shout about.
    case cancelled
    /// No passkey for this site on this phone.
    case noPasskey
    case badChallenge
    case failed(String)

    public var plainMessage: String {
        switch self {
        case .cancelled: "Cancelled."
        case .noPasskey: "Face ID isn't set up for Pagerless on this phone yet. Turn it on in Settings."
        case .badChallenge: "That ask was not valid. Ask again."
        case .failed: "Face ID didn't work. Try again."
        }
    }
}

/// Seam over ASAuthorization so the approval flow is testable without Face ID.
public protocol PasskeyAuthorizing: Sendable {
    /// `deviceOnly` skips the "use a phone nearby" QR sheet: approvals must be signed on this phone.
    func assert(challenge: Data, rpId: String, allowedCredentials: [Data], deviceOnly: Bool)
        async throws(PasskeyError) -> PasskeyAssertion
    func register(challenge: Data, rpId: String, userId: Data, userName: String)
        async throws(PasskeyError) -> PasskeyRegistration
}

/// Platform passkeys (Face ID / Touch ID) via ASAuthorizationController.
/// Needs the `webcredentials:<rpId>` associated domain and an apple-app-site-association file.
@MainActor
public final class SystemPasskeyAuthorizer: NSObject, PasskeyAuthorizing, @unchecked Sendable {
    private let anchor: @MainActor () -> ASPresentationAnchor
    private var pending: CheckedContinuation<ASAuthorization, Error>?
    private var controller: ASAuthorizationController?

    public init(anchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.anchor = anchor
    }

    public nonisolated func assert(challenge: Data, rpId: String, allowedCredentials: [Data], deviceOnly: Bool)
        async throws(PasskeyError) -> PasskeyAssertion
    {
        let auth = try await perform(deviceOnly: deviceOnly) {
            let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
            let request = provider.createCredentialAssertionRequest(challenge: challenge)
            request.allowedCredentials = allowedCredentials.map {
                ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
            }
            request.userVerificationPreference = .required
            return request
        }
        guard let c = auth.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
            throw .failed("unexpected credential type")
        }
        return PasskeyAssertion(
            credentialId: c.credentialID, clientDataJSON: c.rawClientDataJSON,
            authenticatorData: c.rawAuthenticatorData, signature: c.signature, userHandle: c.userID)
    }

    public nonisolated func register(challenge: Data, rpId: String, userId: Data, userName: String)
        async throws(PasskeyError) -> PasskeyRegistration
    {
        let auth = try await perform(deviceOnly: false) {
            let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
            let request = provider.createCredentialRegistrationRequest(
                challenge: challenge, name: userName, userID: userId)
            request.userVerificationPreference = .required
            return request
        }
        guard let c = auth.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let attestation = c.rawAttestationObject
        else { throw .failed("unexpected credential type") }
        return PasskeyRegistration(
            credentialId: c.credentialID, clientDataJSON: c.rawClientDataJSON, attestationObject: attestation)
    }

    private nonisolated func perform(
        deviceOnly: Bool, _ makeRequest: @escaping @MainActor @Sendable () -> ASAuthorizationRequest
    ) async throws(PasskeyError) -> ASAuthorization {
        do {
            return try await run(deviceOnly: deviceOnly, makeRequest)
        } catch let e as ASAuthorizationError {
            switch e.code {
            case .canceled: throw deviceOnly ? .noPasskey : .cancelled
            case .notHandled, .notInteractive: throw .noPasskey
            default: throw .failed("ASAuthorizationError \(e.code.rawValue)")
            }
        } catch let e as PasskeyError {
            throw e
        } catch {
            throw .failed(String(describing: error))
        }
    }

    private func run(deviceOnly: Bool, _ makeRequest: @MainActor () -> ASAuthorizationRequest) async throws
        -> ASAuthorization
    {
        if pending != nil { throw PasskeyError.failed("another Face ID request is open") }
        return try await withCheckedThrowingContinuation { cont in
            pending = cont
            let c = ASAuthorizationController(authorizationRequests: [makeRequest()])
            c.delegate = self
            c.presentationContextProvider = self
            controller = c
            #if os(iOS)
            if deviceOnly {
                c.performRequests(options: .preferImmediatelyAvailableCredentials)
            } else {
                c.performRequests()
            }
            #else
            c.performRequests()
            #endif
        }
    }

    private func finish(_ result: Result<ASAuthorization, Error>) {
        let cont = pending
        pending = nil
        controller = nil
        cont?.resume(with: result)
    }
}

extension SystemPasskeyAuthorizer: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public nonisolated func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        MainActor.assumeIsolated { finish(.success(authorization)) }
    }

    public nonisolated func authorizationController(
        controller: ASAuthorizationController, didCompleteWithError error: Error
    ) {
        MainActor.assumeIsolated { finish(.failure(error)) }
    }

    public nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated { anchor() }
    }
}
