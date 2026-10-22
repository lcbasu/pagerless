#if os(iOS)
import SwiftUI

public struct ProblemsListView: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.path) {
            List {
                Section {
                    LCDPanel(lines: LCD.overview(problems: model.problems, now: Date().epochMs))
                        .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    if let error = model.listError {
                        ErrorLine(error).listRowBackground(Color.clear).listRowSeparator(.hidden)
                    }
                }

                let open = model.problems.filter { $0.state != .resolved }
                let fixed = model.problems.filter { $0.state == .resolved }
                if !open.isEmpty {
                    Section("Open") { ForEach(open) { row($0) } }
                }
                if !fixed.isEmpty {
                    Section("Fixed") { ForEach(fixed) { row($0) } }
                }
                if model.problems.isEmpty && !model.loading && model.listError == nil {
                    Text("Nothing has gone wrong yet. When something does, it shows up here.")
                        .foregroundStyle(Pager.ink2)
                        .listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Pager.paper.ignoresSafeArea())
            .navigationTitle("Problems")
            .navigationDestination(for: String.self) { id in ProblemDetailView(problemId: id) }
            .refreshable { await model.refresh() }
            .overlay { if model.loading && model.problems.isEmpty { ProgressView() } }
        }
        .tint(Pager.ink)
    }

    private func row(_ p: Problem) -> some View {
        NavigationLink(value: p.id) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(p.title).font(.body.weight(.medium)).foregroundStyle(Pager.ink)
                    Text(p.state == .resolved
                         ? "Fixed at \(PlainWords.clock(p.resolvedAt ?? p.lastSeenAt))"
                         : "Since \(PlainWords.clock(p.openedAt)) · \(PlainWords.errorCount(p.eventCount))")
                        .font(.footnote).foregroundStyle(Pager.ink2)
                }
                Spacer(minLength: 8)
                StatusPill.forProblem(p, waitingForYes: false)
            }
            .padding(.vertical, 4)
        }
        .listRowBackground(Pager.card)
    }
}
#endif
