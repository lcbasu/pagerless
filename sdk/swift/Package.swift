// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "Pagerless",
    platforms: [.iOS(.v13), .macOS(.v11), .watchOS(.v7), .tvOS(.v13)],
    products: [
        .library(name: "Pagerless", targets: ["Pagerless"]),
    ],
    targets: [
        .target(name: "Pagerless", path: "Sources/Pagerless"),
        .testTarget(name: "PagerlessTests", dependencies: ["Pagerless"], path: "Tests/PagerlessTests"),
    ]
)
