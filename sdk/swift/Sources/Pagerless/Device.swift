import Foundation
#if canImport(MachO)
import MachO
#endif

/// Facts about the device and app that ride on every event. No identifiers: no IDFA, no
/// identifierForVendor, no install or user id.
struct DeviceInfo: Equatable {
    var os: String
    var osVersion: String
    var model: String?
    var appVersion: String?
    var appBuild: String?
    var bundleID: String?

    var tags: [String: String] {
        var t = ["sdk": Pagerless.sdkTag, "os": os, "os.version": osVersion]
        if let m = model { t["device.model"] = m }
        if let v = appVersion { t["app.version"] = v }
        if let b = appBuild { t["app.build"] = b }
        return t
    }

    static func current(bundle: Bundle = .main, process: ProcessInfo = .processInfo) -> DeviceInfo {
        let v = process.operatingSystemVersion
        var version = "\(v.majorVersion).\(v.minorVersion)"
        if v.patchVersion > 0 { version += ".\(v.patchVersion)" }
        let model = process.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? hardwareModel()
        return DeviceInfo(
            os: osName(model: model),
            osVersion: version,
            model: model,
            appVersion: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
            appBuild: bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
            bundleID: bundle.bundleIdentifier
        )
    }

    static func osName(model: String?) -> String {
        #if os(visionOS)
        return "visionOS"
        #elseif os(iOS)
        if ProcessInfo.processInfo.isMacCatalystApp { return "macOS" }
        return model?.hasPrefix("iPad") == true ? "iPadOS" : "iOS"
        #elseif os(watchOS)
        return "watchOS"
        #elseif os(tvOS)
        return "tvOS"
        #else
        return "macOS"
        #endif
    }

    /// "iPhone16,2" on devices, "Mac14,2" on Macs.
    static func hardwareModel() -> String? {
        #if os(macOS) || targetEnvironment(macCatalyst)
        let name = "hw.model"
        #else
        let name = "hw.machine"
        #endif
        var size = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var buf = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &buf, &size, nil, 0) == 0 else { return nil }
        let s = String(cString: buf)
        return s.isEmpty ? nil : s
    }
}

/// The app's own binaries, which decide which frames are "in-app".
struct AppImages {
    /// Image names (last path component) of the main executable and the app's own frameworks.
    var names: Set<String>
    var main: MainImage?

    static func current(bundle: Bundle = .main) -> AppImages {
        var names = Set<String>()
        if let exe = bundle.executableURL?.lastPathComponent { names.insert(exe) }
        let bundleName = "/" + (bundle.bundlePath as NSString).lastPathComponent + "/"
        for i in 0..<_dyld_image_count() {
            guard let c = _dyld_get_image_name(i) else { continue }
            let path = String(cString: c)
            if path.contains(bundleName), !path.hasSuffix("/Pagerless") {
                names.insert((path as NSString).lastPathComponent)
            }
        }
        return AppImages(names: names, main: MainImage.current())
    }
}

/// Where the main executable is loaded, so a crash's raw addresses can be named on the next launch.
struct MainImage: Equatable {
    var name: String
    var uuid: String
    var loadAddress: UInt64
    var textSize: UInt64

    static func current() -> MainImage? {
        guard let header = _dyld_get_image_header(0), let c = _dyld_get_image_name(0) else { return nil }
        let name = (String(cString: c) as NSString).lastPathComponent
        guard let info = MachHeader.read(UnsafeRawPointer(header)) else { return nil }
        return MainImage(
            name: name, uuid: info.uuid, loadAddress: UInt64(UInt(bitPattern: header)), textSize: info.textSize
        )
    }
}

enum MachHeader {
    /// LC_UUID and the __TEXT segment size from a loaded Mach-O header.
    static func read(_ header: UnsafeRawPointer) -> (uuid: String, textSize: UInt64)? {
        let magic = header.loadUnaligned(as: UInt32.self)
        let is64 = magic == MH_MAGIC_64
        guard is64 || magic == MH_MAGIC else { return nil }
        let mh = header.loadUnaligned(as: mach_header.self)
        var cmd = header + (is64 ? MemoryLayout<mach_header_64>.size : MemoryLayout<mach_header>.size)
        var uuid: String?
        var textSize: UInt64 = 0
        for _ in 0..<mh.ncmds {
            let lc = cmd.loadUnaligned(as: load_command.self)
            if lc.cmd == UInt32(LC_UUID) {
                let u = cmd.loadUnaligned(as: uuid_command.self).uuid
                uuid = UUID(uuid: u).uuidString
            } else if lc.cmd == UInt32(LC_SEGMENT_64) {
                let seg = cmd.loadUnaligned(as: segment_command_64.self)
                if segName(seg.segname) == "__TEXT" { textSize = seg.vmsize }
            } else if lc.cmd == UInt32(LC_SEGMENT) {
                let seg = cmd.loadUnaligned(as: segment_command.self)
                if segName(seg.segname) == "__TEXT" { textSize = UInt64(seg.vmsize) }
            }
            cmd += Int(lc.cmdsize)
        }
        guard let id = uuid else { return nil }
        return (id, textSize)
    }

    private static func segName(_ t: (CChar, CChar, CChar, CChar, CChar, CChar, CChar, CChar,
                                      CChar, CChar, CChar, CChar, CChar, CChar, CChar, CChar)) -> String {
        withUnsafeBytes(of: t) { raw in
            let bytes = raw.prefix { $0 != 0 }
            return String(decoding: bytes, as: UTF8.self)
        }
    }
}
