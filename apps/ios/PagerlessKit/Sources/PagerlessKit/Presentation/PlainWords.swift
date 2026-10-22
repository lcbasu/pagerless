import Foundation

/// Plain words for every enum a person sees. No jargon, no IDs.
public enum PlainWords {
    public static func problemState(_ s: ProblemState) -> String {
        switch s {
        case .open: "Needs a look"
        case .acked: "Someone's on it"
        case .fixing: "Being fixed"
        case .resolved: "Fixed"
        case .unknown: "Open"
        }
    }

    public static func actionState(_ s: ActionState) -> String {
        switch s {
        case .proposed: "Suggested"
        case .awaitingApproval: "Waiting for your yes"
        case .approved: "Approved"
        case .rejected: "Said no"
        case .refused: "Not allowed by your rules"
        case .running: "Working on it"
        case .verifying: "Checking it worked"
        case .done: "Done"
        case .failed: "Didn't work"
        case .reverted: "Put back"
        case .unknown: "Updated"
        }
    }

    public static func level(_ l: Level) -> String {
        switch l {
        case .wake: "Wakes you"
        case .tell: "Tells you"
        case .log: "Just noted"
        case .unknown: "Tells you"
        }
    }

    public static func proposer(_ p: Action.ProposedBy) -> String {
        switch p {
        case .helper: "Helper"
        case .agent: "Your AI agent"
        case .human: "A teammate"
        case .unknown: "Someone"
        }
    }

    /// "1,912 errors" / "1 error".
    public static func errorCount(_ n: Int, locale: Locale = .current) -> String {
        let formatted = n.formatted(.number.locale(locale))
        return n == 1 ? "1 error" : "\(formatted) errors"
    }

    /// Clock time like "3:10", in the person's locale and time zone.
    public static func clock(_ ms: EpochMs, timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone)
        style.calendar = Calendar(identifier: .gregorian)
        return Date(epochMs: ms).formatted(style)
    }
}
