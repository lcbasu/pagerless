import Foundation

/// Everything the SDK touches outside itself, so tests can replace it.
struct Environment {
    var transport: PagerlessTransport
    var now: () -> Date
    var random: () -> UInt64
    var dir: URL
    var device: DeviceInfo
    var appImages: AppImages
    var log: (String) -> Void
    /// Runs `work` on the SDK queue after `delay` seconds. Nil: DispatchQueue.asyncAfter.
    var schedule: ((TimeInterval, @escaping () -> Void) -> Void)?
    var installCrashHandlers: Bool
    var observeLifecycle: Bool

    static func live(options: Pagerless.Options) -> Environment {
        Environment(
            transport: options.transport ?? URLSessionTransport(),
            now: Date.init,
            random: { UInt64.random(in: .min ... .max) },
            dir: Storage.defaultDir(),
            device: DeviceInfo.current(),
            appImages: AppImages.current(),
            log: { NSLog("[Pagerless] %@", $0) },
            schedule: nil,
            installCrashHandlers: options.captureCrashes,
            observeLifecycle: true
        )
    }
}

/// The running SDK. Capture calls return at once; building, storing and sending happen on one
/// serial queue. Nothing here throws into the app.
final class Core {
    let config: Config
    let env: Environment
    let storage: Storage
    let builder: EventBuilder
    let queue = DispatchQueue(label: "dev.pagerless.sdk", qos: .utility)

    // Guarded by `lock`: read from capture calls on any thread and from the crash writer.
    private let lock = NSLock()
    private var crumbs = BreadcrumbRing()
    private var screen: String?
    private var enabled = true
    private var off = false

    // Only touched on `queue`.
    private var pending = EventQueue()
    private var inFlight = false
    private var failures = 0
    private var notBefore: Date?
    private var flushScheduled = false
    private var retryScheduled = false
    private var waiters: [(Bool) -> Void] = []
    private var warned = Set<String>() // guarded by `lock`
    private var observers: [NSObjectProtocol] = []

    static let flushDelay: TimeInterval = 2
    private let launchID: String

    init(key: String, options: Pagerless.Options, env: Environment) {
        self.env = env
        launchID = String(millis(env.now()))
        var configLog: [String] = []
        config = Config(key: key, options: options, device: env.device, log: { configLog.append($0) })
        storage = Storage(dir: env.dir)
        builder = EventBuilder(config: config, deviceTags: env.device.tags, appImages: env.appImages.names)
        enabled = !storage.isOptedOut
        for line in configLog { warn(line) }
    }

    var isEnabled: Bool { locked { enabled && !off } }

    /// Loads the queue, turns last launch's crash files into events, arms crash capture, flushes.
    func start() {
        if config.isServerKey {
            warn("This is a server key. Apps on people's devices should use a client key (pl_pub_…): Settings → Ingest keys → New client key.")
        }
        if locked({ enabled }) { armCrashCapture() }
        if env.observeLifecycle {
            observers = Lifecycle.observe { [weak self] done in
                guard let self = self else { return done() }
                self.flush { _ in done() }
            }
        }
        queue.async { self.loadAndRecover() }
    }

    // MARK: capture

    func capture(error: Error, tags: [String: String], stack: [String]) {
        let d = ErrorDescription.of(error)
        captureError(type: d.type, message: d.message, stack: stack, tags: tags)
    }

    func capture(message: String, tags: [String: String], stack: [String]) {
        // Messages group by their text (numbers and ids collapsed), not by where they were sent from.
        captureError(type: "Message", message: message, stack: stack, tags: tags, messageOnly: true)
    }

    private func captureError(type: String, message: String, stack: [String], tags: [String: String], messageOnly: Bool = false) {
        guard let ctx = context() else { return }
        queue.async {
            let frames = Frames.droppingSDKPrefix(Frames.parse(stack))
            let event = self.builder.error(
                type: type, message: message, frames: frames, handled: true, mechanism: "capture",
                tags: tags, fingerprintMessageOnly: messageOnly, context: ctx
            )
            self.enqueue(event)
        }
    }

    func event(title: String, severity: Pagerless.Severity, tags: [String: String]) {
        guard let ctx = context() else { return }
        queue.async { self.enqueue(self.builder.custom(title: title, severity: severity, tags: tags, context: ctx)) }
    }

    func breadcrumb(_ message: String, category: String) {
        let crumb = Breadcrumb(
            ts: millis(env.now()), category: truncate(category, 20),
            message: truncate(config.scrubber.scrub(message), Limits.breadcrumbMessage)
        )
        locked { if enabled && !off { crumbs.add(crumb) } }
    }

    func setScreen(_ name: String) {
        let clean = truncate(config.scrubber.scrub(name), Limits.route)
        locked { screen = clean }
        breadcrumb(clean, category: "screen")
    }

