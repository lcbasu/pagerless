import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// Crash reports on disk. A signal crash can only write raw facts (signal, time, return addresses)
/// from inside the handler; the next launch turns them into an event.
///
/// Signal file format (text, one fact per line):
///
///     pagerless-crash 1
///     release 1.4.0+112
///     image MyApp<TAB>3F2A…-UUID<TAB>0x100000000<TAB>0x4000
///     signal 11
///     ts 1792670400000
///     0x0000000100abc123
///     …one return address per line
enum CrashFile {
    static let magic = "pagerless-crash 1"
    static let signalSuffix = ".crash"
    static let eventSuffix = ".json"

    struct SignalReport: Equatable {
        var signal: Int32
        var ts: Int64
        var release: String?
        var image: MainImage?
        var addresses: [UInt64]
    }

    /// The part written before the crash: everything known at start.
    static func header(release: String?, image: MainImage?) -> String {
        var s = magic + "\n"
        if let r = release { s += "release " + oneLine(r) + "\n" }
        if let i = image {
            s += "image \(oneLine(i.name))\t\(i.uuid)\t0x\(String(i.loadAddress, radix: 16))\t0x\(String(i.textSize, radix: 16))\n"
        }
        return s
    }

    static func parse(_ text: String) -> SignalReport? {
        var lines = text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
        guard lines.first == magic else { return nil }
        lines.removeFirst()
        var report = SignalReport(signal: 0, ts: 0, release: nil, image: nil, addresses: [])
        for line in lines {
            if line.hasPrefix("release ") {
                report.release = String(line.dropFirst("release ".count))
            } else if line.hasPrefix("image ") {
                let parts = line.dropFirst("image ".count).split(separator: "\t").map(String.init)
                if parts.count == 4, let load = hex(parts[2]), let size = hex(parts[3]) {
                    report.image = MainImage(name: parts[0], uuid: parts[1], loadAddress: load, textSize: size)
                }
            } else if line.hasPrefix("signal ") {
                report.signal = Int32(line.dropFirst("signal ".count)) ?? 0
            } else if line.hasPrefix("ts ") {
                report.ts = Int64(line.dropFirst("ts ".count)) ?? 0
            } else if let a = hex(line) {
                report.addresses.append(a)
            }
        }
        return report.signal > 0 ? report : nil
    }

    static func hex(_ s: String) -> UInt64? {
        guard s.hasPrefix("0x") else { return nil }
        return UInt64(s.dropFirst(2), radix: 16)
    }

    private static func oneLine(_ s: String) -> String {
        s.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\t", with: " ")
    }

    /// The signal's name and what it means, in plain words.
    static func describe(signal: Int32) -> (type: String, message: String) {
        switch signal {
        case SIGABRT: return ("SIGABRT", "The app stopped itself (abort)")
        case SIGSEGV: return ("SIGSEGV", "Bad memory access (segmentation fault)")
        case SIGBUS: return ("SIGBUS", "Bad memory access (bus error)")
        case SIGILL: return ("SIGILL", "Illegal instruction")
        case SIGFPE: return ("SIGFPE", "Arithmetic error")
        case SIGTRAP:
            return ("SIGTRAP", "Swift runtime trap (force-unwrapped nil, index out of range, fatalError or similar)")
        default: return ("SIG\(signal)", "Fatal signal \(signal)")
        }
    }

    /// Names the addresses that fall in the main executable, when the crashed build is this build
    /// (same image UUID): offset from the old load address, looked up at the new one.
    static func frames(
        for report: SignalReport, current: MainImage?, lookup: (UInt64) -> (name: String, offset: UInt64)? = symbolName
    ) -> [Frame] {
        report.addresses.map { addr in
            guard let old = report.image, addr >= old.loadAddress, addr - old.loadAddress < max(old.textSize, 1) else {
                return Frame(image: "?", address: addr)
            }
            let offset = addr - old.loadAddress
            if let cur = current, cur.uuid == old.uuid, let hit = lookup(cur.loadAddress + offset) {
                return Frame(
                    image: old.name, address: addr, symbol: Demangler.demangle(hit.name), offset: hit.offset,
                    rawSymbol: hit.name
                )
            }
            // Another build, or no symbol: image load address + offset, like the system's own reports.
            return Frame(image: old.name, address: addr, symbol: "0x" + String(old.loadAddress, radix: 16), offset: offset)
        }
    }

