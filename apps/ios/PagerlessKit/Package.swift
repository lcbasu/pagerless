// swift-tools-version: 6.0
import PackageDescription

// Everything except the app shell lives here so it builds and tests with plain
// `swift test` (macOS, fast) and `xcodebuild test` on an iOS Simulator.
let package = Package(
    name: "PagerlessKit",
    defaultLocalization: "en",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "PagerlessKit", targets: ["PagerlessKit"])
    ],
    targets: [
        .target(name: "PagerlessKit"),
        .testTarget(
            name: "PagerlessKitTests",
            dependencies: ["PagerlessKit"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
