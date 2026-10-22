import SwiftUI

/// The LCD panel: green glass, inset shadow, monospaced upper-case lines.
public struct LCDPanel: View {
    let lines: [String]
    var size: CGFloat = 26

    public init(lines: [String], size: CGFloat = 26) {
        self.lines = lines
        self.size = size
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line).lineLimit(1).minimumScaleFactor(0.6)
            }
        }
        .font(Pager.lcdFont(size: size))
        .foregroundStyle(Pager.lcdInk)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(LinearGradient(colors: [Pager.lcdTop, Pager.lcdBottom], startPoint: .top, endPoint: .bottom))
                .overlay(
                    RoundedRectangle(cornerRadius: 8)
                        .stroke(Color.black.opacity(0.28), lineWidth: 1.5)
                        .blur(radius: 2)
                        .offset(y: 1)
                        .mask(RoundedRectangle(cornerRadius: 8))
                )
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(lines.joined(separator: ". ").replacingOccurrences(of: "_", with: "").lowercased())
    }
}

/// Hairline-bordered card on warm paper.
public struct PagerCard<Content: View>: View {
    let content: Content
    public init(@ViewBuilder content: () -> Content) { self.content = content() }

    public var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(Pager.card, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Pager.line, lineWidth: 1))
    }
}

public enum PagerButtonKind { case primary, hot, alt }

public struct PagerButtonStyle: ButtonStyle {
    let kind: PagerButtonKind
    public init(_ kind: PagerButtonKind) { self.kind = kind }

    public func makeBody(configuration: Configuration) -> some View {
        let (bg, fg, edge): (Color, Color, Color) =
            switch kind {
            case .primary: (Pager.ink, Pager.paper, Pager.ink)
            case .hot: (Pager.hot, .white, Pager.hotEdge)
            case .alt: (Pager.card, Pager.ink, Pager.ink.opacity(0.22))
            }
        return configuration.label
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(fg)
            .background(bg, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(edge, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.85 : 1)
            .scaleEffect(configuration.isPressed ? 0.99 : 1)
    }
}

/// Small status pill: "Needs you", "Fixed"...
public struct StatusPill: View {
    public enum Tone { case hot, ok, plain }
    let text: String
    let tone: Tone

    public init(_ text: String, tone: Tone) {
        self.text = text
        self.tone = tone
    }

    public var body: some View {
        let (bg, fg): (Color, Color) =
            switch tone {
            case .hot: (Pager.hotBg, Pager.hotInk)
            case .ok: (Pager.okBg, Pager.ok)
            case .plain: (Pager.paper, Pager.ink2)
            }
        Text(text)
            .font(.caption.weight(.medium))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .foregroundStyle(fg)
            .background(bg, in: RoundedRectangle(cornerRadius: 5))
    }
}

extension StatusPill {
    static func forProblem(_ p: Problem, waitingForYes: Bool) -> StatusPill {
        if waitingForYes { return StatusPill("Needs you", tone: .hot) }
        switch p.state {
        case .resolved: return StatusPill("Fixed", tone: .ok)
        case .open where p.decision.level == .wake: return StatusPill("Needs you", tone: .hot)
        default: return StatusPill(PlainWords.problemState(p.state), tone: .plain)
        }
    }
}

/// "What happened" list.
public struct TimelineList: View {
    let entries: [TimelineEntry]
    public init(_ entries: [TimelineEntry]) { self.entries = entries }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("What happened").font(.subheadline.weight(.semibold)).foregroundStyle(Pager.ink)
                .padding(.bottom, 8)
            ForEach(entries) { e in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(PlainWords.clock(e.at))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(Pager.ink3)
                        .frame(width: 64, alignment: .leading)
                    Text(e.text)
                        .font(.subheadline.weight(e.hot ? .semibold : .regular))
                        .foregroundStyle(e.hot ? Pager.hotInk : Pager.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.vertical, 7)
                .overlay(alignment: .top) { Rectangle().fill(Pager.line).frame(height: 1) }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// An error line in signal orange. Failures are loud, never silent.
public struct ErrorLine: View {
    let text: String
    public init(_ text: String) { self.text = text }
    public var body: some View {
        Label(text, systemImage: "exclamationmark.triangle.fill")
            .font(.subheadline)
            .foregroundStyle(Pager.hotInk)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Pager.hotBg, in: RoundedRectangle(cornerRadius: 8))
    }
}
