import Foundation

/// Redacts secrets and personal data from free text before anything is queued or sent.
///
/// Rules are ordered: the most specific shapes (URL credentials, JWTs, known key formats) run first
/// so later, broader rules never see half a secret. Same rules, order and outputs as the other
/// Pagerless SDKs.
struct Scrubber {
    /// Matches equal to or containing one of these strings are kept as-is.
    var allow: [String] = []
    /// Matches these patterns match are kept as-is.
    var allowPatterns: [NSRegularExpression] = []
    /// Extra patterns to redact as "[redacted]".
    var patterns: [NSRegularExpression] = []

    func scrub(_ input: String) -> String {
        if input.isEmpty { return input }
        var out = input
        for rule in Scrubber.rules { out = apply(rule, to: out) }
        for p in patterns {
            out = apply(Rule(re: p, replace: { _, _ in "[redacted]" }), to: out)
        }
        return out
    }

    /// Tags: sensitive key names lose their value entirely; other values are scrubbed as text.
    func scrubTags(_ tags: [String: String]) -> [String: String] {
        var out: [String: String] = [:]
        for (k, v) in tags {
            out[k] = Scrubber.isSensitiveKey(k) && !isAllowed(v) ? "[redacted]" : scrub(v)
        }
        return out
    }

    static func isSensitiveKey(_ key: String) -> Bool {
        matches(sensitiveKey, key)
    }

    // MARK: - Rules

    struct Rule {
        let re: NSRegularExpression
        /// Returns the replacement, or nil to keep the match (e.g. a failed Luhn check).
        let replace: (_ match: String, _ groups: [String?]) -> String?
    }

    func isAllowed(_ match: String) -> Bool {
        for rule in allow where match == rule || match.contains(rule) { return true }
        for re in allowPatterns where Scrubber.matches(re, match) { return true }
        return false
    }

    private func apply(_ rule: Rule, to input: String) -> String {
        let ns = input as NSString
        let found = rule.re.matches(in: input, range: NSRange(location: 0, length: ns.length))
        if found.isEmpty { return input }
        var out = ""
        var cursor = 0
        for m in found {
            out += ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))
            let match = ns.substring(with: m.range)
            var groups: [String?] = []
            if m.numberOfRanges > 1 {
                for i in 1..<m.numberOfRanges {
                    let r = m.range(at: i)
                    groups.append(r.location == NSNotFound ? nil : ns.substring(with: r))
                }
            }
            if isAllowed(match) {
                out += match
            } else {
                out += rule.replace(match, groups) ?? match
            }
            cursor = m.range.location + m.range.length
        }
        out += ns.substring(from: cursor)
        return out
    }

    static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }

    /// Compiles a pattern that is part of the SDK. They are fixed strings covered by tests.
    static func regex(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        do {
            return try NSRegularExpression(pattern: pattern, options: options)
        } catch {
            preconditionFailure("Pagerless: invalid built-in pattern \(pattern)")
        }
    }

    private static let knownKeys = [
        #"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}"#,
        #"\bwhsec_[A-Za-z0-9+/=]{16,}"#,
        #"\bsk-ant-[A-Za-z0-9_-]{16,}"#,
        #"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}"#,
        #"\bgh[pousr]_[A-Za-z0-9]{30,}"#,
        #"\bgithub_pat_[A-Za-z0-9_]{20,}"#,
        #"\bglpat-[A-Za-z0-9_-]{20,}"#,
        #"\bxox[abposr]-[A-Za-z0-9-]{10,}"#,
        #"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"#,
        #"\bAIza[0-9A-Za-z_-]{35}"#,
        #"\bnpm_[A-Za-z0-9]{36}"#,
        #"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}"#,
        #"\bhf_[A-Za-z0-9]{30,}"#,
        #"\bpl_(?:live|test)_[A-Za-z0-9]{8,}"#,
    ].joined(separator: "|")

    /// Key names whose value is a secret: `password=…`, `"api_key": "…"`, `X-Auth-Token: …`.
    private static let secretName =
        "[A-Za-z0-9_.-]*?(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth|authorization|cookie|session[_-]?id|sessionid|sid|signature|sig|credentials?|otp)"

    private static let iin = regex(#"^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|35|6(?:011|5|4[4-9]))"#)
    private static let sensitiveKey = regex(
        "pass|secret|token|api[_-]?key|auth|cookie|session|signature|credential|private|ssn|card",
        .caseInsensitive
    )

    static let rules: [Rule] = [
        // scheme://user:pass@host and scheme://token@host (DB URLs, git remotes, webhook URLs).
        Rule(re: regex(#"(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*://)[^\s/@?#]+@"#, .caseInsensitive)) { _, g in
            "\(g.first.flatMap { $0 } ?? "")[redacted]@"
        },
        Rule(re: regex(#"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*"#)) { _, _ in "[jwt]" },
        Rule(re: regex(#"\b(Bearer|Basic|Token|Bot|Digest)\s+[A-Za-z0-9._~+/=-]{8,}"#, .caseInsensitive)) { _, g in
            "\(g.first.flatMap { $0 } ?? "") [redacted]"
        },
        Rule(re: regex(knownKeys)) { _, _ in "[key]" },
        Rule(
            re: regex(#"(?<![A-Za-z0-9_.-])("# + secretName + #")\b(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"'&,;)}\]]+)"#, .caseInsensitive)
        ) { _, g in
            let name = g.count > 0 ? g[0] ?? "" : ""
            let sep = g.count > 1 ? g[1] ?? "" : ""
            let value = g.count > 2 ? g[2] ?? "" : ""
            let q = value.hasPrefix("\"") ? "\"" : value.hasPrefix("'") ? "'" : ""
            return "\(name)\(sep)\(q)[redacted]\(q)"
        },
        Rule(re: regex(#"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"#)) { _, _ in "[email]" },
        Rule(re: regex(#"(?<![\w.])(?:\d[ -]?){12,18}\d(?![\w.])"#)) { m, _ in
            let digits = m.filter { $0 != " " && $0 != "-" }
            let ok = (13...19).contains(digits.count) && matches(iin, digits) && luhnValid(digits)
            return ok ? "[card]" : nil
        },
        // Phones: an international "+" number, or a separated 3-3-4 number. Plain digit runs are
        // left alone so IDs, ports, timestamps and line numbers survive.
        Rule(
            re: regex(#"(?<![\w+])(?:\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d){5,12}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?![\w])"#)
        ) { _, _ in "[phone]" },
    ]
}

func luhnValid(_ digits: String) -> Bool {
    var sum = 0
    var double = false
    for ch in digits.reversed() {
        guard let v = ch.wholeNumberValue, ch.isASCII else { return false }
        var d = v
        if double {
            d *= 2
            if d > 9 { d -= 9 }
        }
        sum += d
        double.toggle()
    }
    return sum % 10 == 0
}
