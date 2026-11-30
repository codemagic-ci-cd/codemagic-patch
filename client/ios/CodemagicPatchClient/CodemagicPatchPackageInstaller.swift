import Foundation
// Under Swift Package Manager the Objective-C bridge (CodemagicPatchHashing,
// CodemagicPatchBundleOps) is its own target and has to be imported. Under
// CocoaPods it is part of this module and reaches Swift through the pod's umbrella
// header, so there is nothing to import. Xcode defines SWIFT_PACKAGE only for
// package targets.
#if SWIFT_PACKAGE
import CodemagicPatchObjCBridge
#endif

/// The download record does not name the install's key: a later download of the hash under
/// another key replaced it, or an SDK that recorded no key wrote it. Download again.
struct CodemagicPatchDownloadSupersededError: LocalizedError {
  let errorDescription: String?
}

final class CodemagicPatchPackageInstaller {
  struct InstallContext {
    let packageHash: String
    let binaryVersion: String
    let deploymentKey: String
    let runningPackageHash: String?
    /// Where the embedded files the build record lists are read from.
    let embeddedFilesDirectory: URL
  }

  private let storage: CodemagicPatchStorage

  init(storage: CodemagicPatchStorage) {
    self.storage = storage
  }

  func install(_ context: InstallContext) throws {
    guard CodemagicPatchStorage.isSafePackageHash(context.packageHash),
          let record = storage.readJson("downloads/\(context.packageHash)/download.json") else {
      throw makeError("download record missing")
    }
    let metadata = record["metadata"] as? [String: Any] ?? [:]
    guard record["package_hash"] as? String == context.packageHash else {
      throw makeError("download record package hash mismatch")
    }
    guard let recordKey = record["deployment_key"] as? String,
          !recordKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw CodemagicPatchDownloadSupersededError(errorDescription: "download record names no deployment key")
    }
    guard recordKey == context.deploymentKey else {
      throw CodemagicPatchDownloadSupersededError(errorDescription: "download record belongs to another deployment key")
    }
    guard let artifactType = record["artifact_type"] as? String,
          artifactType == "patch" || artifactType == "full_bundle" else {
      throw makeError("download record artifact type is invalid")
    }
    let expectedPayload = artifactType == "patch" ? "payload.patch.zst" : "payload.tar.zst"
    guard record["payload"] as? String == expectedPayload else {
      throw makeError("download payload path is invalid")
    }

    let tmpRoot = storage.url("tmp/\(context.packageHash)")
    let tmpContents = tmpRoot.appendingPathComponent("contents", isDirectory: true)
    try? FileManager.default.removeItem(at: tmpRoot)
    defer { try? FileManager.default.removeItem(at: tmpRoot) }
    try FileManager.default.createDirectory(at: tmpRoot, withIntermediateDirectories: true)

    let payload = storage.url("downloads/\(context.packageHash)/\(expectedPayload)")
    guard FileManager.default.fileExists(atPath: payload.path) else {
      throw makeError("download payload missing")
    }
    if artifactType == "patch" {
      let baseDir = try patchBaseDirectory(record["base_package_hash"] as? String, context: context, tmpRoot: tmpRoot)
      try runArtifactOperation("patch application failed") {
        CodemagicPatchBundleOps.applyDirectoryPatch(
          withBaseDir: baseDir.path,
          patchPath: payload.path,
          outDir: tmpContents.path
        )
      }
    } else {
      try runArtifactOperation("bundle extraction failed") {
        CodemagicPatchBundleOps.extractBundle(payload.path, toOutDir: tmpContents.path)
      }
    }

    try runArtifactOperation("unsafe package contents") {
      CodemagicPatchBundleOps.validateContentsTree(tmpContents.path)
    }

    guard CodemagicPatchHashing.packageHash(atPath: tmpContents.path) == context.packageHash else {
      throw makeError("package hash mismatch")
    }

    let packageRoot = storage.url("packages/\(context.packageHash)")
    try promotePackageContents(hash: context.packageHash, tmpContents: tmpContents, packageRoot: packageRoot)

