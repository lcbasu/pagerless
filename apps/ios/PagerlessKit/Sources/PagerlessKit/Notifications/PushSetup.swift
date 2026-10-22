import Foundation
import UserNotifications

/// Notification permissions, categories and device-token registration.
public enum PushSetup {
    /// What to ask iOS for.
    ///
    /// Time-Sensitive is not an authorization option (the old `.timeSensitive` option is
    /// deprecated and ignored): it comes from the
    /// `com.apple.developer.usernotifications.time-sensitive` entitlement plus
    /// `interruption-level: time-sensitive` in the payload. Critical Alerts need Apple's
    /// entitlement; asking for `.criticalAlert` without it is pointless, so the app passes
    /// `criticalEntitled` from its build flag (`CRITICAL_ALERTS`).
    public static func authorizationOptions(criticalEntitled: Bool) -> UNAuthorizationOptions {
        var options: UNAuthorizationOptions = [.alert, .sound, .badge, .providesAppNotificationSettings]
        if criticalEntitled { options.insert(.criticalAlert) }
        return options
    }

    public static func categories() -> Set<UNNotificationCategory> {
        Set(PushContract.Category.allCases.map { category in
            UNNotificationCategory(
                identifier: category.rawValue,
                actions: PushContract.actions(for: category).map(notificationAction),
                intentIdentifiers: [],
                options: [.customDismissAction])
        })
    }

    static func notificationAction(_ id: PushContract.ActionID) -> UNNotificationAction {
        let options: UNNotificationActionOptions =
            switch id {
            // A passkey needs the app on screen (and the phone unlocked) to show Face ID.
            case .approve: [.foreground, .authenticationRequired]
            // Run in the background, but never from a locked phone someone else is holding.
            case .takeOver, .ack: [.authenticationRequired]
            case .open: [.foreground]
            }
        let icon: UNNotificationActionIcon =
            switch id {
            case .approve: UNNotificationActionIcon(systemImageName: "faceid")
            case .takeOver: UNNotificationActionIcon(systemImageName: "hand.raised")
            case .ack: UNNotificationActionIcon(systemImageName: "checkmark")
            case .open: UNNotificationActionIcon(systemImageName: "arrow.up.forward.app")
            }
        return UNNotificationAction(
            identifier: id.rawValue, title: PushContract.title(id), options: options, icon: icon)
    }

    public static func hexToken(_ deviceToken: Data) -> String {
        deviceToken.map { String(format: "%02x", $0) }.joined()
    }

    public static func registerBody(
        deviceToken: Data, sandbox: Bool, bundleId: String, settings: PushPermission
    ) -> RegisterDeviceBody {
        // Keys match what cloud/deliver's APNs adapter reads from Channel.config.
        RegisterDeviceBody(
            config: [
                "deviceToken": hexToken(deviceToken),
                "apnsEnv": sandbox ? "sandbox" : "production",
                "bundleId": bundleId,
                "criticalAlerts": settings.critical ? "true" : "false",
                "timeSensitive": settings.timeSensitive ? "true" : "false",
            ],
            levels: [.wake, .tell])
    }
}

/// The parts of `UNNotificationSettings` the server cares about, as plain values.
public struct PushPermission: Equatable, Sendable {
    public var allowed: Bool
    public var critical: Bool
    public var timeSensitive: Bool

    public init(allowed: Bool, critical: Bool, timeSensitive: Bool) {
        self.allowed = allowed
        self.critical = critical
        self.timeSensitive = timeSensitive
    }

    public init(_ s: UNNotificationSettings) {
        #if os(iOS)
        allowed = [.authorized, .provisional, .ephemeral].contains(s.authorizationStatus)
        #else
        allowed = [.authorized, .provisional].contains(s.authorizationStatus)
        #endif
        critical = s.criticalAlertSetting == .enabled
        #if os(iOS)
        timeSensitive = s.timeSensitiveSetting == .enabled
        #else
        timeSensitive = false
        #endif
    }

    /// Plain words for Settings.
    public var summary: String {
        if !allowed { return "Notifications are off. Pagerless can't wake you." }
        if critical { return "Rings through Silent and Sleep." }
        if timeSensitive { return "Breaks through Sleep. Silent mode still mutes it." }
        return "Notifications are on, but Sleep can hide them. Allow Time Sensitive."
    }
}
