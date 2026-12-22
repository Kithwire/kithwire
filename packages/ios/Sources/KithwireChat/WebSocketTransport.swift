import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The parts of a WebSocket the transport uses, so tests can script one.
@MainActor protocol WebSocketConnection: AnyObject {
  /// The close code the peer sent, or 0 before a close.
  var closeCode: Int { get }
  var closeReason: Data? { get }
  /// The upgrade response's HTTP status, once the handshake was answered.
  var httpStatus: Int? { get }
  func receive() async throws -> URLSessionWebSocketTask.Message
  func send(_ data: Data) async throws
  func close(_ code: URLSessionWebSocketTask.CloseCode)
  /// Closes the socket from any thread, for a deinit.
  var abort: @Sendable () -> Void { get }
  /// Sends a ping; `pong` runs (on any thread) with nil once the peer answers.
  func ping(_ pong: @escaping @Sendable (Error?) -> Void)
}

/// Lets a deinit, which does not run on the main actor, stop a connect loop and its socket.
final class LoopStopper: @unchecked Sendable {
  private let lock = NSLock()
  private var loop: Task<Void, Never>?
  private var abortSocket: (@Sendable () -> Void)?

  func track(loop: Task<Void, Never>?) { locked { self.loop = loop } }
  func track(abortSocket: (@Sendable () -> Void)?) { locked { self.abortSocket = abortSocket } }
  func stop() {
    var stopped: (loop: Task<Void, Never>?, abortSocket: (@Sendable () -> Void)?)
    locked {
      stopped = (loop, abortSocket)
      loop = nil
      abortSocket = nil
    }
    // Cancelling runs the loop's cancellation handlers on this thread, a token provider's among
    // them: they must not find the lock held.
    stopped.loop?.cancel()
    stopped.abortSocket?()
  }
  private func locked(_ work: () -> Void) {
    lock.lock()
    defer { lock.unlock() }
    work()
  }
}

/// A URLSessionWebSocketTask, resumed on creation.
@MainActor final class URLSessionSocket: WebSocketConnection {
  /// A sync.response carries up to 100 full messages, past URLSession's 1 MiB default; a larger
  /// frame fails the receive and would reconnect forever.
  static let maximumMessageSize = 16 * 1024 * 1024
  let task: URLSessionWebSocketTask
  init(session: URLSession, url: URL, protocols: [String]) {
    task = session.webSocketTask(with: url, protocols: protocols)
    task.maximumMessageSize = Self.maximumMessageSize
    task.resume()
  }
  var closeCode: Int { task.closeCode.rawValue }
  var closeReason: Data? { task.closeReason }
  var httpStatus: Int? { (task.response as? HTTPURLResponse)?.statusCode }
  func receive() async throws -> URLSessionWebSocketTask.Message { try await task.receive() }
  func send(_ data: Data) async throws { try await task.send(.data(data)) }
  func close(_ code: URLSessionWebSocketTask.CloseCode) { task.cancel(with: code, reason: nil) }
  var abort: @Sendable () -> Void { { [task] in task.cancel(with: .goingAway, reason: nil) } }
  func ping(_ pong: @escaping @Sendable (Error?) -> Void) {
    task.sendPing { error in pong(error) }
  }
}

