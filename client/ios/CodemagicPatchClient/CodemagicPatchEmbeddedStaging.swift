import Darwin
import Foundation

/// Copies the embedded files a build record lists, the old tree of a patch from the
/// embedded bundle. Names go to POSIX calls as the record's UTF-8 bytes, since
/// `FileManager` and `URL` would write a non-ASCII name decomposed.
enum CodemagicPatchEmbeddedStaging {
  static func stage(_ files: [String], from source: URL, to destination: URL) throws {
    let sourceRoot = try fileSystemPath(source)
    let destinationRoot = try fileSystemPath(destination)
    try makeDirectory(try fileSystemPath(destination.deletingLastPathComponent()))
    try makeDirectory(destinationRoot)

    var madeDirectories = Set<[UInt8]>()
    for file in files {
      let relative = Array(file.utf8)
      let segments = relative.split(separator: slash, omittingEmptySubsequences: false)
      var directory = destinationRoot
      for segment in segments.dropLast() {
        directory += [slash] + segment
        if madeDirectories.insert(directory).inserted {
          try makeDirectory(directory)
        }
      }
      try copyRegularFile(from: sourceRoot + [slash] + relative, to: destinationRoot + [slash] + relative)
    }
  }

  private static let slash = UInt8(ascii: "/")
  private static let copyBufferSize = 64 * 1024

  private static func copyRegularFile(from source: [UInt8], to destination: [UInt8]) throws {
    let sourcePath = cPath(source)
    let destinationPath = cPath(destination)
    // Not followed: a symbolic link in the app is not a file the record lists.
    var info = stat()
    guard lstat(sourcePath, &info) == 0 else {
      throw failure("embedded file missing")
    }
    guard info.st_mode & S_IFMT == S_IFREG else {
      throw failure("embedded file is not a regular file")
    }
    if clonefile(sourcePath, destinationPath, UInt32(CLONE_NOFOLLOW)) == 0 {
      return
    }
    // Clones need one APFS volume; whatever stopped the clone, the copy reports its own error.
    try copyBytes(from: sourcePath, to: destinationPath)
  }

  private static func copyBytes(from sourcePath: [CChar], to destinationPath: [CChar]) throws {
    let input = open(sourcePath, O_RDONLY | O_NOFOLLOW)
    guard input >= 0 else {
      throw failure("embedded file open failed", code: errno)
    }
    defer { _ = close(input) }
    let output = open(destinationPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o644))
    guard output >= 0 else {
      throw failure("embedded file create failed", code: errno)
    }
    var outputOpen = true
    defer { if outputOpen { _ = close(output) } }

    var buffer = [UInt8](repeating: 0, count: copyBufferSize)
    while true {
      let count = buffer.withUnsafeMutableBytes { read(input, $0.baseAddress, copyBufferSize) }
      if count == 0 { break }
      if count < 0 {
        if errno == EINTR { continue }
        throw failure("embedded file read failed", code: errno)
      }
      var written = 0
      while written < count {
        let result = buffer.withUnsafeBytes { write(output, $0.baseAddress! + written, count - written) }
        if result < 0 {
          if errno == EINTR { continue }
          throw failure("embedded file write failed", code: errno)
        }
        written += result
      }
    }
    outputOpen = false
    guard close(output) == 0 else {
      throw failure("embedded file write failed", code: errno)
    }
  }

  private static func makeDirectory(_ path: [UInt8]) throws {
    let directoryPath = cPath(path)
    if mkdir(directoryPath, mode_t(0o755)) == 0 {
      return
    }
    let mkdirError = errno
    var info = stat()
    if mkdirError == EEXIST, lstat(directoryPath, &info) == 0, info.st_mode & S_IFMT == S_IFDIR {
      return
    }
    throw failure("embedded staging directory failed", code: mkdirError)
  }

  private static func fileSystemPath(_ url: URL) throws -> [UInt8] {
    let bytes: [UInt8]? = url.withUnsafeFileSystemRepresentation { pointer in
      pointer.map { Array(UnsafeBufferPointer(start: $0, count: strlen($0))).map { UInt8(bitPattern: $0) } }
    }
    guard let bytes = bytes, !bytes.isEmpty else {
      throw failure("embedded staging path unavailable")
    }
    return bytes.last == slash && bytes.count > 1 ? Array(bytes.dropLast()) : bytes
  }

  private static func cPath(_ bytes: [UInt8]) -> [CChar] {
    bytes.map { CChar(bitPattern: $0) } + [0]
  }

  private static func failure(_ message: String, code: Int32 = 0) -> NSError {
    NSError(
      domain: "CodemagicPatch",
      code: 2,
      userInfo: [NSLocalizedDescriptionKey: code == 0 ? message : "\(message) (errno \(code))"]
    )
  }
}
