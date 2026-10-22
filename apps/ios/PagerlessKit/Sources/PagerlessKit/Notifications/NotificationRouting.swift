import Foundation

/// The push contract with cloud/deliver (`cloud/deliver/src/adapters/apns.ts`, `buildApnsPayload`).
///
/// ```
/// { "aps": { "alert": {"title","body"}, "category": "PL_APPROVE" | "PL_ALERT",
///            "interruption-level": "critical" | "time-sensitive" | "active" | "passive",
///            "thread-id": "<problemId>", "mutable-content": 1, "sound": … },
///   "pl": { "accountId", "problemId", "actionId": "act_…" | null, "level",
///           "deepLink", "buttons": ["approve","take_over",…] } }
/// ```
/// deliver picks `PL_APPROVE` when buttons contain "approve" or "take_over", else `PL_ALERT`.
public enum PushContract {
    public enum Category: String, CaseIterable, Sendable {
        /// Approve, Take over.
        case approve = "PL_APPROVE"
        /// I'm on it, Open.
        case alert = "PL_ALERT"
    }

    /// Action identifiers are the `DeliveryRequest.buttons` values, so web, email and push agree.
    public enum ActionID: String, CaseIterable, Sendable {
        case approve
        case takeOver = "take_over"
        case ack
        case open
    }

    /// Button titles, the same words deliver uses (`ButtonLabel` in cloud/deliver/src/copy.ts).
    public static func title(_ id: ActionID) -> String {
        switch id {
        case .approve: "Approve"
        case .takeOver: "Take over"
        case .ack: "I'm on it"
        case .open: "Open"
        }
    }

    public static func actions(for category: Category) -> [ActionID] {
        switch category {
        case .approve: [.approve, .takeOver]
        case .alert: [.ack, .open]
        }
    }

    /// Mirrors deliver's category choice for a `DeliveryRequest`'s buttons.
    public static func category(for buttons: [DeliveryButton]) -> Category {
        buttons.contains(.approve) || buttons.contains(.takeOver) ? .approve : .alert
    }

    /// iOS system action identifiers, kept as strings so this file stays testable anywhere.
    public static let defaultActionIdentifier = "com.apple.UNNotificationDefaultActionIdentifier"
    public static let dismissActionIdentifier = "com.apple.UNNotificationDismissActionIdentifier"
}

/// What the app should do after the person touched a notification.
public enum NotificationCommand: Equatable, Sendable {
    /// Open the app on the problem and start the Face ID approval straight away.
    case approve(problemId: String, actionId: String)
    /// Ack the problem and reject the waiting fix, in the background. No UI.
    case takeOver(problemId: String, actionId: String?)
    /// "I'm on it": ack the problem, in the background. Stops escalation.
    case ack(problemId: String)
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
        guard let pl = userInfo["pl"] as? [AnyHashable: Any],
              let problemId = validID(pl["problemId"], prefix: "prb")
        else { return .none }
        let actionId = validID(pl["actionId"], prefix: "act")

        switch PushContract.ActionID(rawValue: actionIdentifier) {
        case .approve?:
            guard let actionId else { return .open(problemId: problemId) }
            return .approve(problemId: problemId, actionId: actionId)
        case .takeOver?:
            return .takeOver(problemId: problemId, actionId: actionId)
        case .ack?:
            return .ack(problemId: problemId)
        case .open?:
            return .open(problemId: problemId)
        case nil:
            return actionIdentifier == PushContract.defaultActionIdentifier ? .open(problemId: problemId) : .none
        }
    }

    /// `${prefix}_${ulid}`; accepts any short alphanumeric tail so test IDs work.
    /// Rejects anything that could alter a URL path.
    static func validID(_ value: Any?, prefix: String) -> String? {
        guard let s = value as? String, s.hasPrefix(prefix + "_"), s.count <= 64 else { return nil }
        let tail = s.dropFirst(prefix.count + 1)
        guard !tail.isEmpty, tail.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
        return s
    }
}