    /// Method, path (no host, query or fragment), status and duration.
    func request(method: String, url: URL, status: Int?, durationMs: Int) {
        var path = url.path.isEmpty ? "/" : url.path
        if url.scheme == nil, let cut = url.absoluteString.split(whereSeparator: { $0 == "?" || $0 == "#" }).first {
            path = String(cut)
        }
        let statusText = status.map(String.init) ?? "failed"
        breadcrumb("\(method.uppercased()) \(path) \(statusText) \(durationMs)ms", category: "http")
    }

    // MARK: opt-out

    func setEnabled(_ on: Bool) {
        let changed: Bool = locked {
            let was = enabled
            enabled = on
            if !on { crumbs = BreadcrumbRing() }
            return was != on
        }
        if on, changed { armCrashCapture() }
        if !on { Crash.disarm() }
        queue.async {
            do {
                try self.storage.setOptedOut(!on)
            } catch {
                self.debug("Could not save the opt-out setting: \(error.localizedDescription)")
            }
            if !on { self.pending = EventQueue() }
        }
    }

    // MARK: sending

    /// Sends what is queued. `done(true)` when the queue is empty afterwards. Called on the SDK queue.
    func flush(_ done: ((Bool) -> Void)? = nil) {
        queue.async {
            if let d = done { self.waiters.append(d) }
            self.pump()
        }
    }

    /// Runs `body` on the SDK queue and waits. For tests.
    func sync<T>(_ body: () -> T) -> T { queue.sync(execute: body) }

    var queued: EventQueue { queue.sync { pending } }

    private func enqueue(_ event: WireEvent) {
        guard locked({ enabled && !off }) else { return }
        pending.push(event, maxEvents: config.maxQueue)
        save()
        scheduleFlush()
    }

    private func scheduleFlush() {
        guard !flushScheduled else { return }
        flushScheduled = true
        after(Core.flushDelay) {
            self.flushScheduled = false
            self.pump()
        }
    }

    private func pump() {
        if inFlight { return }
        guard locked({ enabled && !off }), !pending.events.isEmpty else { return finish(pending.events.isEmpty) }
        if let wait = notBefore, wait > env.now() {
            if !retryScheduled {
                retryScheduled = true
                after(wait.timeIntervalSince(env.now())) {
                    self.retryScheduled = false
                    self.pump()
                }
            }
            return finish(false)
        }
        var batch = pending.nextBatch()
        let sentDropped = pending.dropped
        if sentDropped > 0 {
            batch[0].tags = (batch[0].tags ?? [:]).merging(["dropped": String(sentDropped)]) { _, new in new }
        }
        let body: Data
        do {
            body = try EventQueue.encoder.encode(WireBatch(events: batch))
        } catch {
            debug("Could not encode events: \(error.localizedDescription)")
            pending.remove(batch)
            return finish(false)
        }
        inFlight = true
        let headers = [
            "content-type": "application/json",
            "authorization": "Bearer \(config.key)",
            "x-pagerless-sdk": Pagerless.sdkTag,
        ]
        env.transport.post(url: config.endpoint, headers: headers, body: body) { result in
            self.queue.async { self.handle(result, batch: batch, sentDropped: sentDropped) }
        }
    }

    private func handle(_ result: Result<PagerlessResponse, Error>, batch: [WireEvent], sentDropped: Int) {
        inFlight = false
        let failuresNext = failures + 1
        let outcome = Backoff.outcome(result, failures: failuresNext, random: unitRandom(), now: env.now())
        switch outcome {
        case .delivered:
            pending.remove(batch)
            pending.dropped = max(0, pending.dropped - sentDropped)
            failures = 0
            notBefore = nil
            debug("Sent \(batch.count) event(s).")
        case .keyRefused:
            locked { off = true }
            pending = EventQueue()
            Crash.disarm()
            warn("The key was refused, so Pagerless is off until the app restarts. Check the key in Settings → Ingest keys.")
        case .retry(let seconds):
            failures = failuresNext
            notBefore = env.now().addingTimeInterval(seconds)
            if case .failure(let e) = result {
                debug("Send failed (\(e.localizedDescription)); trying again in \(Int(seconds.rounded())) s.")
            } else {
                debug("Server busy; trying again in \(Int(seconds.rounded())) s.")
            }
        case .drop:
            pending.remove(batch)
            pending.dropped += batch.count
            failures = 0
            notBefore = nil
            warn("The server did not accept \(batch.count) event(s); they were dropped.")
        }
        save()
        pump()
    }

    private func finish(_ empty: Bool) {
        let w = waiters
        waiters = []
        for done in w { done(empty) }
    }

