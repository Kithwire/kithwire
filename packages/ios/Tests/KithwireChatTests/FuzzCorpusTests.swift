import XCTest

@testable import KithwireChat

/// core conformance/fuzz-corpus.json: every entry reaches the TypeScript decoder's verdict.
final class FuzzCorpusTests: XCTestCase {
  private var entries: [JSONValue] {
    let url = Bundle.module.url(forResource: "fuzz-corpus", withExtension: "json")!
    return (try? JSONValue.parse(Data(contentsOf: url)))?["entries"].array ?? []
  }

  private func verdict(_ raw: String) -> String {
    switch ServerFrameDecoder.decode(Data(raw.utf8)) {
    case .frame(let frame): return "accept \(frame.type.rawValue)"
    case .unknown: return "reject unknown_type"
    case .invalid(let reason, _): return "reject \(reason.rawValue)"
    }
  }

  func testEveryEntryReachesTheTypeScriptVerdict() {
    let entries = entries
    XCTAssertEqual(entries.count, 404)
    let mismatches = entries.compactMap { entry -> String? in
      let expected =
        entry["expect"].string == "accept"
        ? "accept \(entry["frameType"].string)" : "reject \(entry["reason"].string)"
      let actual = verdict(entry["raw"].string)
      return actual == expected
        ? nil : "\(entry["name"].string): expected \(expected), got \(actual)"
    }
    XCTAssertEqual(mismatches, [])
  }

  @MainActor func testEveryRefusedEntryIsReportedOnAnOpenSocket() async throws {
    let refused = entries.filter { $0["expect"].string == "reject" }.map { $0["raw"].string }
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    var errors = 0
    _ = client.onEvent { if $0.type == "error" { errors += 1 } }
    try await client.connect(userId: "alice")
    for raw in refused { log.last.deliver(text: raw) }
    try await awaitCondition("errors") { errors == refused.count }
    XCTAssertEqual(log.sockets.count, 1)
    XCTAssertEqual(client.connectionState, .connected)
  }
}
