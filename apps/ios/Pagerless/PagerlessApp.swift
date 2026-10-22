import PagerlessKit
import SwiftUI
import UIKit
import UserNotifications

@main
struct PagerlessApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(delegate.model)
        }
    }
}

/// The app shell: builds the model from Info.plist and forwards UIKit / UserNotifications
/// callbacks into it. All logic lives in PagerlessKit.
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let model: AppModel = {
        #if CRITICAL_ALERTS
        let critical = true
        #else
        let critical = false
        #endif
        let config = AppConfig.from(info: Bundle.main.infoDictionary ?? [:], criticalEntitled: critical)
        let passkey = SystemPasskeyAuthorizer {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
            // A passkey sheet is only requested from a visible screen, so a window exists;
            // the fallback keeps this total without a force unwrap.
            return active?.keyWindow ?? active?.windows.first ?? UIWindow()
        }
        return AppModel(
            config: config,
            store: KeychainSessionStore(service: "\(config.bundleId).session"),
            passkey: passkey)
    }()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(PushSetup.categories())
        if model.isSignedIn {
            // Token can change on reinstall or restore; re-register every launch (cheap, idempotent).
            application.registerForRemoteNotifications()
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { await model.didRegister(deviceToken: deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        model.didFailToRegister(error)
    }

    // Show alerts while the app is open too: an alert is never swallowed.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        await model.refresh()
        return [.banner, .list, .sound, .badge]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        let command = NotificationRouter.command(
            actionIdentifier: response.actionIdentifier,
            userInfo: response.notification.request.content.userInfo)
        await model.handle(command)
    }
}
