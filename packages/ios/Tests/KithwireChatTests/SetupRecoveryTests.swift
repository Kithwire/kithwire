#if canImport(Network)
  import Network
  import XCTest

  @testable import KithwireChat

  private final class SetupFailureSocketServer: @unchecked Sendable {
    private let queue = DispatchQueue(label: "kithwire.tests.setup-recovery")
    private let listener: NWListener
    private var peers: [NWConnection] = []
    // Both state and peer updates run on the listener's serial queue.
    private var startResolved = false
    init() throws {
      let options = NWProtocolWebSocket.Options()
      options.autoReplyPing = true
      options.setClientRequestHandler(queue) { _, _ in
        NWProtocolWebSocket.Response(status: .accept, subprotocol: "kithwire")
      }
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
      parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
      listener = try NWListener(using: parameters)
    }
    func start() async throws -> URL {
      try await withCheckedThrowingContinuation { continuation in
        listener.stateUpdateHandler = { [weak self] state in
          guard let self, !self.startResolved else { return }
          if case .ready = state {
            self.startResolved = true
            continuation.resume(
              returning: URL(string: "http://127.0.0.1:\(self.listener.port!.rawValue)")!)
          } else if case .failed(let error) = state {
            self.startResolved = true
            continuation.resume(throwing: error)
          }
        }
        listener.newConnectionHandler = { [weak self] connection in
          guard let self else { return connection.cancel() }
          self.peers.append(connection)
          let attempt = self.peers.count
          connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection, case .ready = state else { return }
            let metadata = NWProtocolWebSocket.Metadata(opcode: attempt == 2 ? .close : .text)
            let content: Data
            if attempt == 2 {
              metadata.closeCode = .applicationCode(1011)
              content = Data("Failed to load memberships".utf8)
            } else {
              content = Data(
                #"{"type":"connection.established","user_id":"fixture-user","connected_at":"x"}"#
                  .utf8
              )
            }
            connection.send(
              content: content,
              contentContext: .init(identifier: "setup-fixture", metadata: [metadata]),
              isComplete: true, completion: .contentProcessed { _ in })
            self.read(connection)
          }
          connection.start(queue: self.queue)
        }
        listener.start(queue: queue)
      }
    }
    private func read(_ connection: NWConnection) {
      connection.receiveMessage { [weak self] data, context, _, error in
        guard let self else { return }
        let metadata =
          context?.protocolMetadata(definition: NWProtocolWebSocket.definition)
          as? NWProtocolWebSocket.Metadata
        if metadata?.opcode == .close { return }
        if let data, let frame = try? JSONValue.parse(data), frame["type"].string == "message.send"
        {
          let acknowledgement: JSONValue = .object([
            "type": .string("message.ack"), "ref": frame["ref"], "id": .integer(41),
            "channel_id": frame["channel_id"], "client_msg_id": frame["client_msg_id"],
            "created_at": .string("2026-10-03T00:00:00Z"),
          ])
          let response = NWProtocolWebSocket.Metadata(opcode: .text)
          connection.send(
            content: try? acknowledgement.data(),
            contentContext: .init(identifier: "setup-ack", metadata: [response]),
            isComplete: true, completion: .contentProcessed { _ in })
        }
        if error == nil { self.read(connection) }
      }
    }
    var attempts: Int { queue.sync { peers.count } }
    func stop() {
      queue.sync {
        listener.cancel()
        for peer in peers { peer.cancel() }
      }
    }
  }

  final class SetupRecoveryTests: XCTestCase {
    @MainActor func testMembershipSetupFailureRetriesWithoutAuthenticationFailure() async throws {
      let server = try SetupFailureSocketServer()
      let baseURL = try await server.start()
      defer { server.stop() }
      var tokenCalls = 0
      let client = KithwireChatClient(baseURL: baseURL) {
        tokenCalls += 1
        return "non-credential-loopback-fixture"
      }
      defer { client.disconnect() }
      // Un-jittered reconnect waits keep the reconnecting state observable.
      client.transport.newBackoff = { Backoff(base: 1, unit: { 1 }) }
      var states: [String] = []
      var errors: [JSONValue] = []
      let observer = client.onEvent { event in
        if event.type == "connection.state" { states.append(event.payload.string) }
        if event.type == "error" { errors.append(event.payload) }
      }
      defer { client.removeObserver(observer) }
      try await client.connect(userId: "fixture-user")
      client.transport.reconnect()
      let deadline = Date().addingTimeInterval(2)
      while client.connectionState != .reconnecting {
        guard Date() < deadline else { throw KithwireError(0, "Manual reconnect did not start") }
        try await Task.sleep(nanoseconds: 10_000_000)
      }
      let queued = client.sendMessage(
        channelId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", content: "queued through setup failure")
      let acknowledged = try await awaitGatewayTask(
        queued.task, phase: "mock setup recovery replay",
        diagnostic: { "state=\(client.connectionState.rawValue), attempts=\(server.attempts)" })
      XCTAssertEqual(acknowledged.id, 41)
      XCTAssertEqual(server.attempts, 3)
      XCTAssertEqual(tokenCalls, 3)
      XCTAssertTrue(states.contains("reconnecting"))
      XCTAssertEqual(client.connectionState, .connected)
      XCTAssertFalse(errors.contains { $0["message"].string == "Authentication failed" })
    }
  }
#endif
