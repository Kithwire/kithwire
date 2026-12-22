import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// URLProtocol stub: records every request and answers with `StubHTTP.respond`.
final class StubHTTP: URLProtocol {
  static var requests: [URLRequest] = []
  static var respond: (URLRequest) -> (status: Int, body: String) = { _ in (200, "{}") }

  /// A URLSession whose requests are answered by this stub; resets the recorded requests.
  static func session(_ respond: @escaping (URLRequest) -> (status: Int, body: String))
    -> URLSession
  {
    requests = []
    self.respond = respond
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StubHTTP.self]
    return URLSession(configuration: config)
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Self.requests.append(request)
    let (status, body) = Self.respond(request)
    let response = HTTPURLResponse(
      url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(body.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

final class MemoryStorage: CacheStorage {
  var values: [String: Data] = [:]
  func getItem(_ key: String) throws -> Data? { values[key] }
  func setItem(_ key: String, _ value: Data) throws { values[key] = value }
  func removeItem(_ key: String) throws { values.removeValue(forKey: key) }
  func getAllKeys() throws -> [String] { Array(values.keys) }
}
