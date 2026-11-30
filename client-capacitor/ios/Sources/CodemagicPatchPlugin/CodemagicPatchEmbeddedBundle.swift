import Foundation
import Darwin

/// The embedded pair of the app's build record (`embeddedPackageHash`, `embeddedFiles`,
/// specs/build-metadata.md): the baseline a patch can apply to while the embedded bundle
/// runs. Read in full the first time it is needed, apart from the `buildTime` head read
/// at boot, and kept for the process.
final class CodemagicPatchEmbeddedBundle {
    struct Pair: Equatable {
        let packageHash: String
        let files: [String]
    }

    /// Where staging reads the listed files from: the directory the record sits in.
    let sourceDirectory: URL?

    private let recordURL: URL?
    private let lock = NSLock()
    private var loaded = false
    private var cached: Pair?

    init(recordURL: URL?, sourceDirectory: URL? = nil) {
        self.recordURL = recordURL
        self.sourceDirectory = sourceDirectory ?? recordURL?.deletingLastPathComponent()
    }

    /// The web directory the binary shipped with, as `CodemagicPatchBuildRecord` reads it.
    static func app() -> CodemagicPatchEmbeddedBundle {
        CodemagicPatchEmbeddedBundle(
            recordURL: Bundle.main.url(forResource: "CodemagicPatchBuild", withExtension: "json", subdirectory: "public")
        )
    }

    /// Nil when the record is missing or its pair is unusable: no baseline, not an error.
    func pair() -> Pair? {
        lock.lock()
        defer { lock.unlock() }
        if !loaded {
            cached = recordURL.flatMap { try? Data(contentsOf: $0) }.flatMap(Self.parse)
            loaded = true
        }
        return cached
    }

    static func parse(_ data: Data) -> Pair? {
        guard let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let hash = record["embeddedPackageHash"] as? String,
              CodemagicPatchStorage.isSafePackageHash(hash),
              let files = record["embeddedFiles"] as? [Any],
              !files.isEmpty else {
            return nil
        }
        var paths: [String] = []
        for file in files {
            guard let path = file as? String, isSafeRelativePath(path) else { return nil }
            paths.append(path)
        }
        return Pair(packageHash: hash, files: paths)
    }

    /// The strings become file paths under the staging directory, so none may leave it.
    static func isSafeRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\\"), !path.utf8.contains(0) else {
            return false
        }
        return path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy {
            !$0.isEmpty && $0 != "." && $0 != ".."
        }
    }
}

/// Copies the listed embedded files into a staging directory, keeping each name's bytes:
/// paths are built from the record's UTF-8 and handed to POSIX calls, because Foundation
/// writes the decomposed form of a non-ASCII name and the staged tree must hash as listed.
enum CodemagicPatchEmbeddedStaging {
    typealias Clone = (_ source: UnsafePointer<CChar>, _ destination: UnsafePointer<CChar>) -> Int32

    static let systemClone: Clone = { source, destination in
        clonefile(source, destination, UInt32(CLONE_NOFOLLOW))
    }

    static func stage(
        files: [String],
        from sourceDirectory: URL,
        to destination: URL,
        clone: Clone = systemClone
    ) throws {
        let sourceRoot = sourceDirectory.withUnsafeFileSystemRepresentation { $0.map { String(cString: $0) } } ?? sourceDirectory.path
        let destinationRoot = destination.withUnsafeFileSystemRepresentation { $0.map { String(cString: $0) } } ?? destination.path
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        for file in files {
            guard CodemagicPatchEmbeddedBundle.isSafeRelativePath(file) else {
                throw stagingError("unsafe embedded path")
            }
            let source = Array(sourceRoot.utf8) + [UInt8(ascii: "/")] + Array(file.utf8)
            let target = Array(destinationRoot.utf8) + [UInt8(ascii: "/")] + Array(file.utf8)
            try requireRegularFile(source)
            try makeParentDirectories(of: target, below: destinationRoot.utf8.count)
            try copyFile(source, target, clone: clone)
        }
    }

    private static func requireRegularFile(_ path: [UInt8]) throws {
        var info = stat()
        let result = withCString(path) { lstat($0, &info) }
        guard result == 0, (info.st_mode & S_IFMT) == S_IFREG else {
            throw stagingError("embedded file missing or not a regular file")
        }
    }

    /// `rootLength` bytes of `path` are the staging root, which exists already.
    private static func makeParentDirectories(of path: [UInt8], below rootLength: Int) throws {
        var index = rootLength + 1
        while index < path.count {
            if path[index] == UInt8(ascii: "/") {
                try makeDirectory(Array(path[..<index]))
            }
            index += 1
        }
    }

    private static func makeDirectory(_ path: [UInt8]) throws {
        let error = withCString(path) { mkdir($0, 0o755) == 0 ? 0 : errno }
        if error == 0 {
            return
        }
        var info = stat()
        if error == EEXIST, withCString(path, { lstat($0, &info) }) == 0, (info.st_mode & S_IFMT) == S_IFDIR {
            return
        }
        throw stagingError("mkdir failed", code: error)
    }

    /// `clonefile` fails across volumes and on a file system without clones. Whatever
    /// stopped the clone, the copy reports its own error.
    private static func copyFile(_ source: [UInt8], _ target: [UInt8], clone: Clone) throws {
        let cloned = withCString(source) { src in withCString(target) { dst in clone(src, dst) == 0 } }
        if cloned {
            return
        }
        try copyByReading(source, target)
    }

    private static func copyByReading(_ source: [UInt8], _ target: [UInt8]) throws {
        let input = withCString(source) { open($0, O_RDONLY | O_NOFOLLOW) }
        guard input >= 0 else { throw stagingError("open failed", code: errno) }
        defer { close(input) }
        let output = withCString(target) { open($0, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o644)) }
        guard output >= 0 else { throw stagingError("create failed", code: errno) }
        var outputOpen = true
        defer { if outputOpen { close(output) } }

        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let read = buffer.withUnsafeMutableBytes { Darwin.read(input, $0.baseAddress, $0.count) }
            if read == 0 { break }
            if read < 0 {
                if errno == EINTR { continue }
                throw stagingError("read failed", code: errno)
            }
            try writeAll(buffer, count: read, to: output)
        }
        // A delayed write error (ENOSPC, EIO) can surface only here.
        outputOpen = false
        guard close(output) == 0 else { throw stagingError("write failed", code: errno) }
    }

    private static func writeAll(_ buffer: [UInt8], count: Int, to output: Int32) throws {
        var written = 0
        while written < count {
            let result = buffer.withUnsafeBytes { Darwin.write(output, $0.baseAddress?.advanced(by: written), count - written) }
            if result < 0 {
                if errno == EINTR { continue }
                throw stagingError("write failed", code: errno)
            }
            written += result
        }
    }

    private static func withCString<T>(_ bytes: [UInt8], _ body: (UnsafePointer<CChar>) -> T) -> T {
        body((bytes + [0]).map { CChar(bitPattern: $0) })
    }

    /// `code` is the errno of the system call that failed, or 0 when none did.
    private static func stagingError(_ message: String, code: Int32 = 0) -> NSError {
        let description = "embedded staging: \(message)"
        guard code != 0 else {
            return NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: description])
        }
        return NSError(domain: NSPOSIXErrorDomain, code: Int(code), userInfo: [NSLocalizedDescriptionKey: description])
    }
}
