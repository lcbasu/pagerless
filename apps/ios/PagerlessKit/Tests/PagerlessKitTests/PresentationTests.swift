import Foundation
import Testing
@testable import PagerlessKit

@Suite("Timeline and LCD")
struct PresentationTests {
    let me = "per_01JB2Y3Z4A5B6C7D8E9F0G1H2M"
    let utc = TimeZone(identifier: "UTC")!  // Safe: UTC always exists.

    @Test func timelineWhileWaiting() throws {
        let p = try Fixture.decode(Problem.self, "problem")
        let a = try Action.awaiting()
        let t = Timeline.build(problem: p, actions: [a], me: me)
        #expect(t.map(\.text) == [
            "Noticed: Payments stopped on Maya's Shop",
            "1,912 errors grouped into this one problem",
            "Helper wants to: Undo the 3:08 update. Waiting for a yes",
        ])
        #expect(t.last?.hot == true)
        #expect(t.map(\.at) == t.map(\.at).sorted())
    }

    @Test func timelineAfterTheFix() throws {
        let p = try Fixture.decode(Problem.self, "problem-resolved")
        let a = try Fixture.decode(Action.self, "action-done")
        let t = Timeline.build(problem: p, actions: [a], me: me)
        #expect(t.map(\.text) == [
            "Noticed: Payments stopped on Maya's Shop",
            "1,912 errors grouped into this one problem",
            "You took it",
            "Your AI agent suggested: Undo the 3:08 update",
            "You said yes with Face ID",
            "Done: Undo the 3:08 update",
            "Fixed. Closed.",
        ])
        #expect(!t.contains { $0.hot })
        let other = Timeline.build(problem: p, actions: [a], me: "per_someoneelse", names: [me: "Maya"])
        #expect(other.contains { $0.text == "Maya said yes with Face ID" })
    }

    @Test func failedFixIsHot() throws {
        var a = try Action.awaiting()
        a.state = .failed
        let t = Timeline.build(problem: try Fixture.decode(Problem.self, "problem"), actions: [a], me: me)
        #expect(t.last == TimelineEntry(id: "\(a.id).state", at: a.updatedAt, text: "Didn't work: Undo the 3:08 update", hot: true))
    }

    @Test func fixedLCD() throws {
        let p = try Fixture.decode(Problem.self, "problem-resolved")
        let a = try Fixture.decode(Action.self, "action-done")
        #expect(LCD.fixed(problem: p, actions: [a], me: me, spentSeconds: 9) == ["FIXED IN 6 MIN", "YOU SPENT 9 SEC_"])
        #expect(LCD.fixed(problem: p, actions: [a], me: me, spentSeconds: nil) == ["FIXED IN 6 MIN", "YOU SAID YES_"])
        var alone = p
        alone.ackedAt = nil
        #expect(LCD.fixed(problem: alone, actions: [], me: me, spentSeconds: nil)
            == ["FIXED IN 6 MIN", "NO ONE WAS WOKEN_"])
        #expect(LCD.fixed(problem: try Fixture.decode(Problem.self, "problem"), actions: [], me: me, spentSeconds: nil)
            == ["NOT FIXED YET_"])
    }

    @Test func durations() {
        #expect(LCD.duration(ms: 9_000) == "9 SEC")
        #expect(LCD.duration(ms: 360_000) == "6 MIN")
        #expect(LCD.duration(ms: 7_500_000) == "2 H 5 MIN")
        #expect(LCD.duration(ms: 7_200_000) == "2 H")
        #expect(LCD.duration(ms: -5) == "0 SEC")
    }

    @Test func overview() throws {
        let open = try Fixture.decode(Problem.self, "problem")
        let fixed = try Fixture.decode(Problem.self, "problem-resolved")
        let now = fixed.resolvedAt! + 1_000  // Safe: the fixture is resolved.
        #expect(LCD.overview(problems: [open, fixed], now: now, timeZone: utc)
            == ["1 OPEN", "1 NEEDS YOU", "FIXED 1 TODAY_"])
        #expect(LCD.overview(problems: [fixed], now: now, timeZone: utc) == ["ALL GOOD", "FIXED 1 TODAY_"])
        #expect(LCD.screen(["a very long line that does not fit"]) == ["A VERY LONG LINE THA_"])
    }

    @Test func clock() {
        #expect(PlainWords.clock(1_792_638_600_000, timeZone: utc, locale: Locale(identifier: "en_US"))
            .hasPrefix("3:10"))
    }
}
