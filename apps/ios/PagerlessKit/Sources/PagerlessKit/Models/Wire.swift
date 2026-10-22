import Foundation

// Codable mirrors of packages/schema/src/wire.ts. Field names and optionality match the zod
// schemas exactly; `.nullable()` is `T?` that must be present, `.optional()` is `T?` that may
// be absent, `.default(x)` decodes to x when absent.
//
// Times are integers (`z.number().int()`): epoch milliseconds, as produced by `Date.now()`.
//
// Enums decode unknown values to `.unknown` instead of failing, so an older app keeps working
// when the server adds a case. Tests assert every known case round-trips.

/// A string enum that decodes values it does not know to `.unknown`.
public protocol LenientStringEnum: RawRepresentable, Codable, Hashable, Sendable, CaseIterable
where RawValue == String {
    static var unknown: Self { get }
}

extension LenientStringEnum {
    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? Self.unknown
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    /// Cases the server can send (everything except the client-only `.unknown`).
    public static var wireCases: [Self] { allCases.filter { $0 != unknown } }
}

/// Epoch milliseconds, as on the wire.
public typealias EpochMs = Int64

extension Date {
    public init(epochMs: EpochMs) { self.init(timeIntervalSince1970: TimeInterval(epochMs) / 1000) }
    public var epochMs: EpochMs { EpochMs((timeIntervalSince1970 * 1000).rounded()) }
}

public enum Level: String, LenientStringEnum {
    case wake, tell, log
    case unknown = "_unknown"
}

/// Signals the AI may never demote.
public enum FloorKind: String, LenientStringEnum {
    case appSilent = "app_silent"
    case crashLoop = "crash_loop"
    case http5xx = "http_5xx"
    case paymentsFailing = "payments_failing"
    case unknown = "_unknown"
}

public enum ProblemState: String, LenientStringEnum {
    case open, acked, fixing, resolved
    case unknown = "_unknown"
}

public enum DecidedBy: String, LenientStringEnum {
    case floor, baseline, jev, claude, haiku, rules, human
    case unknown = "_unknown"
}

public struct Decision: Codable, Hashable, Sendable {
    public var level: Level
    public var confidence: Double
    public var decidedBy: DecidedBy
    public var reason: String
    public var floor: FloorKind?

    public init(level: Level, confidence: Double, decidedBy: DecidedBy, reason: String, floor: FloorKind?) {
        self.level = level
        self.confidence = confidence
        self.decidedBy = decidedBy
        self.reason = reason
        self.floor = floor
    }

    enum CodingKeys: String, CodingKey { case level, confidence, decidedBy, reason, floor }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        level = try c.decode(Level.self, forKey: .level)
        confidence = try c.decode(Double.self, forKey: .confidence)
        decidedBy = try c.decode(DecidedBy.self, forKey: .decidedBy)
        reason = try c.decode(String.self, forKey: .reason)
        floor = try c.decodeNullable(FloorKind.self, forKey: .floor)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(level, forKey: .level)
        try c.encode(confidence, forKey: .confidence)
        try c.encode(decidedBy, forKey: .decidedBy)
        try c.encode(reason, forKey: .reason)
        try c.encode(floor, forKey: .floor)
    }
}

public enum ActionKind: String, LenientStringEnum {
    case undoUpdate = "undo_update"
    case restart
    case addCapacity = "add_capacity"
    case pause
    case openPR = "open_pr"
    case emailCustomers = "email_customers"
    case dataChange = "data_change"
    case custom
    case unknown = "_unknown"
}

public enum PolicyMode: String, LenientStringEnum {
    case alone, ask, never
    case unknown = "_unknown"
}

public struct ActionTarget: Codable, Hashable, Sendable {
    public var hostId: String
    public var connectionId: String
    public var resource: String

    public init(hostId: String, connectionId: String, resource: String) {
        self.hostId = hostId
        self.connectionId = connectionId
        self.resource = resource
    }
}

public enum ActionState: String, LenientStringEnum {
    case proposed
    case awaitingApproval = "awaiting_approval"
    case approved, rejected, refused, running, verifying, done, failed, reverted
    case unknown = "_unknown"
}

public struct Approval: Codable, Hashable, Sendable {
    public enum Method: String, LenientStringEnum {
        case passkey, tap
        case unknown = "_unknown"
    }

    public var personId: String
    public var at: EpochMs
    public var method: Method

    public init(personId: String, at: EpochMs, method: Method) {
        self.personId = personId
        self.at = at
        self.method = method
    }
}

public struct ActionResult: Codable, Hashable, Sendable {
    public var ok: Bool
    public var detail: String

    public init(ok: Bool, detail: String) {
        self.ok = ok
        self.detail = detail
    }
}

public struct Action: Codable, Hashable, Sendable, Identifiable {
    public enum ProposedBy: String, LenientStringEnum {
        case helper, agent, human
        case unknown = "_unknown"
    }