@MainActor public final class WebSocketTransport {
  public private(set) var state: ConnectionState = .disconnected
  public var onState: ((ConnectionState) -> Void)?
  public var onFrame: ((JSONValue) -> Void)?
  /// Every frame the decoder accepts; refusals (unknown types included) go to onFrameError.
  /// Defaults to `onFrame`.
  var onServerFrame: ((ServerFrame) -> Void)?
  var onRecoveryHint: ((String) -> Void)?
  public var onError: ((Error) -> Void)?
  /// A frame that cannot be handled; the socket stays open. Defaults to `onError`.
  var onFrameError: ((Error) -> Void)?
  var openSocket: @MainActor (URL, [String]) -> WebSocketConnection
  var newBackoff: () -> Backoff = { Backoff(base: 1) }
  var clock = KithwireClock.system
  /// How often to ping; a socket that has not answered the previous ping is closed and replaced,
  /// so a half-open connection is noticed within two intervals.
  var pingInterval: TimeInterval = 15
  private var heartbeat: Task<Void, Never>?
  private var socketId = UUID()
  private var awaitingPong = false
  /// Stops the loop when the owning client is discarded without disconnecting.
  nonisolated let stopper = LoopStopper()
  private let http: HttpClient
  private var socket: WebSocketConnection? {
    didSet {
      heartbeat?.cancel()
      heartbeat = nil
      socketId = UUID()
      stopper.track(abortSocket: socket?.abort)
    }
  }
  private var loop: Task<Void, Never>? {
    didSet { stopper.track(loop: loop) }
  }
  private var generation = UUID()
  public init(http: HttpClient) {
    self.http = http
    openSocket = { [session = http.session] url, protocols in
      URLSessionSocket(session: session, url: url, protocols: protocols)
    }
  }
  public func connect() {
    guard loop == nil else { return }
    generation = UUID()
    let generation = generation
    transition(.connect)
    loop = Task { [weak self] in
      guard let self else { return }
      await self.run(generation)
    }
  }
  private enum Next { case refresh, backoff, stop }
  private func run(_ generation: UUID) async {
    var backoff = newBackoff()
    var authRetried = false
    while !Task.isCancelled && self.generation == generation {
      var providerRejected = false
      do {
        let token: String
        do { token = try await http.tokenProvider() } catch {
          providerRejected = (error as? KithwireError)?.code == 4001
          throw error
        }
        guard let ws = try open(generation, token: token) else { return }
        try await pump(ws, generation) {
          backoff.reset()
          authRetried = false
        }
        return
      } catch {
        // Only a gateway rejection earns a refresh; the provider's own is terminal.
        let mayRefresh = !authRetried && !providerRejected
        switch afterFailure(error, generation, mayRefresh: mayRefresh) {
        case .refresh:
          authRetried = true
          continue
        case .backoff: break
        case .stop: return
        }
      }
      try? await clock.sleep(for: backoff.next())
    }
  }
  /// Opens a socket with `token`; nil when the attempt was superseded meanwhile.
  private func open(_ generation: UUID, token: String) throws -> WebSocketConnection? {
    guard self.generation == generation else { return nil }
    guard
      var c = URLComponents(
        url: http.baseURL.appendingPathComponent("ws"), resolvingAgainstBaseURL: false),
      let scheme = c.scheme?.lowercased(), ["http", "https"].contains(scheme), c.host != nil
    else { throw KithwireError(4000, "Invalid base URL") }
    c.scheme = scheme == "https" ? "wss" : "ws"
    guard let url = c.url else { throw KithwireError(4000, "Invalid WebSocket URL") }
    let ws = openSocket(url, ["kithwire", "kithwire-token." + token])
    socket = ws
    return ws
  }
  /// Reads frames until the socket fails (thrown) or the attempt is superseded (returns).
  private func pump(
    _ ws: WebSocketConnection, _ generation: UUID, established: () -> Void
  ) async throws {
    while !Task.isCancelled && self.generation == generation {
      let message = try await ws.receive()
      guard self.generation == generation else { return }
      let data: Data
      switch message {
      case .data(let d): data = d
      case .string(let s): data = Data(s.utf8)
      @unknown default: continue
      }
      let frame: ServerFrame
      switch ServerFrameDecoder.decode(data) {
      case .frame(let decoded): frame = decoded
      case .unknown(let type):
        (onFrameError ?? onError)?(KithwireError(5000, "Unknown frame type \(type)"))
        continue
      case .invalid(_, let detail):
        (onFrameError ?? onError)?(KithwireError(5000, detail))
        continue
      }
      if frame.type == .connectionEstablished {
        established()
        startHeartbeat(ws)
        transition(.open)
      }
      if frame.type == .error && frame.payload["code"].int == 4001 {
        throw KithwireError.unauthorized
      }
      guard self.generation == generation else { return }
      if let onServerFrame { onServerFrame(frame) } else { onFrame?(frame.payload) }
    }
  }
  private func startHeartbeat(_ ws: WebSocketConnection) {
    heartbeat?.cancel()
    awaitingPong = false
    let id = socketId
    heartbeat = Task { [weak self] in
      while let self, !Task.isCancelled, self.socketId == id {
        do { try await self.clock.sleep(for: self.pingInterval) } catch { return }
        guard self.socketId == id else { return }
        if self.awaitingPong {
          ws.close(.goingAway)
          return
        }
        self.awaitingPong = true
        ws.ping { [weak self] error in
          guard error == nil else { return }
          Task { @MainActor in if self?.socketId == id { self?.awaitingPong = false } }
        }
      }
    }
  }
  private func afterFailure(_ error: Error, _ generation: UUID, mayRefresh: Bool) -> Next {
    guard self.generation == generation && !Task.isCancelled else { return .stop }
    if let reason = recoveryCloseReason(socket?.closeCode ?? 0, socket?.closeReason),
      let channel = recoveryChannel(reason)
    {
      onRecoveryHint?(channel)
      guard self.generation == generation && !Task.isCancelled else { return .stop }
    }
    let failure = connectionFailure(error)
    if let e = failure as? KithwireError, e.code == 4001, mayRefresh {
      socket?.close(.goingAway)
      socket = nil
      transition(.refresh)
      return .refresh
    }
    onError?(failure)
    guard self.generation == generation && !Task.isCancelled else { return .stop }
    socket?.close(.goingAway)
    socket = nil
    if let error = failure as? KithwireError, [4000, 4001].contains(error.code) {
      loop = nil
      transition(error.code == 4001 ? .authRejected : .disconnect)
      return .stop
    }
    transition(.drop)
    return .backoff
  }
  /// What a failed attempt reports: handshake and close statuses become protocol errors, and a
  /// cancellation the caller did not ask for becomes a lost connection.
  private func connectionFailure(_ error: Error) -> Error {
    let status = socket?.httpStatus
    let failure: Error =
      (status == 401 || socket?.closeCode == 4001)
      ? KithwireError.unauthorized
      : status == 429 ? KithwireError(4029, "Connection rate limit exceeded") : error
    if failure is CancellationError || (failure as? URLError)?.code == .cancelled {
      return URLError(.networkConnectionLost, userInfo: [NSUnderlyingErrorKey: failure])
    }
    return failure
  }
  public func send(_ frame: JSONValue) async throws {
    try ProtocolValidation.validate(frame)
    guard state == .connected, let socket else { throw KithwireError(0, "Not connected") }
    try await socket.send(frame.data())
  }
  public func reconnect() { socket?.close(.goingAway) }
  /// Whether a connect loop is alive (connecting, connected or waiting to reconnect).
  var isRunning: Bool { loop != nil }

  public func unauthorized() {
    stop()
    transition(.authRejected)
  }
  public func disconnect() {
    stop()
    transition(.disconnect)
  }
  private func stop() {
    generation = UUID()
    loop?.cancel()
    loop = nil
    socket?.close(.normalClosure)
    socket = nil
  }
  /// The only way the state changes: through the connection state table.
  private func transition(_ event: ConnectionEvent) {
    let next = nextConnectionState(state, event)
    guard state != next else { return }
    state = next
    onState?(next)
  }
}
