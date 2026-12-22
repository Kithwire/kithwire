import Foundation

public protocol CacheStorage: AnyObject {
  func getItem(_ key: String) throws -> Data?
  func setItem(_ key: String, _ value: Data) throws
  func removeItem(_ key: String) throws
  func getAllKeys() throws -> [String]
}
/// One file per key in `directory`. A file is named by the SHA-256 of its key's UTF-8 bytes, so
/// every name fits a file system's 255-byte limit however long the key, and keys are told apart by
/// their bytes (two spellings of one canonical string are two keys). The file holds its key, so
/// `getAllKeys` lists keys and a file whose key is another (a collision) is not read as this one's.
public final class FileCacheStorage: CacheStorage {
  private let directory: URL
  public init(directory: URL) throws {
    self.directory = directory
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }
  private func url(_ key: String) -> URL {
    directory.appendingPathComponent(SHA256.hex(key.utf8))
  }
  /// The key stored in a file and its value: a 4-byte big-endian key length, the key, the value.
  private static func read(_ file: URL) throws -> (key: [UInt8], value: Data)? {
    guard FileManager.default.fileExists(atPath: file.path) else { return nil }
    let bytes = [UInt8](try Data(contentsOf: file))
    guard bytes.count >= 4 else { return nil }
    let length = bytes[0..<4].reduce(0) { $0 << 8 | Int($1) }
    guard bytes.count >= 4 + length else { return nil }
    return (Array(bytes[4..<4 + length]), Data(bytes[(4 + length)...]))
  }
  public func getItem(_ key: String) throws -> Data? {
    guard let stored = try Self.read(url(key)), stored.key == Array(key.utf8) else { return nil }
    return stored.value
  }
  public func setItem(_ key: String, _ value: Data) throws {
    let name = Array(key.utf8)
    var file = Data((0..<4).map { UInt8(truncatingIfNeeded: name.count >> (24 - $0 * 8)) })
    file.append(contentsOf: name)
    file.append(value)
    try file.write(to: url(key), options: .atomic)
  }
  public func removeItem(_ key: String) throws {
    let file = url(key)
    guard let stored = try Self.read(file), stored.key == Array(key.utf8) else { return }
    try FileManager.default.removeItem(at: file)
  }
  public func getAllKeys() throws -> [String] {
    try FileManager.default.contentsOfDirectory(atPath: directory.path).compactMap { name in
      guard name.utf8.count == 64,
        let stored = try? Self.read(directory.appendingPathComponent(name)),
        SHA256.hex(stored.key) == name
      else { return nil }
      return String(decoding: stored.key, as: UTF8.self)
    }
  }
}
@MainActor public final class MessageCache {
  private struct Entry: Codable {
    let saved: Date
    let messages: [Message]
  }
  private let storage: CacheStorage
  private let options: ChatClientOptions
  public init(storage: CacheStorage, options: ChatClientOptions = .init()) {
    self.storage = storage
    self.options = options
  }
  public func load(_ channel: String) throws -> [Message] {
    guard let data = try storage.getItem("kithwire_messages_" + channel),
      let entry = try? JSONDecoder().decode(Entry.self, from: data),
      Date().timeIntervalSince(entry.saved) < options.staleThreshold
    else {
      var entries = try cacheIndex()
      entries.removeValue(forKey: "kithwire_messages_" + channel)
      try storage.setItem("kithwire_cache_index", JSONEncoder().encode(entries))
      index = entries
      try storage.removeItem("kithwire_messages_" + channel)
      return []
    }
    return entry.messages
  }
  private var index: [String: Date]?
  private func cacheIndex() throws -> [String: Date] {
    if let index { return index }
    if let data = try storage.getItem("kithwire_cache_index"),
      let saved = try? JSONDecoder().decode([String: Date].self, from: data)
    {
      index = saved
      return saved
    }
    var saved: [String: Date] = [:]
    for key in try storage.getAllKeys().filter({ $0.hasPrefix("kithwire_messages_") }) {
      if let data = try storage.getItem(key),
        let entry = try? JSONDecoder().decode(Entry.self, from: data)
      {
        saved[key] = entry.saved
      }
    }
    index = saved
    return saved
  }
  public func save(_ channel: String, messages: [Message]) throws {
    let key = "kithwire_messages_" + channel
    let values = messages.filter { !$0.isStream }.suffix(options.maxMessagesPerChannel).map {
      m -> Message in
      var m = m
      m.attachments = m.attachments.map { a in
        var a = a
        a.url = nil
        return a
      }
      return m
    }
    var entries = try cacheIndex()
    let now = Date()
    try storage.setItem(key, JSONEncoder().encode(Entry(saved: now, messages: values)))
    entries[key] = now
    for entry in entries.sorted(by: { $0.value < $1.value }).prefix(
      max(0, entries.count - options.maxChannels))
    {
      try storage.removeItem(entry.key)
      entries.removeValue(forKey: entry.key)
    }
    try storage.setItem("kithwire_cache_index", JSONEncoder().encode(entries))
    index = entries
  }
}
