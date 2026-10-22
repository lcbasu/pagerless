import Foundation

/// One event on the wire (`POST /v1/events`). Empty optionals are left out of the JSON.
struct WireEvent: Codable, Equatable {
    struct ErrorInfo: Codable, Equatable {
        var type: String
        var message: String
        var stack: String?
    }

    var v: Int = 1
    var id: String
    var type: String
    var ts: Int64
    var service: String
    var env: String
    var release: String?
    var fingerprint: String?
    var route: String?
    var count: Int = 1
    var error: ErrorInfo?
    var tags: [String: String]?
    var title: String?
    var severity: String?
}

struct WireBatch: Codable {
    var events: [WireEvent]
}

enum Limits {
    static let service = 100
    static let env = 40
    static let release = 100
    static let route = 300
    static let errorType = 200
    static let message = 2000
    static let stack = 16000
    static let title = 200
    static let tagCount = 50
    static let tagKey = 64
    static let tagValue = 256
    static let breadcrumbs = 30
    static let breadcrumbMessage = 200
    static let batchEvents = 500
    static let batchBytes = 512 * 1024
}

struct Breadcrumb: Codable, Equatable {
    var ts: Int64
    var category: String
    var message: String

    /// "HH:mm:ss.SSS  [category] message" in UTC.
    var line: String {
        let dayMs = ((ts % 86_400_000) + 86_400_000) % 86_400_000
        let h = dayMs / 3_600_000, m = dayMs / 60_000 % 60, s = dayMs / 1000 % 60, ms = dayMs % 1000
        return String(format: "%02lld:%02lld:%02lld.%03lld", h, m, s, ms) + "  [\(category)] \(message)"
    }
}

/// Last `Limits.breadcrumbs` breadcrumbs, oldest first.
struct BreadcrumbRing {
    private(set) var items: [Breadcrumb] = []

    mutating func add(_ crumb: Breadcrumb) {
        items.append(crumb)
        if items.count > Limits.breadcrumbs { items.removeFirst(items.count - Limits.breadcrumbs) }
    }
}

enum Stack {
    static let breadcrumbHeader = "\n\nBreadcrumbs (oldest first):\n"

    /// Frames text plus breadcrumbs, within `limit`: breadcrumbs are trimmed first (oldest go),
    /// then frames (deepest go).
    static func compose(frames: String, breadcrumbs: [Breadcrumb], limit: Int = Limits.stack) -> String {
        let framesText = cutLines(frames, limit)
        var lines = breadcrumbs.map(\.line)
        while !lines.isEmpty {
            let text = framesText + breadcrumbHeader + lines.joined(separator: "\n")
            if text.utf16.count <= limit { return text }
            lines.removeFirst()
        }
        return framesText
    }

    /// Whole lines from the top that fit in `limit`; one overlong first line is cut.
    static func cutLines(_ text: String, _ limit: Int) -> String {
        if text.utf16.count <= limit { return text }
        var out = ""
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let next = out.isEmpty ? String(line) : out + "\n" + line
            if next.utf16.count > limit { break }
            out = next
        }
        return out.isEmpty ? truncate(text, limit) : out
    }
}

/// Tags within the wire limits. SDK keys are kept first when there are too many.
func limitTags(_ tags: [String: String], sdkKeys: Set<String>) -> [String: String] {
    var out: [String: String] = [:]
    let ordered = tags.keys.sorted { a, b in
        let sa = sdkKeys.contains(a), sb = sdkKeys.contains(b)
        return sa != sb ? sa : a < b
    }
    for k in ordered {
        let key = truncate(k, Limits.tagKey)
        if key.isEmpty || out[key] != nil { continue }
        if out.count >= Limits.tagCount { break }
        out[key] = truncate(tags[k] ?? "", Limits.tagValue)
    }
    return out
}
