import Foundation

/// Pagerless for apps on iPhone, iPad, Mac, Apple Watch and Apple TV.
///
///     Pagerless.start(key: "pl_pub_…")
///
/// Every call is safe from any thread, returns at once and never throws. Before `start`, after
/// `setEnabled(false)` or with an empty key, calls do nothing.
public enum Pagerless {
    public static let version = "0.1.0"
    public static let sdkTag = "pagerless-swift/\(version)"

    /// How loud a custom event is. Apps can't wake anyone up: anyone can read a key out of an app.
    public enum Severity: String {
        /// Tell the team: a notification, no alarm.
        case tell
        /// Keep it in the log.
        case log
    }

    public struct Options {
        /// App name in Pagerless. Default: the bundle identifier.
        public var service: String?
        /// Default: "development" in Debug builds, else "production".
        public var env: String?
        /// Default: "<CFBundleShortVersionString>+<CFBundleVersion>".
        public var release: String?
        public var endpoint: URL
        /// Most events kept while offline (up to 200). The oldest go first.
        public var maxQueue: Int
        /// Record crashes (signals and uncaught Objective-C exceptions) and send them on the next launch.
        public var captureCrashes: Bool
        /// Log what the SDK does to the console.
        public var debug: Bool
        /// Values that look like secrets or personal data but should be kept (exact text or contained).
        public var scrubAllow: [String]
        /// Regular expressions for values to keep.
        public var scrubAllowPatterns: [String]
        /// Extra regular expressions to redact, on top of the built-in rules.
        public var scrubPatterns: [String]
        /// Replaces the built-in URLSession sender.
        public var transport: PagerlessTransport?

        public init(
            service: String? = nil,
            env: String? = nil,
            release: String? = nil,
            endpoint: URL = Pagerless.defaultEndpoint,
            maxQueue: Int = 200,
            captureCrashes: Bool = true,
            debug: Bool = false,
            scrubAllow: [String] = [],
            scrubAllowPatterns: [String] = [],
            scrubPatterns: [String] = [],
            transport: PagerlessTransport? = nil
        ) {
            self.service = service
            self.env = env
            self.release = release
            self.endpoint = endpoint
            self.maxQueue = maxQueue
            self.captureCrashes = captureCrashes
            self.debug = debug
            self.scrubAllow = scrubAllow
            self.scrubAllowPatterns = scrubAllowPatterns
            self.scrubPatterns = scrubPatterns
            self.transport = transport
        }
    }

    // A fixed, valid literal.
    public static let defaultEndpoint = URL(string: "https://events.pagerless.dev/v1/events")!

    private static let lock = NSLock()
    private static var shared: Core?

    private static var core: Core? {
        lock.lock()
        defer { lock.unlock() }
        return shared
    }

    /// Starts the SDK. Call once, early (App.init or application(_:didFinishLaunchingWithOptions:)).
    /// Later calls do nothing. An empty key leaves the SDK off.
    public static func start(key: String, options: Options = Options()) {
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return }
        lock.lock()
        guard shared == nil else {
            lock.unlock()
            return
        }
        let core = Core(key: key, options: options, env: .live(options: options))
        shared = core
        lock.unlock()
        core.start()
    }

    /// Reports an error you caught. The stack is where you call this.
    public static func capture(_ error: Error, tags: [String: String] = [:]) {
        guard let c = core else { return }
        c.capture(error: error, tags: tags, stack: Thread.callStackSymbols)
    }

    /// Reports a problem described in words. Messages group by their text.
    public static func capture(message: String, tags: [String: String] = [:]) {
        guard let c = core else { return }
        c.capture(message: message, tags: tags, stack: Thread.callStackSymbols)
    }

    /// Reports something that happened that is not an error ("Checkout took over 10 s").
    public static func event(_ title: String, severity: Severity = .tell, tags: [String: String] = [:]) {
        core?.event(title: title, severity: severity, tags: tags)
    }

    /// Notes something that happened, shown with the next error (last 30 kept).
    public static func breadcrumb(_ message: String, category: String = "note") {
        core?.breadcrumb(message, category: category)
    }

    /// Records the screen the person is on. Sent with errors as the route and tag `screen`.
    public static func screen(_ name: String) {
        core?.setScreen(name)
    }

    /// Records a network request as a breadcrumb: method, path (no host or query), status, duration.
    /// Pass a nil status when the request failed without a response.
    public static func request(method: String, url: URL, status: Int?, durationMs: Int) {
        core?.request(method: method, url: url, status: status, durationMs: durationMs)
    }

    /// Sends queued events now. `completion(true)` when nothing is left waiting; called on the main queue.
    public static func flush(completion: ((Bool) -> Void)? = nil) {
        guard let c = core else {
            if let done = completion { DispatchQueue.main.async { done(true) } }
            return
        }
        c.flush { empty in
            if let done = completion { DispatchQueue.main.async { done(empty) } }
        }
    }

    /// Turns reporting off or back on, remembered across launches. Turning it off deletes
    /// everything waiting to be sent, crash reports included.
    public static func setEnabled(_ enabled: Bool) {
        if let c = core {
            c.setEnabled(enabled)
            return
        }
        let storage = Storage(dir: Storage.defaultDir())
        DispatchQueue.global(qos: .utility).async {
            try? storage.setOptedOut(!enabled) // Nothing is running yet to report a failure to.
        }
    }

    /// False after `setEnabled(false)` (on any launch) or when the key was refused.
    public static var isEnabled: Bool {
        if let c = core { return c.isEnabled }
        return !Storage(dir: Storage.defaultDir()).isOptedOut
    }
}