    public var id: String
    public var problemId: String
    public var kind: ActionKind
    /// Plain-words description for humans: "Undo the 3:08 update".
    public var title: String
    public var params: JSONObject
    public var target: ActionTarget?
    public var proposedBy: ProposedBy
    public var policy: PolicyMode
    public var state: ActionState
    public var reversible: Bool
    public var approval: Approval?
    public var result: ActionResult?
    public var createdAt: EpochMs
    public var updatedAt: EpochMs

    public init(
        id: String, problemId: String, kind: ActionKind, title: String, params: JSONObject = [:],
        target: ActionTarget?, proposedBy: ProposedBy, policy: PolicyMode, state: ActionState,
        reversible: Bool, approval: Approval?, result: ActionResult?, createdAt: EpochMs, updatedAt: EpochMs
    ) {
        self.id = id
        self.problemId = problemId
        self.kind = kind
        self.title = title
        self.params = params
        self.target = target
        self.proposedBy = proposedBy
        self.policy = policy
        self.state = state
        self.reversible = reversible
        self.approval = approval
        self.result = result
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case id, problemId, kind, title, params, target, proposedBy, policy, state, reversible, approval, result,
            createdAt, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        problemId = try c.decode(String.self, forKey: .problemId)
        kind = try c.decode(ActionKind.self, forKey: .kind)
        title = try c.decode(String.self, forKey: .title)
        // `.default({})`
        params = try c.decodeIfPresent(JSONObject.self, forKey: .params) ?? [:]
        target = try c.decodeNullable(ActionTarget.self, forKey: .target)
        proposedBy = try c.decode(ProposedBy.self, forKey: .proposedBy)
        policy = try c.decode(PolicyMode.self, forKey: .policy)
        state = try c.decode(ActionState.self, forKey: .state)
        reversible = try c.decode(Bool.self, forKey: .reversible)
        approval = try c.decodeNullable(Approval.self, forKey: .approval)
        result = try c.decodeNullable(ActionResult.self, forKey: .result)
        createdAt = try c.decode(EpochMs.self, forKey: .createdAt)
        updatedAt = try c.decode(EpochMs.self, forKey: .updatedAt)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(problemId, forKey: .problemId)
        try c.encode(kind, forKey: .kind)
        try c.encode(title, forKey: .title)
        try c.encode(params, forKey: .params)
        try c.encode(target, forKey: .target)
        try c.encode(proposedBy, forKey: .proposedBy)
        try c.encode(policy, forKey: .policy)
        try c.encode(state, forKey: .state)
        try c.encode(reversible, forKey: .reversible)
        try c.encode(approval, forKey: .approval)
        try c.encode(result, forKey: .result)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encode(updatedAt, forKey: .updatedAt)
    }
}

public struct PlanStep: Codable, Hashable, Sendable {
    public var kind: ActionKind
    public var title: String
    public var params: JSONObject

    public init(kind: ActionKind, title: String, params: JSONObject) {
        self.kind = kind
        self.title = title
        self.params = params
    }
}

public struct Diagnosis: Codable, Hashable, Sendable {
    /// Plain words: "4 in 10 people who try to pay see an error."
    public var what: String
    public var why: String
    public var plan: [PlanStep]
    public var confidence: Double
    public var model: String

    public init(what: String, why: String, plan: [PlanStep], confidence: Double, model: String) {
        self.what = what
        self.why = why
        self.plan = plan
        self.confidence = confidence
        self.model = model
    }
}

