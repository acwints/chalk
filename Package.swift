// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "Arrowclip",
    platforms: [.macOS("15.0")],
    targets: [
        .target(name: "ChalkCore", path: "Sources/ChalkCore"),
        .executableTarget(name: "Arrowclip", dependencies: ["ChalkCore"], path: "Sources/Chalk"),
        .testTarget(name: "ChalkCoreTests", dependencies: ["ChalkCore"], path: "Tests/ChalkCoreTests"),
        .testTarget(name: "ArrowclipTests", dependencies: ["Arrowclip"], path: "Tests/ArrowclipTests"),
    ]
)
