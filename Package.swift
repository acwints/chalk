// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "Chalk",
    platforms: [.macOS("15.0")],
    targets: [
        .target(name: "ChalkCore", path: "Sources/ChalkCore"),
        .executableTarget(name: "Chalk", dependencies: ["ChalkCore"], path: "Sources/Chalk"),
        .testTarget(name: "ChalkCoreTests", dependencies: ["ChalkCore"], path: "Tests/ChalkCoreTests"),
    ]
)
