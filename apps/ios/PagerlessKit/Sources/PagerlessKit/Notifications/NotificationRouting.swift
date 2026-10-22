import Foundation

/// The push contract between cloud/deliver (push_ios adapter) and this app.
///
/// APNs payload, built from `DeliveryRequest`:
/// ```
/// { "aps": { "alert": {"title","body"}, "category": "PL_ASK" | "PL_ALERT",
///            "interruption-level": "critical" | "time-sensitive" | "active",
///            "sound": "default" | {"critical":1,"name":"default","volume":1} },
///   "problemId": "prb_…", "actionId": "act_…" (only with an ask), "deepLink": "pagerless://…" }
/// ```
/// `PL_ASK` is used when `buttons` contains "approve" (an action waits for a yes);
/// otherwise `PL_ALERT`.
public enum PushContract {
    public enum Category: String, CaseIterable, Sendable {
        /// Approve, Take over, Open.
        case ask = "PL_ASK"
        /// Take over, Open.
        case alert = "PL_ALERT"
    }

    public enum ActionID: String, CaseIterable, Sendable {
        case approve = "PL_APPROVE"
        case takeOver = "PL_TAKE_OVER"
        case open = "PL_OPEN"
    }

    /// Button titles. Plain words.
    public static func title(_ id: ActionID) -> String {
        switch id {
        case .approve: "Approve with Face ID"
        case .takeOver: "I'll handle it"
        case .open: "Open"
        }
    }

    public static func actions(for category: Category) -> [ActionID] {
        switch category {
        case .ask: [.approve, .takeOver, .open]
        case .alert: [.takeOver, .open]
        }
    }

    /// The category deliver should use for a `DeliveryRequest`'s buttons.
    public static func category(for buttons: [DeliveryButton]) -> Category {
        buttons.contains(.approve) ? .ask : .alert
    }

    /// iOS system action identifiers (UNNotificationDefaultActionIdentifier etc.), kept as strings
    /// so this file stays free of UserNotifications and testable anywhere.
    public static let defaultActionIdentifier = "com.apple.UNNotificationDefaultActionIdentifier"
    public static let dismissActionIdentifier = "com.apple.UNNotificationDismissActionIdentifier"
}

/// What the app should do after the person touched a notification.
public enum NotificationCommand: Equatable, Sendable {
    /// Open the app on the problem and start the Face ID approval straight away.
    case approve(problemId: String, actionId: String)
    /// Ack the problem and reject the waiting fix, in the background. No UI.
    case takeOver(problemId: String, actionId: String?)
    /// Open the app on the problem.
    case open(problemId: String)
    /// Swiped away. Escalation continues server-side; nothing to do.
    case none
}

public enum NotificationRouter {
    /// Pure mapping from (action identifier, payload) to a command. Payload is untrusted:
    /// IDs are checked for their prefix and shape; anything odd falls back to the safest
    /// command (open the app, never approve).
    public static func command(actionIdentifier: String, userInfo: [AnyHashable: Any]) -> NotificationCommand {
        guard let problemId = validID(userInfo["problemId"], prefix: "prb") else { return .none }
        let actionId = validID(userInfo["actionId"], prefix: "act")

        switch actionIdentifier {
        case PushContract.ActionID.approve.rawValue:
            guard let actionId else { return .open(problemId: problemId) }
            return .approve(problemId: problemId, actionId: actionId)
        case PushContract.ActionID.takeOver.rawValue:
            return .takeOver(problemId: problemId, actionId: actionId)
        case PushContract.ActionID.open.rawValue, PushContract.defaultActionIdentifier:
            return .open(problemId: problemId)
        default:
            return .none
        }
    }

    /// `${prefix}_${ulid}`; ULIDs are 26 Crockford base32 chars, but accept any short
    /// URL-safe tail so test IDs work. Rejects anything that could alter a URL path.
    static func validID(_ value: Any?, prefix: String) -> String? {
        guard let s = value as? String, s.hasPrefix(prefix + "_"), s.count <= 64 else { return nil }
        let tail = s.dropFirst(prefix.count + 1)
        guard !tail.isEmpty, tail.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
        return s
    }
}
