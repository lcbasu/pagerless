import Foundation

/// Settings resolved from `Pagerless.Options` and the app bundle.
struct Config {
    var key: String
    var service: String
    var env: String
    var release: String?
    var endpoint: URL
    var maxQueue: Int
    var captureCrashes: Bool
    var debug: Bool
    var scrubber: Scrubber

    var isServerKey: Bool { key.hasPrefix("pl_live_") || key.hasPrefix("pl_test_") }

    init(key: String, options: Pagerless.Options, device: DeviceInfo, log: (String) -> Void = { _ in }) {
        self.key = key
        service = truncate(options.service ?? device.bundleID ?? ProcessInfo.processInfo.processName, Limits.service)
        #if DEBUG
        let defaultEnv = "development"
        #else
        let defaultEnv = "production"
        #endif
        env = truncate(options.env ?? defaultEnv, Limits.env)
        let bundleRelease: String? = device.appVersion.map { v in device.appBuild.map { "\(v)+\($0)" } ?? v }
        release = (options.release ?? bundleRelease).map { truncate($0, Limits.release) }
        endpoint = options.endpoint
        maxQueue = max(1, min(options.maxQueue, 200))
        captureCrashes = options.captureCrashes
        debug = options.debug
        func compile(_ patterns: [String]) -> [NSRegularExpression] {
            patterns.compactMap { p in
                do { return try NSRegularExpression(pattern: p) } catch {
                    log("Skipped scrub pattern \(p): it is not a valid regular expression.")
                    return nil
                }
            }
        }
        scrubber = Scrubber(
            allow: options.scrubAllow, allowPatterns: compile(options.scrubAllowPatterns),
            patterns: compile(options.scrubPatterns)
        )
    }
}

/// What an error looks like on the wire: a type that groups well and a readable message.
enum ErrorDescription {
    static func of(_ error: Error) -> (type: String, message: String) {
        let ns = error as NSError
        let swiftType = String(reflecting: Swift.type(of: error))
        // Foundation and Objective-C errors (NSError, URLError, CocoaError…): the domain and code say
        // what went wrong ("NSURLErrorDomain(-1009)"); a Swift error's bridged domain is its type name.
        if Swift.type(of: error) is NSError.Type || ns.domain != swiftType {
            return ("\(ns.domain)(\(ns.code))", ns.localizedDescription)
        }
        var message = String(describing: error)
        if let localized = error as? LocalizedError, let d = localized.errorDescription { message = d }
        var type = swiftType
        // Enum cases are different problems: CartError.declined vs CartError.outOfStock.
        let mirror = Mirror(reflecting: error)
        if mirror.displayStyle == .enum {
            if let label = mirror.children.first?.label {
                type += "." + label
            } else if isIdentifier(String(describing: error)) {
                // A payload-free case prints as its name, unless the type has its own description.
                type += "." + String(describing: error)
            }
        }
        return (type, message)
    }

    static func isIdentifier(_ s: String) -> Bool {
        guard let first = s.first, first == "_" || (first.isASCII && first.isLetter), s.count <= 64 else { return false }
        return s.allSatisfy { $0 == "_" || ($0.isASCII && ($0.isLetter || $0.isNumber)) }
    }
}

/// Builds wire events. Pure: everything it needs is passed in.
struct EventBuilder {
    var config: Config
    var deviceTags: [String: String]
    var appImages: Set<String>

    struct Context {
        var now: Date
        var id: String
        var screen: String?
        var breadcrumbs: [Breadcrumb]
    }

    func error(
        type: String, message: String, frames: [Frame], handled: Bool, mechanism: String,
        tags: [String: String], fingerprintMessageOnly: Bool = false, context: Context
    ) -> WireEvent {
        let scrub = config.scrubber
        let errType = truncate(type, Limits.errorType)
        let msg = truncate(scrub.scrub(message), Limits.message)
        let parts = fingerprintMessageOnly ? [] : Frames.fingerprintParts(frames, appImages: appImages)
        let stack = Stack.compose(frames: scrub.scrub(Frames.render(frames)), breadcrumbs: context.breadcrumbs)
        var t = tags
        // SDK tags fill in only what the caller did not set.
        if t["handled"] == nil { t["handled"] = handled ? "yes" : "no" }
        if t["mechanism"] == nil { t["mechanism"] = mechanism }
        return base(type: "error", tags: t, context: context, sdkKeys: ["handled", "mechanism"]).with {
            $0.fingerprint = Fingerprint.error(type: errType, frames: parts, message: msg)
            $0.error = WireEvent.ErrorInfo(type: errType, message: msg, stack: stack.isEmpty ? nil : stack)
        }
    }

    func custom(title: String, severity: Pagerless.Severity, tags: [String: String], context: Context) -> WireEvent {
        let t = truncate(config.scrubber.scrub(title), Limits.title)
        return base(type: "custom", tags: tags, context: context, sdkKeys: []).with {
            $0.title = t
            $0.severity = severity.rawValue
            $0.fingerprint = Fingerprint.custom(title: t)
        }
    }

    private func base(type: String, tags user: [String: String], context: Context, sdkKeys: Set<String>) -> WireEvent {
        var tags = deviceTags
        if let s = context.screen { tags["screen"] = s }
        // User tags win over SDK tags of the same name.
        for (k, v) in user { tags[k] = v }
        let keys = Set(deviceTags.keys).union(sdkKeys).union(["screen"])
        // One slot stays free for the `dropped` count added at send time.
        var limited = limitTags(config.scrubber.scrubTags(tags), sdkKeys: keys)
        if limited.count >= Limits.tagCount, let last = limited.keys.filter({ !keys.contains($0) }).max() {
            limited[last] = nil
        }
        return WireEvent(
            id: context.id, type: type, ts: Int64((context.now.timeIntervalSince1970 * 1000).rounded(.down)),
            service: config.service, env: config.env, release: config.release,
            route: context.screen.map { truncate($0, Limits.route) }, tags: limited.isEmpty ? nil : limited
        )
    }
}

extension WireEvent {
    func with(_ change: (inout WireEvent) -> Void) -> WireEvent {
        var copy = self
        change(&copy)
        return copy
    }
}