    var updateJson: [String: Any] = [
      "package_hash": context.packageHash,
      "binary_version": context.binaryVersion,
      "deployment_key": context.deploymentKey,
      "label": metadata["label"] as? String ?? context.packageHash,
      "is_mandatory": metadata["isMandatory"] as? Bool ?? false,
      "release_notes": metadata["releaseNotes"] ?? NSNull(),
      "installed_at": CodemagicPatchUtil.currentIsoTimestamp(),
      "source": artifactType,
      "signature_verified": metadata["signatureVerified"] as? Bool ?? false
    ]
    if let releasedAt = CodemagicPatchUtil.positiveMillis(metadata["releasedAt"]) {
      updateJson["released_at_ms"] = NSNumber(value: releasedAt)
    }
    if let buildTime = CodemagicPatchBuildRecord.buildTime {
      updateJson["installed_by_build_time_ms"] = NSNumber(value: buildTime)
    }
    try storage.writeJson("packages/\(context.packageHash)/update.json", updateJson)
    let current = storage.readState().current?.packageHash
    try storage.mutateState { state in
      if let current = current, current != context.packageHash {
        state.previous = CodemagicPatchPackagePointer(packageHash: current)
      }
      state.pending = CodemagicPatchPackagePointer(packageHash: context.packageHash)
      state.clearPendingLaunchTracking()
    }
  }

  func confirmPending() throws {
    try storage.mutateState { state in
      if let pending = state.pending?.packageHash {
        state.current = CodemagicPatchPackagePointer(packageHash: pending)
        state.pending = nil
        state.clearPendingLaunchTracking()
      }
    }
  }

  func stageEmbeddedRevert() {
    try? storage.mutateState { state in
      state.current = nil
      state.previous = nil
      state.pending = nil
      state.clearPendingLaunchTracking()
    }
  }

  func clearForTests() {
    storage.advanceClearGeneration()
    ["packages", "downloads", "tmp", "state"].forEach {
      storage.removeRelative($0)
    }
  }

  private func promotePackageContents(
    hash: String,
    tmpContents: URL,
    packageRoot: URL
  ) throws {
    let contents = packageRoot.appendingPathComponent("contents", isDirectory: true)
    try FileManager.default.createDirectory(at: packageRoot, withIntermediateDirectories: true)

    var isDirectory: ObjCBool = false
    if FileManager.default.fileExists(atPath: contents.path, isDirectory: &isDirectory) {
      let existingValid = isDirectory.boolValue &&
        CodemagicPatchBundleOps.validateContentsTree(contents.path) &&
        CodemagicPatchHashing.packageHash(atPath: contents.path) == hash
      guard existingValid else {
        throw makeError("existing package contents are invalid")
      }
      return
    }

    storage.fsyncTree(tmpContents)
    try FileManager.default.moveItem(at: tmpContents, to: contents)
    storage.fsyncDirectory(packageRoot)
  }

  /// The old tree of a patch: the running package, or with none running a staged
  /// copy of the embedded files when the recorded base is the embedded hash.
  private func patchBaseDirectory(_ base: String?, context: InstallContext, tmpRoot: URL) throws -> URL {
    guard let base = base else {
      throw makeError("patch base package missing")
    }
    if let running = context.runningPackageHash {
      guard base == running,
            storage.metadataMatchesBinary(packageHash: base, binaryVersion: context.binaryVersion),
            FileManager.default.fileExists(atPath: storage.packageContentsDir(base).path) else {
        throw makeError("patch base package missing")
      }
      return storage.packageContentsDir(base)
    }
    guard let pair = CodemagicPatchBuildRecord.embeddedPair, pair.packageHash == base else {
      throw makeError("patch base package missing")
    }
    let staged = tmpRoot.appendingPathComponent("embedded/contents", isDirectory: true)
    try CodemagicPatchEmbeddedStaging.stage(pair.files, from: context.embeddedFilesDirectory, to: staged)
    return staged
  }

  private func runArtifactOperation(_ message: String, _ operation: () -> Bool) throws {
    if !operation() {
      throw makeError(message)
    }
  }

  private func makeError(_ message: String) -> NSError {
    NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
  }
}
