import Foundation

/// One stack frame, from `Thread.callStackSymbols`, `NSException.callStackSymbols` or a crash file.
struct Frame: Equatable {
    var image: String
    var address: UInt64
    /// Function name (demangled when possible), or nil when the binary has no symbol for it.
    var symbol: String?
    var offset: UInt64?
    /// The symbol as the binary has it (mangled), used to tell SDK frames apart.
    var rawSymbol: String?

    /// A function name that identifies code across builds: not an address, not a stripped stand-in.
    var usableName: String? {
        guard let s = symbol, !s.isEmpty else { return nil }
        if s.hasPrefix("0x") || s == "<redacted>" || s.hasSuffix("_mh_execute_header") { return nil }
        // Stripped binaries resolve every address to the nearest exported symbol, usually `main`.
        if s == "main", let off = offset, off > 4096 { return nil }
        return s
    }

    var isSDK: Bool {
        if image == "Pagerless" { return true }
        // Everything defined in this module, closures included, mangles with the module first.
        if let raw = rawSymbol, raw.hasPrefix("$s9Pagerless") || raw.hasPrefix("_$s9Pagerless") { return true }
        guard let s = symbol else { return false }
        return s.hasPrefix("Pagerless.") || s.hasPrefix("static Pagerless.")
    }

    func render(index: Int) -> String {
        let addr = "0x" + String(format: "%016llx", address)
        var line = "\(index)  \(image)  \(addr)"
        if let s = symbol {
            line += "  \(s)"
            if let o = offset { line += " + \(o)" }
        }
        return line
    }
}

enum Frames {
    /// "3   MyApp   0x0000000100abc123 $s5MyApp4CartV3payyyKF + 123"
    private static let line = Scrubber.regex(#"^\s*\d+\s+(.+?)\s+0x([0-9a-fA-F]+)\s+(.+?)(?:\s+\+\s+(\d+))?\s*$"#)

    static func parse(_ symbols: [String], demangle: (String) -> String = Demangler.demangle) -> [Frame] {
        symbols.compactMap { parseLine($0, demangle: demangle) }
    }

    static func parseLine(_ text: String, demangle: (String) -> String = Demangler.demangle) -> Frame? {
        let ns = text as NSString
        guard let m = line.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        func group(_ i: Int) -> String? {
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
        guard let image = group(1), let hex = group(2), let address = UInt64(hex, radix: 16) else { return nil }
        let rawSymbol = group(3)
        let symbol = rawSymbol.map(demangle)
        return Frame(image: image, address: address, symbol: symbol, offset: group(4).flatMap { UInt64($0) },
                     rawSymbol: rawSymbol)
    }

    /// Drops SDK frames at the top so the first frame is the caller's code.
    static func droppingSDKPrefix(_ frames: [Frame]) -> [Frame] {
        Array(frames.drop(while: { $0.isSDK }))
    }

    /// The in-app frames that feed the fingerprint: app images only, never the SDK, named functions only.
    static func fingerprintParts(_ frames: [Frame], appImages: Set<String>) -> [Fingerprint.Part] {
        frames.compactMap { f in
            guard appImages.contains(f.image), !f.isSDK, let name = f.usableName else { return nil }
            return Fingerprint.Part(fn: name, file: f.image)
        }
    }

    static func render(_ frames: [Frame]) -> String {
        frames.enumerated().map { $0.element.render(index: $0.offset) }.joined(separator: "\n")
    }
}

/// Swift symbol demangling through the runtime's `swift_demangle`, when it is there.
enum Demangler {
    private typealias Fn = @convention(c) (
        UnsafePointer<CChar>?, Int, UnsafeMutablePointer<CChar>?, UnsafeMutablePointer<Int>?, UInt32
    ) -> UnsafeMutablePointer<CChar>?

    private static let fn: Fn? = {
        // RTLD_DEFAULT is ((void *)-2) on Apple platforms.
        guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "swift_demangle") else { return nil }
        return unsafeBitCast(sym, to: Fn.self)
    }()

    static func demangle(_ symbol: String) -> String {
        guard symbol.hasPrefix("$s") || symbol.hasPrefix("_$s") || symbol.hasPrefix("$S") || symbol.hasPrefix("_T"),
              let fn = fn
        else { return symbol }
        return symbol.withCString { cstr -> String in
            guard let out = fn(cstr, strlen(cstr), nil, nil, 0) else { return symbol }
            defer { free(out) }
            return String(cString: out)
        }
    }
}