    static func symbolName(_ address: UInt64) -> (name: String, offset: UInt64)? {
        var info = Dl_info()
        guard let ptr = UnsafeRawPointer(bitPattern: UInt(address)), dladdr(ptr, &info) != 0,
              let name = info.dli_sname
        else { return nil }
        let start = UInt64(UInt(bitPattern: info.dli_saddr))
        return (String(cString: name), address >= start ? address - start : 0)
    }
}

// MARK: - Handlers

/// Fixed memory the signal handler uses. Allocated once at install; the handler only reads these
/// pointers and calls async-signal-safe functions (open, write, close, clock_gettime, backtrace).
private final class CrashSlots {
    static let pathCapacity = 1024
    static let headerCapacity = 4096
    static let maxFrames: Int32 = 128

    let path = UnsafeMutablePointer<CChar>.allocate(capacity: pathCapacity)
    let header = UnsafeMutablePointer<UInt8>.allocate(capacity: headerCapacity)
    let headerLength = UnsafeMutablePointer<Int>.allocate(capacity: 1)
    let frames = UnsafeMutablePointer<UnsafeMutableRawPointer?>.allocate(capacity: Int(maxFrames))
    let scratch = UnsafeMutablePointer<UInt8>.allocate(capacity: 32)
    let previous = UnsafeMutablePointer<sigaction>.allocate(capacity: Int(NSIG))
    /// [0] armed, [1] an NSException report was written, [2] a signal is being handled.
    let flags = UnsafeMutablePointer<Int32>.allocate(capacity: 3)

    init() {
        path.initialize(to: 0)
        headerLength.initialize(to: 0)
        flags.initialize(repeating: 0, count: 3)
        previous.initialize(repeating: sigaction(), count: Int(NSIG))
    }
}

private let slots = CrashSlots()
private var previousExceptionHandler: (@convention(c) (NSException) -> Void)?
private var exceptionWriter: ((NSException) -> Void)?

enum Crash {
    static let signals: [Int32] = [SIGABRT, SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGTRAP]

    /// Sets the file the next signal crash goes to and the facts known now. Safe to call again.
    static func prepare(path: URL, header: String) {
        let p = path.path.utf8CString
        let n = min(p.count, CrashSlots.pathCapacity - 1)
        for i in 0..<n { slots.path[i] = p[i] }
        slots.path[n] = 0
        let h = Array(header.utf8.prefix(CrashSlots.headerCapacity))
        for (i, b) in h.enumerated() { slots.header[i] = b }
        slots.headerLength.pointee = h.count
        // The first backtrace() call can load code; do it now, not inside a crash.
        _ = backtrace(slots.frames, 1)
    }

    /// Installs the signal and NSException handlers once per process; earlier handlers keep running after ours.
    static func install(onException: @escaping (NSException) -> Void) {
        exceptionWriter = onException
        guard slots.flags[0] == 0 else { return }
        slots.flags[0] = 1
        installAltStack()
        for sig in signals {
            var action = sigaction()
            action.__sigaction_u.__sa_sigaction = pagerlessSignalHandler
            action.sa_flags = SA_SIGINFO | SA_ONSTACK
            sigemptyset(&action.sa_mask)
            sigaction(sig, &action, slots.previous + Int(sig))
        }
        previousExceptionHandler = NSGetUncaughtExceptionHandler()
        NSSetUncaughtExceptionHandler(pagerlessExceptionHandler)
    }

    /// Stops writing signal reports (opt-out, refused key). Handlers stay installed and chain as before.
    static func disarm() {
        slots.path[0] = 0
    }

