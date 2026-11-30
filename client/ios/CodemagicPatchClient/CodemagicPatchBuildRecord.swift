import Foundation

/**
 `buildTime` from the app's `CodemagicPatchBuild.json` (specs/build-metadata.md),
 read at most once per process: at boot when `state.json` has a pointer, and at install.

 The writer puts `buildTime` second, after `schemaVersion`, so boot reads only
 the head of the file: the embedded file list behind it can be long. A record
 whose head does not hold the member reads as unknown. The embedded pair is
 parsed separately, on first use.
 */
enum CodemagicPatchBuildRecord {
  static var buildTime: Int64? { cached }

  /// The usable embedded pair, parsed from the whole record on first use and kept
  /// for the process. Callers ask only while no OTA package is running.
  static var embeddedPair: CodemagicPatchEmbeddedPair? {
    embeddedPairLock.lock()
    defer { embeddedPairLock.unlock() }
    if let loaded = embeddedPairLoaded { return loaded }
    let pair = readEmbeddedPair()
    embeddedPairLoaded = .some(pair)
    return pair
  }

  private static let cached: Int64? = read()
  private static let headLength = 4096
  private static let embeddedPairLock = NSLock()
  private static var embeddedPairLoaded: CodemagicPatchEmbeddedPair??

  private static var recordURL: URL? {
    Bundle.main.url(forResource: "CodemagicPatchBuild", withExtension: "json")
  }

  private static func read() -> Int64? {
    guard let url = recordURL,
          let handle = try? FileHandle(forReadingFrom: url) else {
      return nil
    }
    defer { try? handle.close() }
    guard let head = try? handle.read(upToCount: headLength) else { return nil }
    return codemagicPatchBuildTime(head: [UInt8](head))
  }

  private static func readEmbeddedPair() -> CodemagicPatchEmbeddedPair? {
    guard let url = recordURL,
          let data = try? Data(contentsOf: url),
          let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      return nil
    }
    return codemagicPatchEmbeddedPair(record: record)
  }
}

struct CodemagicPatchEmbeddedPair {
  let packageHash: String
  let files: [String]
}

/// The embedded pair when it is usable (specs/build-metadata.md §8): a lowercase
/// SHA-256 hash and a non-empty list of paths that each pass the path test.
func codemagicPatchEmbeddedPair(record: [String: Any]) -> CodemagicPatchEmbeddedPair? {
  guard let hash = record["embeddedPackageHash"] as? String,
        CodemagicPatchStorage.isSafePackageHash(hash),
        let list = record["embeddedFiles"] as? [Any],
        !list.isEmpty else {
    return nil
  }
  var files: [String] = []
  files.reserveCapacity(list.count)
  for entry in list {
    guard let path = entry as? String, codemagicPatchIsSafeEmbeddedPath(path) else { return nil }
    files.append(path)
  }
  return CodemagicPatchEmbeddedPair(packageHash: hash, files: files)
}

/// Keeps a staged copy inside its directory whatever the record holds.
func codemagicPatchIsSafeEmbeddedPath(_ path: String) -> Bool {
  let bytes = Array(path.utf8)
  guard !bytes.isEmpty,
        !bytes.contains(0),
        !bytes.contains(UInt8(ascii: "\\")) else {
    return false
  }
  return bytes.split(separator: UInt8(ascii: "/"), omittingEmptySubsequences: false).allSatisfy { segment in
    !segment.isEmpty && !segment.elementsEqual([UInt8(ascii: ".")]) && !segment.elementsEqual([UInt8(ascii: "."), UInt8(ascii: ".")])
  }
}

/// `buildTime` from the head of a build record: the top-level members before it
/// must be scalars, and its value digits only, within the date range
/// (specs/build-metadata.md §3.1 rule 6). Anything else is unknown.
func codemagicPatchBuildTime(head: [UInt8]) -> Int64? {
  var scanner = CodemagicPatchJsonHeadScanner(bytes: head)
  guard scanner.consume(UInt8(ascii: "{")) else { return nil }
  while true {
    guard let key = scanner.string(), scanner.consume(UInt8(ascii: ":")) else { return nil }
    if key == "buildTime" {
      guard let literal = scanner.number(), scanner.atValueEnd() else { return nil }
      return codemagicPatchBuildTime(literal: literal)
    }
    guard scanner.skipScalar(), scanner.consume(UInt8(ascii: ",")) else { return nil }
  }
}

private func codemagicPatchBuildTime(literal: String) -> Int64? {
  guard let first = literal.first, first != "0",
        literal.count <= 16,
        literal.allSatisfy({ $0.isASCII && $0.isNumber }),
        let value = Int64(literal),
        value <= 8_640_000_000_000_000 else {
    return nil
  }
  return value
}

private struct CodemagicPatchJsonHeadScanner {
  let bytes: [UInt8]
  var index = 0

  mutating func consume(_ byte: UInt8) -> Bool {
    skipWhitespace()
    guard index < bytes.count, bytes[index] == byte else { return false }
    index += 1
    return true
  }

  mutating func string() -> String? {
    guard consume(UInt8(ascii: "\"")) else { return nil }
    let start = index
    while index < bytes.count {
      switch bytes[index] {
      case UInt8(ascii: "\\"):
        index += 2
      case UInt8(ascii: "\""):
        let value = String(decoding: bytes[start..<index], as: UTF8.self)
        index += 1
        return value
      default:
        index += 1
      }
    }
    return nil
  }

  mutating func number() -> String? {
    skipWhitespace()
    let start = index
    while index < bytes.count, Self.numberBytes.contains(bytes[index]) {
      index += 1
    }
    // A literal that runs to the end of the head may be cut short.
    guard index > start, index < bytes.count else { return nil }
    return String(decoding: bytes[start..<index], as: UTF8.self)
  }

  /// Whether the value just read is followed by `,` or `}`, as a complete member is.
  mutating func atValueEnd() -> Bool {
    skipWhitespace()
    return index < bytes.count && (bytes[index] == UInt8(ascii: ",") || bytes[index] == UInt8(ascii: "}"))
  }

  /// Skips a string, number, `true`, `false` or `null`; an object or array ends the scan.
  mutating func skipScalar() -> Bool {
    skipWhitespace()
    guard index < bytes.count else { return false }
    switch bytes[index] {
    case UInt8(ascii: "\""):
      return string() != nil
    case UInt8(ascii: "t"), UInt8(ascii: "f"), UInt8(ascii: "n"):
      while index < bytes.count, (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(bytes[index]) {
        index += 1
      }
      return index < bytes.count
    default:
      return number() != nil
    }
  }

  private mutating func skipWhitespace() {
    while index < bytes.count, Self.whitespace.contains(bytes[index]) {
      index += 1
    }
  }

  private static let whitespace: Set<UInt8> = [0x20, 0x09, 0x0A, 0x0D]
  private static let numberBytes = Set("0123456789+-.eE".utf8)
}