    // MARK: start-up and crashes

    private func loadAndRecover() {
        if !locked({ enabled }) {
            do { try storage.setOptedOut(true) } catch { debug("Could not clear stored events: \(error.localizedDescription)") }
            return
        }
        do {
            try storage.prepare()
            pending = try storage.loadQueue()
        } catch {
            debug("Could not read stored events; starting with an empty queue (\(error.localizedDescription)).")
            pending = EventQueue()
        }
        for file in storage.crashFiles() where file.path != currentCrashFile.path {
            if let event = crashEvent(from: file) { pending.push(event, maxEvents: config.maxQueue) }
            do { try storage.removeIfPresent(file) } catch { debug("Could not delete a crash report: \(error.localizedDescription)") }
        }
        save()
        pump()
    }

    private func crashEvent(from file: URL) -> WireEvent? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        if file.pathExtension == "json" {
            return try? JSONDecoder().decode(WireEvent.self, from: data)
        }
        guard let report = CrashFile.parse(String(decoding: data, as: UTF8.self)) else {
            debug("Skipped an unreadable crash report.")
            return nil
        }
        let (type, message) = CrashFile.describe(signal: report.signal)
        let frames = Frames.droppingSDKPrefix(CrashFile.frames(for: report, current: env.appImages.main))
        var event = builder.error(
            type: type, message: message, frames: frames, handled: false, mechanism: "signal", tags: [:],
            context: .init(now: Date(timeIntervalSince1970: Double(report.ts) / 1000), id: newID(), screen: nil, breadcrumbs: [])
        )
        if let r = report.release { event.release = r }
        if let image = report.image, var err = event.error {
            let line = "\nImage: \(image.name) \(image.uuid) loaded at 0x\(String(image.loadAddress, radix: 16))"
            err.stack = Stack.cutLines((err.stack ?? "") + line, Limits.stack)
            event.error = err
        }
        return event
    }

    private var currentCrashFile: URL { storage.crashDir.appendingPathComponent("signal-\(launchID)\(CrashFile.signalSuffix)") }

    private func armCrashCapture() {
        guard config.captureCrashes, env.installCrashHandlers else { return }
        do { try storage.prepare() } catch {
            debug("Crash capture is off: could not create its folder (\(error.localizedDescription)).")
            return
        }
        Crash.prepare(path: currentCrashFile, header: CrashFile.header(release: config.release, image: env.appImages.main))
        Crash.install { [weak self] exception in self?.writeExceptionReport(exception) }
    }

    /// Runs on the crashing thread, before the process ends: build the event and write it now.
    func writeExceptionReport(_ e: NSException) {
        // Never wait on the lock here: the crash may have happened while it was held.
        guard lock.try() else { return }
        let ok = enabled && !off
        let ctx = EventBuilder.Context(now: env.now(), id: newID(), screen: screen, breadcrumbs: crumbs.items)
        lock.unlock()
        guard ok else { return }
        let frames = Frames.droppingSDKPrefix(Frames.parse(e.callStackSymbols))
        let event = builder.error(
            type: e.name.rawValue, message: e.reason ?? e.name.rawValue, frames: frames, handled: false,
            mechanism: "nsexception", tags: [:], context: ctx
        )
        let url = storage.crashDir.appendingPathComponent(event.id + CrashFile.eventSuffix)
        do { try EventQueue.encoder.encode(event).write(to: url, options: .atomic) } catch {
            debug("Could not save the crash report: \(error.localizedDescription)")
        }
    }

    // MARK: helpers

    private func context() -> EventBuilder.Context? {
        let id = newID()
        let now = env.now()
        return locked {
            guard enabled && !off else { return nil }
            return EventBuilder.Context(now: now, id: id, screen: screen, breadcrumbs: crumbs.items)
        }
    }

    func newID() -> String {
        let a = env.random(), b = env.random()
        return "evt_" + String(format: "%016llx%08llx", a, b >> 32)
    }

    private func unitRandom() -> Double { Double(env.random() >> 11) / Double(UInt64(1) << 53) }

    private func save() {
        do { try storage.saveQueue(pending) } catch { debug("Could not save the event queue: \(error.localizedDescription)") }
    }

    private func after(_ delay: TimeInterval, _ work: @escaping () -> Void) {
        if let schedule = env.schedule {
            schedule(delay) { self.queue.async(execute: work) }
        } else {
            queue.asyncAfter(deadline: .now() + delay, execute: work)
        }
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    /// Warnings show once per launch, debug logging or not.
    private func warn(_ message: String) {
        let first: Bool = locked { warned.insert(message).inserted }
        if first { env.log(message) }
    }

    private func debug(_ message: String) {
        if config.debug { env.log(message) }
    }
}

func millis(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded(.down)) }
