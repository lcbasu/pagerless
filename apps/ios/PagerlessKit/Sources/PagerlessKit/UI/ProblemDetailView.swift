#if os(iOS)
import SwiftUI

public struct ProblemDetailView: View {
    let problemId: String
    @Environment(AppModel.self) private var model
    @State private var detail: ProblemDetail?
    @State private var flow: ApprovalFlow?
    @State private var error: String?

    public init(problemId: String) { self.problemId = problemId }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let detail {
                    content(detail)
                } else if let error {
                    ErrorLine(error)
                    Button("Try again") { Task { await load() } }.buttonStyle(PagerButtonStyle(.alt))
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .padding(16)
        }
        .background(Pager.paper.ignoresSafeArea())
        .navigationTitle(detail?.problem.state == .resolved ? "Fixed" : "Problem")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: problemId) { await watch() }
    }

    @ViewBuilder
    private func content(_ d: ProblemDetail) -> some View {
        let p = d.problem
        if p.state == .resolved {
            FixedSummaryView(
                problem: p, actions: d.actions, me: model.session?.personId,
                spentSeconds: d.actions.lazy.compactMap { model.spent(actionId: $0.id) }.first)
        } else {
            HStack(alignment: .firstTextBaseline) {
                Text(p.title).font(.title2.weight(.bold)).foregroundStyle(Pager.ink)
                Spacer()
                StatusPill.forProblem(p, waitingForYes: flow?.state == .ready)
            }

            if let dx = p.diagnosis {
                PagerCard {
                    VStack(alignment: .leading, spacing: 10) {
                        labeled("What's wrong", dx.what)
                        labeled("Why", dx.why)
                        if !dx.plan.isEmpty {
                            Text("The plan").font(.subheadline.weight(.semibold)).foregroundStyle(Pager.ink)
                            ForEach(Array(dx.plan.enumerated()), id: \.offset) { i, step in
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Text("\(i + 1)")
                                        .font(Pager.lcdFont(size: 18))
                                        .foregroundStyle(Pager.lcdInk)
                                        .frame(width: 24, height: 24)
                                        .background(Pager.lcd, in: RoundedRectangle(cornerRadius: 6))
                                    Text(step.title).foregroundStyle(Pager.ink)
                                }
                            }
                        }
                    }
                }
            } else {
                PagerCard {
                    labeled("What's wrong", p.decision.reason)
                    Text("Your helper is still looking into it.").font(.footnote).foregroundStyle(Pager.ink3)
                }
            }

            if let flow { AskBox(flow: flow) }
        }

        PagerCard {
            TimelineList(Timeline.build(problem: p, actions: d.actions, me: model.session?.personId))
        }
    }

    private func labeled(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).foregroundStyle(Pager.ink3)
            Text(text).foregroundStyle(Pager.ink).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// Load, auto-start Face ID if we came from the notification's Approve, then keep the
    /// screen fresh while a fix is running (no realtime channel to the phone yet).
    private func watch() async {
        await load()
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(isSettled ? 30 : 5))
            if Task.isCancelled { break }
            await load()
        }
    }

    private var isSettled: Bool {
        guard let d = detail else { return false }
        if d.problem.state == .resolved { return true }
        return !d.actions.contains { [.approved, .running, .verifying].contains($0.state) }
    }

    private func load() async {
        do {
            let d = try await model.api.problem(id: problemId)
            detail = d
            error = nil
            syncFlow(with: d)
        } catch {
            if detail == nil { self.error = error.plainMessage }
        }
    }

    private func syncFlow(with d: ProblemDetail) {
        // Keep the flow while it's mid-approval; otherwise follow the server.
        if let flow, flow.state.isBusy { return }
        if let flow, case .approved = flow.state { return }
        guard let waiting = d.actions.first(where: { $0.state == .awaitingApproval }) else {
            flow = nil
            return
        }
        if flow?.action.id != waiting.id {
            let f = ApprovalFlow(
                action: waiting, service: model.api, passkey: model.passkey, rpId: model.config.rpId)
            flow = f
            if model.pendingApproval?.matches(waiting) == true {
                model.pendingApproval = nil
                Task {
                    await f.approve()
                    if let s = f.spentSeconds { model.rememberSpent(s, actionId: waiting.id) }
                    await load()
                }
            }
        }
    }
}

/// "Undo the 3:08 update?" with Approve with Face ID / I'll handle it / Not now.
struct AskBox: View {
    let flow: ApprovalFlow
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("\(flow.action.title)?").font(.headline).foregroundStyle(Pager.ink)
            Text("\(PlainWords.proposer(flow.action.proposedBy)) suggested this."
                 + (flow.action.reversible ? " It can be undone." : " It can't be undone."))
                .font(.footnote).foregroundStyle(Pager.ink2)

            switch flow.state {
            case .approved:
                Label("Approved. The helper is on it.", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(Pager.ok)
            case .declined(.handleIt, _):
                Label("It's yours. The helper won't touch it.", systemImage: "hand.raised.fill")
                    .foregroundStyle(Pager.ink)
            case .declined(.notNow, _):
                Label("Said no to this fix. You'll still be alerted.", systemImage: "xmark.circle")
                    .foregroundStyle(Pager.ink)
            case .notAsking(let s):
                Text(PlainWords.actionState(s)).foregroundStyle(Pager.ink2)
            default:
                buttons
            }

            if case .failed(let f) = flow.state { ErrorLine(f.plainMessage) }
            if flow.action.policy == .ask {
                Text("Your rule: ask before \(flow.action.title.lowercasedFirst).")
                    .font(.caption).foregroundStyle(Pager.ink3)
            }
        }
        .padding(16)
        .background(Pager.askBg, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Pager.hotEdge.opacity(0.35), lineWidth: 1))
    }

    @ViewBuilder
    private var buttons: some View {
        let busy = flow.state.isBusy
        Button {
            Task {
                await flow.approve()
                if let s = flow.spentSeconds { model.rememberSpent(s, actionId: flow.action.id) }
            }
        } label: {
            HStack {
                if busy, flow.state != .declining(.handleIt), flow.state != .declining(.notNow) {
                    ProgressView().tint(.white)
                }
                Label("Approve with Face ID", systemImage: "faceid")
            }
        }
        .buttonStyle(PagerButtonStyle(.hot))
        .disabled(busy || !flow.state.canAct)

        HStack(spacing: 10) {
            Button("I'll handle it") { Task { await flow.handleIt() } }
                .buttonStyle(PagerButtonStyle(.alt))
            Button("Not now") { Task { await flow.notNow() } }
                .buttonStyle(PagerButtonStyle(.alt))
        }
        .disabled(busy || !flow.state.canAct)
    }
}

extension String {
    var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}
#endif
