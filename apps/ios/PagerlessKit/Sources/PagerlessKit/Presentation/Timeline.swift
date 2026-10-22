import Foundation

public struct TimelineEntry: Equatable, Sendable, Identifiable {
    public var id: String
    public var at: EpochMs
    public var text: String
    /// Needs the person now (shown in signal orange).
    public var hot: Bool

    public init(id: String, at: EpochMs, text: String, hot: Bool = false) {
        self.id = id
        self.at = at
        self.text = text
        self.hot = hot
    }
}

/// "What happened", built from the problem and its actions. Pure, so it's tested directly.
public enum Timeline {
    public static func build(
        problem: Problem, actions: [Action], me: String?, names: [String: String] = [:]
    ) -> [TimelineEntry] {
        func who(_ personId: String) -> String {
            personId == me ? "You" : (names[personId] ?? "A teammate")
        }

        var out: [TimelineEntry] = []
        out.append(.init(id: "opened", at: problem.openedAt, text: "Noticed: \(problem.title)"))
        if problem.eventCount > 1 {
            out.append(.init(
                id: "grouped", at: problem.lastSeenAt,
                text: "\(PlainWords.errorCount(problem.eventCount)) grouped into this one problem"))
        }
        if let at = problem.ackedAt {
            let person = problem.ackedBy.map(who) ?? "Someone"
            out.append(.init(id: "acked", at: at, text: "\(person) took it"))
        }

        for a in actions.sorted(by: { $0.createdAt < $1.createdAt }) {
            let waiting = a.state == .awaitingApproval
            out.append(.init(
                id: "\(a.id).created", at: a.createdAt,
                text: waiting
                    ? "\(PlainWords.proposer(a.proposedBy)) wants to: \(a.title). Waiting for a yes"
                    : "\(PlainWords.proposer(a.proposedBy)) suggested: \(a.title)",
                hot: waiting))
            if let ap = a.approval {
                let how = ap.method == .passkey ? " with Face ID" : ""
                out.append(.init(id: "\(a.id).approved", at: ap.at, text: "\(who(ap.personId)) said yes\(how)"))
            }
            if let text = outcome(a) {
                out.append(.init(id: "\(a.id).state", at: a.updatedAt, text: text, hot: a.state == .failed))
            }
        }

        if let at = problem.resolvedAt {
            out.append(.init(id: "resolved", at: at, text: "Fixed. Closed."))
        }
        // Stable sort: equal times keep the order they were added in (cause before effect).
        return out.enumerated()
            .sorted { $0.element.at != $1.element.at ? $0.element.at < $1.element.at : $0.offset < $1.offset }
            .map(\.element)
    }

    static func outcome(_ a: Action) -> String? {
        switch a.state {
        case .done: "Done: \(a.title)" + (a.result.map { $0.ok ? "" : " (with problems)" } ?? "")
        case .failed: "Didn't work: \(a.title)"
        case .rejected: "Said no to: \(a.title)"
        case .refused: "Not allowed by your rules: \(a.title)"
        case .running: "Working on: \(a.title)"
        case .verifying: "Checking that it worked"
        case .reverted: "Put back: \(a.title)"
        case .proposed, .awaitingApproval, .approved, .unknown: nil
        }
    }
}

/// Text for the LCD panels (VT323-style, upper case, short lines, blinking-cursor underscore).
public enum LCD {
    public static let maxLine = 20

    public static func screen(_ lines: [String]) -> [String] {
        var out = lines.map { String($0.uppercased().prefix(maxLine)) }
        if let last = out.popLast() { out.append(last + "_") }
        return out
    }

    /// "6 MIN", "45 SEC", "2 H 5 MIN".
    public static func duration(ms: EpochMs) -> String {
        let s = max(0, Int(ms / 1000))
        if s < 60 { return "\(s) SEC" }
        let m = Int((Double(s) / 60).rounded())
        if m < 120 { return "\(m) MIN" }
        return m % 60 == 0 ? "\(m / 60) H" : "\(m / 60) H \(m % 60) MIN"
    }

    /// Screen 9: "FIXED IN 6 MIN / YOU SPENT 9 SEC_".
    public static func fixed(problem: Problem, actions: [Action], me: String?, spentSeconds: Int?) -> [String] {
        guard let resolved = problem.resolvedAt else { return screen(["NOT FIXED YET"]) }
        var lines = ["FIXED IN \(duration(ms: resolved - problem.openedAt))"]
        let humanYes = actions.contains { $0.approval != nil }
        if let spentSeconds {
            lines.append("YOU SPENT \(duration(ms: EpochMs(spentSeconds) * 1000))")
        } else if actions.contains(where: { $0.approval?.personId == me && me != nil }) {
            lines.append("YOU SAID YES")
        } else if !humanYes && problem.ackedAt == nil {
            lines.append("NO ONE WAS WOKEN")
        }
        return screen(lines)
    }

    /// Problems list header: "ALL GOOD / RESOLVED 4 TODAY / YOU WERE NEEDED 4_".
    /// Never "FIXED": that word belongs to "fixed by your helper" (no person involved), which is a
    /// different number from the total (bug #18). `today` is the server's count when the app has it.
    public static func overview(
        problems: [Problem], now: EpochMs, timeZone: TimeZone = .current, today: ResolvedCounts? = nil
    ) -> [String] {
        let counts = today ?? ResolvedCounts.today(problems: problems, now: now, timeZone: timeZone)
        let open = problems.filter { $0.state != .resolved }
        var lines: [String]
        if open.isEmpty {
            lines = ["ALL GOOD"]
        } else {
            let wake = open.filter { $0.decision.level == .wake && $0.state == .open }.count
            lines = ["\(open.count) OPEN"]
            if wake > 0 { lines.append("\(wake) NEED\(wake == 1 ? "S" : "") YOU") }
        }
        lines.append("RESOLVED \(counts.resolved) TODAY")
        if counts.neededYou > 0 { lines.append("YOU WERE NEEDED \(counts.neededYou)") }
        return screen(lines)
    }
}

/// Today's resolved problems, split the way the web counts them (cloud/core weekStats):
/// "fixed by your helper" = resolved with no person acking or approving, "needed you" = a person
/// did, "resolved" = the total.
public struct ResolvedCounts: Equatable, Sendable {
    public var resolved: Int
    public var fixedByHelper: Int
    public var neededYou: Int

    public init(resolved: Int, fixedByHelper: Int, neededYou: Int) {
        self.resolved = resolved
        self.fixedByHelper = fixedByHelper
        self.neededYou = neededYou
    }

    /// From the problems list alone: a person "was needed" when the problem was acked. An approval
    /// without an ack isn't visible in the list, so pass the server's counts to `LCD.overview`
    /// when available; until then the total ("resolved") is always right.
    public static func today(problems: [Problem], now: EpochMs, timeZone: TimeZone = .current) -> ResolvedCounts {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let start = cal.startOfDay(for: Date(epochMs: now)).epochMs
        let resolved = problems.filter { $0.state == .resolved && ($0.resolvedAt ?? 0) >= start }
        let needed = resolved.filter { $0.ackedAt != nil || $0.ackedBy != nil }.count
        return ResolvedCounts(resolved: resolved.count, fixedByHelper: resolved.count - needed, neededYou: needed)
    }
}
