import Foundation

/// Events waiting to be sent. Capped by count and bytes; when full the oldest go and are counted.
struct EventQueue: Codable, Equatable {
    var events: [WireEvent] = []
    /// Events dropped since the last delivered batch (sent as tag `dropped`).
    var dropped: Int = 0

    static let maxBytes = Limits.batchBytes

    mutating func push(_ event: WireEvent, maxEvents: Int) {
        events.append(event)
        while events.count > max(1, maxEvents) || (events.count > 1 && byteSize > EventQueue.maxBytes) {
            events.removeFirst()
            dropped += 1
        }
    }

    var byteSize: Int {
        events.reduce(0) { $0 + EventQueue.size(of: $1) }
    }

    static func size(of event: WireEvent) -> Int {
        (try? encoder.encode(event).count) ?? 0
    }

    /// The oldest events that fit one request (≤500 events, ≤512 KB with the wrapper).
    func nextBatch() -> [WireEvent] {
        var out: [WireEvent] = []
        var bytes = 16
        for e in events {
            let n = EventQueue.size(of: e) + 1
            if out.count == Limits.batchEvents || (!out.isEmpty && bytes + n > Limits.batchBytes) { break }
            out.append(e)
            bytes += n
        }
        return out
    }

    /// Removes the batch's events (by id) after it was delivered or dropped.
    mutating func remove(_ batch: [WireEvent]) {
        let ids = Set(batch.map(\.id))
        events.removeAll { ids.contains($0.id) }
    }

    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return e
    }()
}

/// The SDK's private files: the queue, the opt-out marker and crash reports.
struct Storage {
    let dir: URL

    var queueFile: URL { dir.appendingPathComponent("queue.json") }
    var optOutFile: URL { dir.appendingPathComponent("disabled") }
    var crashDir: URL { dir.appendingPathComponent("crashes", isDirectory: true) }

    /// Application Support/pagerless (per app on macOS, where the folder is shared).
    static func defaultDir() -> URL {
        let fm = FileManager.default
        let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fm.temporaryDirectory
        #if os(macOS)
        let app = Bundle.main.bundleIdentifier ?? ProcessInfo.processInfo.processName
        return base.appendingPathComponent(app, isDirectory: true).appendingPathComponent("pagerless", isDirectory: true)
        #else
        return base.appendingPathComponent("pagerless", isDirectory: true)
        #endif
    }

    func prepare() throws {
        try FileManager.default.createDirectory(at: crashDir, withIntermediateDirectories: true)
        var url = dir
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }

    func loadQueue() throws -> EventQueue {
        guard FileManager.default.fileExists(atPath: queueFile.path) else { return EventQueue() }
        return try JSONDecoder().decode(EventQueue.self, from: Data(contentsOf: queueFile))
    }

    func saveQueue(_ q: EventQueue) throws {
        if q.events.isEmpty && q.dropped == 0 {
            try removeIfPresent(queueFile)
            return
        }
        try EventQueue.encoder.encode(q).write(to: queueFile, options: .atomic)
    }

    var isOptedOut: Bool { FileManager.default.fileExists(atPath: optOutFile.path) }

    /// Opting out deletes everything waiting to be sent, crash reports included.
    func setOptedOut(_ out: Bool) throws {
        if out {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data().write(to: optOutFile, options: .atomic)
            try removeIfPresent(queueFile)
            try removeIfPresent(crashDir)
        } else {
            try removeIfPresent(optOutFile)
        }
    }

    func crashFiles() -> [URL] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: crashDir.path)) ?? []
        return names.sorted().map { crashDir.appendingPathComponent($0) }
    }

    func removeIfPresent(_ url: URL) throws {
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}
