#if os(iOS)
import SwiftUI

/// Screen 9: "FIXED IN 6 MIN / YOU SPENT 9 SEC_" and what happened, in plain words.
public struct FixedSummaryView: View {
    let problem: Problem
    let actions: [Action]
    let me: String?
    let spentSeconds: Int?

    public init(problem: Problem, actions: [Action], me: String?, spentSeconds: Int?) {
        self.problem = problem
        self.actions = actions
        self.me = me
        self.spentSeconds = spentSeconds
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            LCDPanel(lines: LCD.fixed(problem: problem, actions: actions, me: me, spentSeconds: spentSeconds))
            Text(problem.title).font(.title3.weight(.bold)).foregroundStyle(Pager.ink)
            if let summary = problem.summary {
                PagerCard {
                    Text(summary).foregroundStyle(Pager.ink).fixedSize(horizontal: false, vertical: true)
                }
            }
            let waiting = actions.filter { $0.state == .proposed || $0.state == .awaitingApproval }
            if !waiting.isEmpty {
                PagerCard {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Waiting for you").font(.subheadline.weight(.semibold)).foregroundStyle(Pager.ink)
                        ForEach(waiting) { a in
                            Text("· \(a.title) (not done)").foregroundStyle(Pager.ink2)
                        }
                    }
                }
            }
        }
    }
}
#endif