public struct Problem: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var projectId: String
    public var key: String
    public var title: String
    public var state: ProblemState
    public var decision: Decision
    public var diagnosis: Diagnosis?
    public var eventCount: Int
    public var openedAt: EpochMs
    public var lastSeenAt: EpochMs
    public var ackedAt: EpochMs?
    public var ackedBy: String?
    public var resolvedAt: EpochMs?
    public var summary: String?

    public init(
        id: String, projectId: String, key: String, title: String, state: ProblemState, decision: Decision,
        diagnosis: Diagnosis?, eventCount: Int, openedAt: EpochMs, lastSeenAt: EpochMs, ackedAt: EpochMs?,
        ackedBy: String?, resolvedAt: EpochMs?, summary: String?
    ) {
        self.id = id
        self.projectId = projectId
        self.key = key
        self.title = title
        self.state = state
        self.decision = decision
        self.diagnosis = diagnosis
        self.eventCount = eventCount
        self.openedAt = openedAt
        self.lastSeenAt = lastSeenAt
        self.ackedAt = ackedAt
        self.ackedBy = ackedBy
        self.resolvedAt = resolvedAt
        self.summary = summary
    }

    enum CodingKeys: String, CodingKey {
        case id, projectId, key, title, state, decision, diagnosis, eventCount, openedAt, lastSeenAt, ackedAt,
            ackedBy, resolvedAt, summary
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        projectId = try c.decode(String.self, forKey: .projectId)
        key = try c.decode(String.self, forKey: .key)
        title = try c.decode(String.self, forKey: .title)
        state = try c.decode(ProblemState.self, forKey: .state)
        decision = try c.decode(Decision.self, forKey: .decision)
        diagnosis = try c.decodeNullable(Diagnosis.self, forKey: .diagnosis)
        eventCount = try c.decode(Int.self, forKey: .eventCount)
        openedAt = try c.decode(EpochMs.self, forKey: .openedAt)
        lastSeenAt = try c.decode(EpochMs.self, forKey: .lastSeenAt)
        ackedAt = try c.decodeNullable(EpochMs.self, forKey: .ackedAt)
        ackedBy = try c.decodeNullable(String.self, forKey: .ackedBy)
        resolvedAt = try c.decodeNullable(EpochMs.self, forKey: .resolvedAt)
        summary = try c.decodeNullable(String.self, forKey: .summary)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(projectId, forKey: .projectId)
        try c.encode(key, forKey: .key)
        try c.encode(title, forKey: .title)
        try c.encode(state, forKey: .state)
        try c.encode(decision, forKey: .decision)
        try c.encode(diagnosis, forKey: .diagnosis)
        try c.encode(eventCount, forKey: .eventCount)
        try c.encode(openedAt, forKey: .openedAt)
        try c.encode(lastSeenAt, forKey: .lastSeenAt)
        try c.encode(ackedAt, forKey: .ackedAt)
        try c.encode(ackedBy, forKey: .ackedBy)
        try c.encode(resolvedAt, forKey: .resolvedAt)
        try c.encode(summary, forKey: .summary)
    }
}

public struct Person: Codable, Hashable, Sendable, Identifiable {
    public enum Role: String, LenientStringEnum {
        case owner, member
        case unknown = "_unknown"
    }

    public var id: String
    public var name: String
    public var email: String
    public var role: Role
    /// Escalation order: 0 first, then 1 after the backup delay.
    public var order: Int
    public var phoneE164: String?

    public init(id: String, name: String, email: String, role: Role, order: Int, phoneE164: String?) {
        self.id = id
        self.name = name
        self.email = email
        self.role = role
        self.order = order
        self.phoneE164 = phoneE164
    }

    enum CodingKeys: String, CodingKey { case id, name, email, role, order, phoneE164 }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        email = try c.decode(String.self, forKey: .email)
        role = try c.decode(Role.self, forKey: .role)
        order = try c.decode(Int.self, forKey: .order)
        phoneE164 = try c.decodeNullable(String.self, forKey: .phoneE164)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(email, forKey: .email)
        try c.encode(role, forKey: .role)
        try c.encode(order, forKey: .order)
        try c.encode(phoneE164, forKey: .phoneE164)
    }
}

public enum ChannelKind: String, LenientStringEnum {
    case pushIOS = "push_ios"
    case pushAndroid = "push_android"
    case web, slack, telegram, email, webhook, call
    case unknown = "_unknown"
}

public struct Channel: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var kind: ChannelKind
    public var personId: String?
    /// Adapter-specific config. Secrets are references to the secret store, never raw values.
    public var config: [String: String]
    public var levels: [Level]
    public var lastTestAt: EpochMs?
    public var lastTestOk: Bool?

    public init(
        id: String, kind: ChannelKind, personId: String?, config: [String: String], levels: [Level],
        lastTestAt: EpochMs?, lastTestOk: Bool?
    ) {
        self.id = id
        self.kind = kind
        self.personId = personId
        self.config = config
        self.levels = levels
        self.lastTestAt = lastTestAt
        self.lastTestOk = lastTestOk
    }

    enum CodingKeys: String, CodingKey { case id, kind, personId, config, levels, lastTestAt, lastTestOk }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(ChannelKind.self, forKey: .kind)
        personId = try c.decodeNullable(String.self, forKey: .personId)
        config = try c.decode([String: String].self, forKey: .config)
        levels = try c.decode([Level].self, forKey: .levels)
        lastTestAt = try c.decodeNullable(EpochMs.self, forKey: .lastTestAt)
        lastTestOk = try c.decodeNullable(Bool.self, forKey: .lastTestOk)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(kind, forKey: .kind)
        try c.encode(personId, forKey: .personId)
        try c.encode(config, forKey: .config)
        try c.encode(levels, forKey: .levels)
        try c.encode(lastTestAt, forKey: .lastTestAt)
        try c.encode(lastTestOk, forKey: .lastTestOk)
    }
}

extension KeyedDecodingContainer {
    /// zod `.nullable()`: the key must be present; its value may be null.
    func decodeNullable<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> T? {
        guard contains(key) else {
            throw DecodingError.keyNotFound(
                key, .init(codingPath: codingPath, debugDescription: "Nullable field \(key.stringValue) is missing"))
        }
        return try decodeIfPresent(type, forKey: key)
    }
}
