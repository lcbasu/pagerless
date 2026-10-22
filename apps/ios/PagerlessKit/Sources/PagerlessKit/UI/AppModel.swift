import Foundation
import Observation
import UserNotifications

#if canImport(UIKit)
import UIKit
#endif

/// Build-time settings, read from Info.plist (filled from Config/*.xcconfig).
public struct AppConfig: Sendable, Equatable {
    public var api: APIConfig
    /// WebAuthn relying party, must match the `webcredentials:` associated domain.
    public var rpId: String
    /// Hosts whose https links open the app (universal links): the web host from the build config.
    public var appHosts: Set<String>
    public var bundleId: String
    public var apnsSandbox: Bool
    /// Set by the app from the `CRITICAL_ALERTS` compile flag (entitlement present at build time).
    public var criticalEntitled: Bool

    public init(api: APIConfig, rpId: String, appHosts: Set<String>, bundleId: String, apnsSandbox: Bool,
                criticalEntitled: Bool) {
        self.api = api
        self.rpId = rpId
        self.appHosts = appHosts
        self.bundleId = bundleId
        self.apnsSandbox = apnsSandbox
        self.criticalEntitled = criticalEntitled
    }

    public static func from(info: [String: Any], criticalEntitled: Bool) -> AppConfig {
        let base = (info["PLAPIBaseURL"] as? String).flatMap(URL.init(string:)) ?? APIConfig.local.baseURL
        // PLWebHost (from PAGERLESS_WEB_HOST) is the web app's host: sign-in emails and alert links
        // point there. PLAppHosts is the older space-separated list, still honoured if present.
        let hosts = [info["PLWebHost"] as? String, info["PLAppHosts"] as? String]
            .compactMap { $0 }
            .flatMap { $0.split(separator: " ") }
            .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
            .filter { !$0.isEmpty }
        return AppConfig(
            api: APIConfig(baseURL: base),
            rpId: info["PLPasskeyRPID"] as? String ?? "localhost",
            appHosts: Set(hosts),
            bundleId: info["CFBundleIdentifier"] as? String ?? "dev.pagerless.app",
            apnsSandbox: (info["PLAPNSEnvironment"] as? String ?? "development") != "production",
            criticalEntitled: criticalEntitled)
    }
}

public struct PendingApproval: Equatable, Sendable {
    public var problemId: String
    public var actionId: String?

    public init(problemId: String, actionId: String?) {
        self.problemId = problemId
        self.actionId = actionId
    }

    /// Whether this pending tap is for `action` on screen.
    public func matches(_ action: Action) -> Bool {
        action.problemId == problemId && (actionId == nil || actionId == action.id)
    }
}

@MainActor
private final class WeakModel {
    weak var model: AppModel?
}

/// App-wide state and the side effects that touch more than one screen.
@MainActor
@Observable
public final class AppModel {
    public private(set) var session: Session?
    public private(set) var problems: [Problem] = []
    public private(set) var loading = false
    public var listError: String?
    /// Navigation: problem IDs pushed on the Problems stack.
    public var path: [String] = []
    /// Set when the person tapped "Approve" on a notification or link; the problem screen starts
    /// Face ID for that action (or for the one waiting action when `actionId` is nil).
    public var pendingApproval: PendingApproval?
    public var selectedTab: Tab = .problems
    public private(set) var permission: PushPermission?
    public private(set) var myPhone: Channel?
    public var banner: String?

    public enum Tab: Hashable { case problems, settings }

    public let config: AppConfig
    public let api: APIClient
    public let passkey: PasskeyAuthorizing
    let store: SessionStore
    let defaults: UserDefaults
    /// Email sign-in tokens this run has already opened (memory only; they are single-use).
    @ObservationIgnored private var signInTokensSeen: Set<String> = []

    public init(config: AppConfig, store: SessionStore, passkey: PasskeyAuthorizing,
                transport: HTTPTransport = URLSession.shared, defaults: UserDefaults = .standard) {
        self.config = config
        self.store = store
        self.passkey = passkey
        self.defaults = defaults
        self.session = store.load()
        let relay = WeakModel()
        self.api = APIClient(
            config: config.api, transport: transport,
            token: { store.load()?.token },
            onUnauthorized: { await relay.model?.signedOutByServer() })
        relay.model = self
    }

    public var isSignedIn: Bool { session != nil }

    // MARK: Sign in

