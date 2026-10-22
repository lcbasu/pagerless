import Foundation
import Security

/// Where the session lives. Keychain in the app, memory in tests.
public protocol SessionStore: Sendable {
    func load() -> Session?
    func save(_ session: Session) throws
    func clear()
}

public final class InMemorySessionStore: SessionStore, @unchecked Sendable {
    private let lock = NSLock()
    private var session: Session?

    public init(_ session: Session? = nil) { self.session = session }

    public func load() -> Session? { lock.withLock { session } }
    public func save(_ session: Session) { lock.withLock { self.session = session } }
    public func clear() { lock.withLock { session = nil } }
}

public enum KeychainError: Error, Equatable {
    case status(OSStatus)
}

/// Session token in the Keychain, this device only, readable after first unlock so a
/// "Take over" tapped from the lock screen can still reach the api.
public struct KeychainSessionStore: SessionStore {
    let service: String
    let account = "session"

    public init(service: String) { self.service = service }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    public func load() -> Session? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(Session.self, from: data)
    }

    public func save(_ session: Session) throws {
        let data = try JSONEncoder().encode(session)
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError.status(status) }
    }

    public func clear() {
        SecItemDelete(query as CFDictionary)
    }
}