    /// Writes the signal report. Called from the signal handler, so async-signal-safe only:
    /// no allocation, no locks, no Swift strings.
    static func writeSignalReport(_ sig: Int32) {
        guard slots.path[0] != 0 else { return }
        let fd = open(slots.path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
        guard fd >= 0 else { return }
        writeBytes(fd, slots.header, slots.headerLength.pointee)
        writeLiteral(fd, "signal ")
        writeDecimal(fd, Int64(sig))
        writeLiteral(fd, "\nts ")
        var now = timespec()
        clock_gettime(CLOCK_REALTIME, &now)
        writeDecimal(fd, Int64(now.tv_sec) &* 1000 &+ Int64(now.tv_nsec / 1_000_000))
        writeLiteral(fd, "\n")
        let n = backtrace(slots.frames, CrashSlots.maxFrames)
        var i = 0
        while i < Int(n) {
            writeHex(fd, UInt64(UInt(bitPattern: slots.frames[i])))
            i += 1
        }
        close(fd)
    }

    fileprivate static func handleSignal(_ sig: Int32) {
        if slots.flags[2] == 0 {
            slots.flags[2] = 1
            // An uncaught NSException already wrote a full report; its abort() lands here.
            if slots.flags[1] == 0 { writeSignalReport(sig) }
        }
        // Put the earlier handlers back and re-raise: they (or the default action) end the process.
        for s in signals { sigaction(s, slots.previous + Int(s), nil) }
        raise(sig)
    }

    fileprivate static func handleException(_ e: NSException) {
        slots.flags[1] = 1
        exceptionWriter?(e)
        previousExceptionHandler?(e)
    }

    /// A separate stack so a stack overflow can still be reported (not available on watchOS and tvOS).
    private static func installAltStack() {
        #if os(iOS) || os(macOS) || os(visionOS)
        let size = 64 * 1024
        guard let mem = malloc(size) else { return }
        var stack = stack_t(ss_sp: mem, ss_size: size, ss_flags: 0)
        if sigaltstack(&stack, nil) != 0 { free(mem) }
        #endif
    }

    // MARK: async-signal-safe writers

    private static func writeBytes(_ fd: Int32, _ p: UnsafePointer<UInt8>, _ count: Int) {
        var done = 0
        while done < count {
            let n = write(fd, p + done, count - done)
            if n <= 0 { return }
            done += n
        }
    }

    private static func writeLiteral(_ fd: Int32, _ s: StaticString) {
        writeBytes(fd, s.utf8Start, s.utf8CodeUnitCount)
    }

    private static func writeDecimal(_ fd: Int32, _ value: Int64) {
        var v = value < 0 ? UInt64(bitPattern: 0 &- value) : UInt64(value)
        var i = 31
        repeat {
            slots.scratch[i] = UInt8(truncatingIfNeeded: 48 &+ v % 10)
            v /= 10
            i -= 1
        } while v > 0 && i > 0
        if value < 0 {
            slots.scratch[i] = 45 // "-"
            i -= 1
        }
        writeBytes(fd, slots.scratch + i + 1, 31 - i)
    }

    private static func writeHex(_ fd: Int32, _ value: UInt64) {
        slots.scratch[0] = 48 // "0"
        slots.scratch[1] = 120 // "x"
        var i = 0
        while i < 16 {
            let nibble = UInt8(truncatingIfNeeded: (value >> UInt64((15 - i) * 4)) & 0xF)
            slots.scratch[2 + i] = nibble < 10 ? 48 &+ nibble : 87 &+ nibble
            i += 1
        }
        slots.scratch[18] = 10 // "\n"
        writeBytes(fd, slots.scratch, 19)
    }
}

private func pagerlessSignalHandler(_ sig: Int32, _ info: UnsafeMutablePointer<__siginfo>?, _ context: UnsafeMutableRawPointer?) {
    Crash.handleSignal(sig)
}

private func pagerlessExceptionHandler(_ e: NSException) {
    Crash.handleException(e)
}