    public func startEmailLink(email: String) async throws(APIError) {
        try await api.startEmailLink(email: email.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    public func signInWithPasskey() async throws -> Void {
        let options = try await api.passkeyLoginOptions()
        guard let challenge = Base64URL.decode(options.challenge) else { throw PasskeyError.badChallenge }
        let allowed = (options.allowCredentials ?? []).compactMap(Base64URL.decode)
        let assertion = try await passkey.assert(
            challenge: challenge, rpId: options.rpId, allowedCredentials: allowed, deviceOnly: false)
        try await didSignIn(api.passkeyLoginVerify(assertion.loginBody))
    }

    /// "Turn on Face ID approvals": create this phone's passkey for the signed-in person.
    public func registerPasskey() async throws {
        let options = try await api.passkeyRegisterOptions()
        guard let challenge = Base64URL.decode(options.challenge),
              let userId = options.userId.flatMap(Base64URL.decode)
        else { throw PasskeyError.badChallenge }
        let reg = try await passkey.register(
            challenge: challenge, rpId: options.rpId, userId: userId, userName: options.userName ?? "Pagerless")
        try await api.passkeyRegisterVerify(reg.body)
        defaults.set(true, forKey: "pl.passkeyRegistered")
    }

    public var passkeyRegistered: Bool { defaults.bool(forKey: "pl.passkeyRegistered") }

    func didSignIn(_ session: Session) async throws {
        try store.save(session)
        self.session = session
        await refresh()
        await enablePush()
    }

    public func signOut() async {
        try? await api.signOut()
        clearSession()
    }

    private func signedOutByServer() {
        guard session != nil else { return }
        clearSession()
        banner = APIError.unauthorized.plainMessage
    }

    private func clearSession() {
        store.clear()
        session = nil
        problems = []
        path = []
        myPhone = nil
    }

    // MARK: Problems

    public func refresh() async {
        guard isSignedIn else { return }
        loading = true
        defer { loading = false }
        do {
            problems = try await api.problems()
                .sorted { ($0.state == .resolved ? 1 : 0, -$0.lastSeenAt) < ($1.state == .resolved ? 1 : 0, -$1.lastSeenAt) }
            listError = nil
        } catch {
            listError = error.plainMessage
        }
    }

    // MARK: Links and notifications

    public func open(url: URL) async {
        switch DeepLink.parse(url, appHosts: config.appHosts) {
        case .emailSignIn(let token)?:
            // The same link opened again (Mail re-opens it, a second tap, or while the first is
            // still signing in): links are single-use, so asking again can only fail. Ignore it.
            guard !signInTokensSeen.contains(token) else { return }
            signInTokensSeen.insert(token)
            do {
                try await didSignIn(api.verifyEmailLink(token: token))
            } catch let e as APIError {
                if e == .offline {
                    signInTokensSeen.remove(token)  // Not used yet: let the person try it again.
                    banner = e.plainMessage
                } else if !isSignedIn {
                    banner = "That sign-in link has expired or was used. Ask for a new one."
                }
                // Already signed in: an old or reused link changes nothing, so say nothing.
            } catch {
                if !isSignedIn { banner = "Couldn't sign you in. Ask for a new link." }
            }
        case let .problem(id, approve)?:
            showProblem(id, approve: approve ? PendingApproval(problemId: id, actionId: nil) : nil)
        case nil:
            break
        }
    }

    public func showProblem(_ id: String, approve: PendingApproval? = nil) {
        selectedTab = .problems
        path = [id]
        pendingApproval = approve
    }

    /// Runs a notification command. Returns when background work is finished, so the caller can
    /// complete the system's completion handler.
    public func handle(_ command: NotificationCommand) async {
        switch command {
        case let .approve(problemId, actionId):
            showProblem(problemId, approve: PendingApproval(problemId: problemId, actionId: actionId))
        case .open(let problemId):
            showProblem(problemId)
        case let .takeOver(problemId, actionId):
            do {
                _ = try await api.ack(problemId: problemId)
                if let actionId { _ = try await api.reject(actionId: actionId) }
                await notifyLocally(title: "It's yours", body: "Pagerless won't fix this one. Escalation stopped.")
            } catch {
                // Louder, never quieter: the person thinks they took it, but the server doesn't know.
                await notifyLocally(
                    title: "Couldn't hand it to you",
                    body: "\(error.plainMessage) Pagerless is still alerting. Open the app.",
                    problemId: problemId)
            }
        case .ack(let problemId):
            do {
                _ = try await api.ack(problemId: problemId)
            } catch {
                await notifyLocally(
                    title: "Couldn't tell your team you're on it",
                    body: "\(error.plainMessage) Pagerless is still alerting. Open the app.",
                    problemId: problemId)
            }
        case .none:
            break
        }
    }

    private func notifyLocally(title: String, body: String, problemId: String? = nil) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        if let problemId {
            content.userInfo = ["pl": ["problemId": problemId]]
            content.categoryIdentifier = PushContract.Category.alert.rawValue
            #if os(iOS)
            content.interruptionLevel = .timeSensitive
            #endif
        }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }

    // MARK: Push

    /// Ask for permission (Time-Sensitive comes from the entitlement; Critical only when entitled),
    /// install the categories and register with APNs.
    public func enablePush() async {
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories(PushSetup.categories())
        _ = try? await center.requestAuthorization(
            options: PushSetup.authorizationOptions(criticalEntitled: config.criticalEntitled))
        permission = PushPermission(await center.notificationSettings())
        #if canImport(UIKit)
        UIApplication.shared.registerForRemoteNotifications()
        #endif
    }

    public func refreshPermission() async {
        permission = PushPermission(await UNUserNotificationCenter.current().notificationSettings())
    }

    public func didRegister(deviceToken: Data) async {
        guard isSignedIn else { return }
        let settings = PushPermission(await UNUserNotificationCenter.current().notificationSettings())
        permission = settings
        let body = PushSetup.registerBody(
            deviceToken: deviceToken, sandbox: config.apnsSandbox, bundleId: config.bundleId, settings: settings)
        do {
            myPhone = try await api.registerDevice(body)
        } catch {
            banner = "This phone isn't set up for alerts yet. \(error.plainMessage)"
        }
    }

    public func didFailToRegister(_ error: Error) {
        banner = "This phone can't get alerts right now. Pagerless will email you instead."
    }

    public func testMyPhone() async -> DeliveryResult? {
        guard let id = myPhone?.id else {
            banner = "This phone isn't set up for alerts yet."
            return nil
        }
        do {
            return try await api.testChannel(id: id)
        } catch {
            banner = error.plainMessage
            return nil
        }
    }

    // MARK: "You spent 9 sec", remembered per action on this phone.

    public func rememberSpent(_ seconds: Int, actionId: String) {
        defaults.set(seconds, forKey: "pl.spent.\(actionId)")
    }

    public func spent(actionId: String) -> Int? {
        defaults.object(forKey: "pl.spent.\(actionId)") as? Int
    }
}
