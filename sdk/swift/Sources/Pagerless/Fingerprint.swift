import CryptoKit
import Foundation

/// Grouping keys. They must stay stable across builds, launches and devices, so they use what
/// survives a rebuild: the error type and the names of the top in-app functions. Line numbers,
/// addresses and the screen never go in (one crash on two screens is one problem).
enum Fingerprint {
    static let maxFrames = 5

    /// `fn` and `file` of one in-app frame. On Apple platforms `file` is the image name.
    struct Part: Equatable {
        var fn: String
        var file: String
    }

    static func error(type: String, frames: [Part], message: String) -> String {
        var s = "error\u{0}" + type + "\u{0}" + "" + "\u{0}"
        let used = frames.prefix(maxFrames)
        if used.isEmpty {
            s += "msg\u{0}" + normalizeMessage(message) + "\u{0}"
        } else {
            for f in used { s += f.fn + "\u{0}" + basename(f.file) + "\u{0}" }
        }
        return hash(s)
    }

    static func custom(title: String) -> String {
        hash("custom\u{0}" + title + "\u{0}")
    }

    static func hash(_ s: String) -> String {
        let digest = SHA256.hash(data: Data(s.utf8))
        return String(digest.map { String(format: "%02x", $0) }.joined().prefix(32))
    }

    static func basename(_ path: String) -> String {
        let normalized = path.replacingOccurrences(of: "\\", with: "/")
        return normalized.split(separator: "/").last.map(String.init) ?? normalized
    }

    private static let messageRules: [(NSRegularExpression, String)] = [
        (Scrubber.regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", .caseInsensitive), "<uuid>"),
        (Scrubber.regex(#"\b0x[0-9a-f]+\b"#, .caseInsensitive), "<hex>"),
        (Scrubber.regex(#"\b[0-9a-f]{12,}\b"#, .caseInsensitive), "<hex>"),
        (Scrubber.regex(#""[^"]{0,200}"|'[^']{0,200}'|`[^`]{0,200}`"#), "<str>"),
        (Scrubber.regex(#"\d+(?:\.\d+)?"#), "<n>"),
    ]

    /// Variable parts of a message (ids, numbers, quoted values) collapse so "user 41 not found" groups.
    static func normalizeMessage(_ message: String) -> String {
        var out = message
        for (re, template) in messageRules {
            out = re.stringByReplacingMatches(
                in: out, range: NSRange(location: 0, length: (out as NSString).length), withTemplate: template
            )
        }
        return truncate(out, 200)
    }
}

/// Cuts `s` to at most `max` UTF-16 units (the unit the server counts), never splitting a character.
func truncate(_ s: String, _ max: Int) -> String {
    if s.utf16.count <= max { return s }
    var out = ""
    var used = 0
    for ch in s {
        let n = ch.utf16.count
        if used + n > max { break }
        out.append(ch)
        used += n
    }
    return out
}
