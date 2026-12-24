// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/ios/CodemagicPatchPackageInstaller.swift (Apache-2.0). Release timestamps from
// client/ios/CodemagicPatchClient/CodemagicPatchPackageInstaller.swift at
// a91334717c3e925095746946c6ce768bf36bb34a.
import Foundation
// SwiftPM builds the Objective-C bridge as a separate module.
#if canImport(CodemagicPatchObjCBridge)
import CodemagicPatchObjCBridge
#endif

/// The download record names another key: a later download of the same hash replaced it.
struct CodemagicPatchDownloadSupersededError: LocalizedError {
    var errorDescription: String? { "download record belongs to another deployment key" }
}

final class CodemagicPatchPackageInstaller {
    struct InstallContext {
        let packageHash: String
        let binaryVersion: String
        let deploymentKey: String
        let runningPackageHash: String?
    }

    private let storage: CodemagicPatchStorage
    private let embeddedBundle: CodemagicPatchEmbeddedBundle

    init(storage: CodemagicPatchStorage, embeddedBundle: CodemagicPatchEmbeddedBundle) {
        self.storage = storage
        self.embeddedBundle = embeddedBundle
    }

    /// Fields read from `downloads/{hash}/download.json`, validated once by
    /// `loadDownloadRecord` and threaded through the rest of `install()`.
    private struct DownloadRecord {
        let metadata: [String: Any]
        let deploymentKey: String
        let artifactType: String
        let expectedPayload: String
        let basePackageHash: String?
    }

    func install(_ context: InstallContext) throws {
        let record = try loadDownloadRecord(packageHash: context.packageHash)
        guard !context.deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw makeError("deploymentKey is required")
        }
        guard record.deploymentKey == context.deploymentKey else {
            throw CodemagicPatchDownloadSupersededError()
        }
        // Also after a throw: a failed patch would otherwise leave the staged embedded tree.
        defer { try? FileManager.default.removeItem(at: storage.url("tmp/\(context.packageHash)")) }
        let tmpContents = try materializeContents(context: context, record: record)

        guard CodemagicPatchHashing.packageHash(atPath: tmpContents.path) == context.packageHash else {
            try? FileManager.default.removeItem(at: tmpContents.deletingLastPathComponent())
            throw makeError("package hash mismatch")
        }

