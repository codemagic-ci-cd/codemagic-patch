// Adapted from a91334717c3e925095746946c6ce768bf36bb34a
// client/ios/CodemagicPatchClient/CodemagicPatchBuildRecord.swift (Apache-2.0). Capacitor
// packages the build record in the public web directory.
import Foundation

/// Read only the record header once per process. The writer places buildTime before the
/// potentially large embedded file list.
enum CodemagicPatchBuildRecord {
    static var buildTime: Int64? { cached }

    /// Always the web directory the binary shipped with: an OTA package moves the
    /// WebView's base path, not the main bundle's resources.
    private static let cached: Int64? = read(
        at: Bundle.main.url(forResource: "CodemagicPatchBuild", withExtension: "json", subdirectory: "public")
    )
    private static let headLength = 4096

    /// Nil for a missing or unreadable file, like a record without a usable `buildTime`.
    static func read(at url: URL?) -> Int64? {
        guard let url = url, let handle = try? FileHandle(forReadingFrom: url) else {
            return nil
        }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: headLength) else { return nil }
        return codemagicPatchBuildTime(head: [UInt8](head))
    }
}

/// Only trust an in-range integer buildTime preceded by scalar fields in the record header.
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
