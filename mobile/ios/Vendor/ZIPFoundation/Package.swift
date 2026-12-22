// swift-tools-version:5.9
// Apple-only target from https://github.com/weichsel/ZIPFoundation 0.9.20
// 22787ffb59de99e5dc1fbfe80b19c97a904ad48d. Sources and MIT license included.
import PackageDescription

let package = Package(
    name: "ZIPFoundation",
    platforms: [.macOS(.v10_13), .iOS(.v12)],
    products: [.library(name: "ZIPFoundation", targets: ["ZIPFoundation"])],
    targets: [.target(name: "ZIPFoundation", resources: [.copy("Resources/PrivacyInfo.xcprivacy")])]
)
