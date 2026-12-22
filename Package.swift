// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "Kithwire", platforms: [.iOS(.v15), .macOS(.v12)],
  products: [
    .library(name: "KithwireChat", targets: ["KithwireChat"]),
    .library(name: "KithwireChatUI", targets: ["KithwireChatUI"]),
  ],
  targets: [
    .target(
      name: "KithwireChat", path: "packages/ios/Sources/KithwireChat", resources: [.process("Resources")]),
    .target(
      name: "KithwireChatUI", dependencies: ["KithwireChat"], path: "packages/ios/Sources/KithwireChatUI"),
    .testTarget(
      name: "KithwireChatTests", dependencies: ["KithwireChat"],
      path: "packages/ios/Tests/KithwireChatTests", resources: [.process("Resources")]),
    .testTarget(
      name: "KithwireChatUITests", dependencies: ["KithwireChatUI"],
      path: "packages/ios/Tests/KithwireChatUITests"),
  ]
)
