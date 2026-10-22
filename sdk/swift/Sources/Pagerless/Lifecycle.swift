import Foundation
#if os(iOS) || os(tvOS) || os(visionOS)
import UIKit
#elseif os(watchOS)
import WatchKit
#elseif os(macOS)
import AppKit
#endif

/// Flushes when the app leaves the foreground. `flush` must call its `done` once sending is over.
enum Lifecycle {
    static func observe(flush: @escaping (_ done: @escaping () -> Void) -> Void) -> [NSObjectProtocol] {
        let center = NotificationCenter.default
        #if os(iOS) || os(tvOS) || os(visionOS)
        let token = center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            // Looked up at run time: `UIApplication.shared` is not available to app extensions.
            guard let app = (UIApplication.self as AnyObject).value(forKey: "sharedApplication") as? UIApplication else {
                return flush {}
            }
            var task = UIBackgroundTaskIdentifier.invalid
            let end = {
                if task != .invalid {
                    app.endBackgroundTask(task)
                    task = .invalid
                }
            }
            task = app.beginBackgroundTask(withName: "Pagerless: send events", expirationHandler: end)
            flush { DispatchQueue.main.async(execute: end) }
        }
        return [token]
        #elseif os(watchOS)
        let token = center.addObserver(forName: WKExtension.applicationDidEnterBackgroundNotification, object: nil, queue: nil) { _ in
            flush {}
        }
        return [token]
        #elseif os(macOS)
        let names = [NSApplication.didResignActiveNotification, NSApplication.willTerminateNotification]
        return names.map { name in
            center.addObserver(forName: name, object: nil, queue: nil) { _ in flush {} }
        }
        #else
        return []
        #endif
    }
}
