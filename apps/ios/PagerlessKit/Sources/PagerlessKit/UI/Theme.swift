import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// The "Pager" palette (D-6): warm paper, charcoal plastic, LCD green, signal orange.
/// Light values are the mock's (docs/artifacts/pagerless.html, `.mock` tokens); dark values keep
/// the same roles on charcoal. The LCD stays green in both: it is a physical screen.
public enum Pager {
    public static let paper = Color(light: 0xF2EEE3, dark: 0x17191B)
    public static let card = Color(light: 0xFBF9F2, dark: 0x1E2022)
    public static let ink = Color(light: 0x1E2022, dark: 0xF2EEE3)
    public static let ink2 = Color(light: 0x55595B, dark: 0xB9B5A8)
    public static let ink3 = Color(light: 0x8A8C88, dark: 0x8A8C88)
    public static let rule = Color(light: 0xD6D0BF, dark: 0x3A3D40)
    public static let line = Color(light: 0x1E2022, dark: 0xF2EEE3).opacity(0.13)
    public static let lcdTop = Color(hex: 0xBACE99)
    public static let lcdBottom = Color(hex: 0xA3B985)
    public static let lcd = Color(hex: 0xB5C994)
    public static let lcdInk = Color(hex: 0x1D2812)
    public static let hot = Color(hex: 0xFF5A1F)
    public static let hotEdge = Color(hex: 0xE24A12)
    public static let hotBg = Color(light: 0xFFE3D5, dark: 0x3A1F12)
    public static let hotInk = Color(light: 0xB23A0C, dark: 0xFF8A5C)
    public static let askBg = Color(light: 0xFFF8F4, dark: 0x2A1C14)
    public static let ok = Color(light: 0x3E6B2E, dark: 0x9CC77F)
    public static let okBg = Color(light: 0xE1EBCF, dark: 0x22301A)
    public static let plastic = Color(hex: 0x2D3134)
    public static let plasticDark = Color(hex: 0x17191B)

    /// VT323 when it is bundled (SIL OFL 1.1, allowed), otherwise SF Mono. The app ships
    /// without it today; drop VT323-Regular.ttf into the app target and list it in
    /// UIAppFonts to switch.
    public static func lcdFont(size: CGFloat) -> Font {
        #if canImport(UIKit)
        if UIFont(name: "VT323", size: size) != nil { return .custom("VT323", size: size) }
        #endif
        return .system(size: size * 0.82, weight: .medium, design: .monospaced)
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }

    init(light: UInt32, dark: UInt32) {
        #if canImport(UIKit)
        self.init(uiColor: UIColor { traits in
            UIColor(Color(hex: traits.userInterfaceStyle == .dark ? dark : light))
        })
        #elseif canImport(AppKit)
        self.init(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return NSColor(Color(hex: isDark ? dark : light))
        })
        #else
        self.init(hex: light)
        #endif
    }
}