        try finalizeInstall(context: context, record: record, tmpContents: tmpContents)
    }

    private func loadDownloadRecord(packageHash: String) throws -> DownloadRecord {
        guard CodemagicPatchStorage.isSafePackageHash(packageHash),
              let record = storage.readJson("downloads/\(packageHash)/download.json") else {
            throw makeError("download record missing")
        }
        guard record["package_hash"] as? String == packageHash else {
            throw makeError("download record package hash mismatch")
        }
        guard let deploymentKey = record["deployment_key"] as? String, !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw makeError("download record deployment key is missing")
        }
        guard let artifactType = record["artifact_type"] as? String,
              artifactType == "patch" || artifactType == "full_bundle" else {
            throw makeError("download record artifact type is invalid")
        }
        let expectedPayload = artifactType == "patch" ? "payload.patch.zst" : "payload.tar.zst"
        guard record["payload"] as? String == expectedPayload else {
            throw makeError("download payload path is invalid")
        }
        return DownloadRecord(
            metadata: record["metadata"] as? [String: Any] ?? [:],
            deploymentKey: deploymentKey,
            artifactType: artifactType,
            expectedPayload: expectedPayload,
            basePackageHash: record["base_package_hash"] as? String
        )
    }

    /// Extracts (or patches) the download payload into a fresh `tmp/{hash}/contents`
    /// directory and validates its tree — everything up to, but not including, the
    /// package-hash check and the on-disk promotion `install()` does afterward.
    private func materializeContents(context: InstallContext, record: DownloadRecord) throws -> URL {
        let tmpRoot = storage.url("tmp/\(context.packageHash)")
        let tmpContents = tmpRoot.appendingPathComponent("contents", isDirectory: true)
        try? FileManager.default.removeItem(at: tmpRoot)
        try FileManager.default.createDirectory(at: tmpRoot, withIntermediateDirectories: true)

        let payload = storage.url("downloads/\(context.packageHash)/\(record.expectedPayload)")
        guard FileManager.default.fileExists(atPath: payload.path) else {
            throw makeError("download payload missing")
        }
        if record.artifactType == "patch" {
            let baseDir = try patchBaseDirectory(context: context, record: record, tmpRoot: tmpRoot)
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

        // Remove the temporary tree after validation fails so the next attempt starts clean.
        do {
            try runArtifactOperation("unsafe package contents") {
                CodemagicPatchBundleOps.validateContentsTree(tmpContents.path)
            }
        } catch {
            try? FileManager.default.removeItem(at: tmpRoot)
            throw error
        }
        return tmpContents
    }

    /// The running package's contents, or, while the embedded bundle runs, a copy of the
    /// files its build record lists, staged under `tmp/{hash}/embedded/contents`.
    private func patchBaseDirectory(context: InstallContext, record: DownloadRecord, tmpRoot: URL) throws -> URL {
        guard let base = record.basePackageHash else {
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
        guard let pair = embeddedBundle.pair(), pair.packageHash == base,
              let sourceDirectory = embeddedBundle.sourceDirectory else {
            throw makeError("patch base package missing")
        }
        let staged = tmpRoot.appendingPathComponent("embedded/contents", isDirectory: true)
        try CodemagicPatchEmbeddedStaging.stage(files: pair.files, from: sourceDirectory, to: staged)
        return staged
    }

    /// Promotes the validated `tmp/{hash}/contents` into `packages/{hash}/`, writes
    /// `update.json`, and updates `state.json`'s current/previous/pending pointers.
    private func finalizeInstall(context: InstallContext, record: DownloadRecord, tmpContents: URL) throws {
        let packageRoot = storage.url("packages/\(context.packageHash)")
        try promotePackageContents(hash: context.packageHash, tmpContents: tmpContents, packageRoot: packageRoot)
        try? FileManager.default.removeItem(at: tmpContents.deletingLastPathComponent())

        var updateJson: [String: Any] = [
            "package_hash": context.packageHash,
            "binary_version": context.binaryVersion,
            "deployment_key": record.deploymentKey,
            "label": record.metadata["label"] as? String ?? context.packageHash,
            "is_mandatory": record.metadata["isMandatory"] as? Bool ?? false,
            "release_notes": record.metadata["releaseNotes"] ?? NSNull(),
            "installed_at": CodemagicPatchUtil.currentIsoTimestamp(),
            "source": record.artifactType,
            "signature_verified": record.metadata["signatureVerified"] as? Bool ?? false
        ]
        if let releasedAt = CodemagicPatchUtil.positiveMillis(record.metadata["releasedAt"]) {
            updateJson["released_at_ms"] = NSNumber(value: releasedAt)
        }
        try storage.writeJson("packages/\(context.packageHash)/update.json", updateJson)
        let current = storage.readState().current?.packageHash
        try storage.mutateState { state in
            if let current = current, current != context.packageHash {
                state.previous = CodemagicPatchPackagePointer(packageHash: current)
            }
            state.pending = CodemagicPatchPackagePointer(packageHash: context.packageHash)
            state.clearPendingLaunchTracking()
            // A new install supersedes the previous rollback record.
            state.failedInstall = nil
        }
        // Repeated installs can orphan older packages. Protect the running package when
        // activation is deferred and the WebView still needs it.
        garbageCollectSupersededPackages(runningPackageHash: context.runningPackageHash)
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

    /// Moves an installed package to the deployment whose manifest now names it, with the
    /// label and notes that deployment gives it, so its metrics go there: `Active` is due
    /// again under the new key.
    func setPackageDeploymentKey(packageHash: String, deploymentKey: String, label: String, releaseNotes: String?) throws {
        let path = "packages/\(packageHash)/update.json"
        guard var metadata = storage.packageMetadata(packageHash), metadata["package_hash"] as? String == packageHash else {
            throw makeError("package metadata missing")
        }
        metadata["deployment_key"] = deploymentKey
        metadata["label"] = label
        metadata["release_notes"] = releaseNotes ?? NSNull()
        metadata.removeValue(forKey: "last_active_reported_at")
        try storage.writeJson(path, metadata)
    }

    /// Drops `pending` (and its launch counters) when it is still `packageHash`, then
    /// reclaims the package unless it is the one running.
    func discardPending(packageHash: String, runningPackageHash: String?) throws {
        var discarded = false
        try storage.mutateState { state in
            discarded = state.discardPending(packageHash)
        }
        if discarded {
            garbageCollectSupersededPackages(runningPackageHash: runningPackageHash)
        }
    }

    /// Capture the running hash before clearing pointers so collection preserves the live
    /// WebView.
    func stageEmbeddedRevert(runningPackageHash: String?) throws {
        try storage.mutateState { state in
            state.current = nil
            state.previous = nil
            state.pending = nil
            state.clearPendingLaunchTracking()
        }
        // Every installed package other than the one still running is orphaned by a
        // revert to embedded.
        garbageCollectSupersededPackages(runningPackageHash: runningPackageHash)
    }

    /// Retain rollback and pending packages as well as the WebView's active files, which may
    /// outlive their state pointers.
    func garbageCollectSupersededPackages(runningPackageHash: String?) {
        var reachable = Set(storage.readState().packageHashes)
        if let runningPackageHash {
            reachable.insert(runningPackageHash)
        }
        let packagesDir = storage.url("packages")
        let entries = (try? FileManager.default.contentsOfDirectory(
            at: packagesDir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )) ?? []
        for entry in entries {
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: entry.path, isDirectory: &isDirectory),
                  isDirectory.boolValue,
                  !reachable.contains(entry.lastPathComponent) else {
                continue
            }
            try? FileManager.default.removeItem(at: entry)
        }
    }

    func clearForTests() {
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

    private func runArtifactOperation(_ message: String, _ operation: () -> Bool) throws {
        if !operation() {
            throw makeError(message)
        }
    }

    private func makeError(_ message: String) -> NSError {
        NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
