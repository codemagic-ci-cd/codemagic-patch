import Foundation

enum CodemagicPatchBootSelection: Equatable {
    case pending(String)
    case current(String)
    case embedded
}

/// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
/// client/ios/CodemagicPatch.swift (Apache-2.0). Both cold boot and reload select a directory
/// because Capacitor serves a web root. See
/// specs/adr/0004-update-application-and-boot-selection.md.
@objc public class CodemagicPatch: NSObject {
    private let storage: CodemagicPatchStorage
    private let embeddedBundle: CodemagicPatchEmbeddedBundle
    private let installer: CodemagicPatchPackageInstaller
    private let maxLaunchAttempts: Int

    private var bootSelection: CodemagicPatchBootSelection?

    init(
        storage: CodemagicPatchStorage,
        embeddedBundle: CodemagicPatchEmbeddedBundle = .app(),
        maxLaunchAttempts: Int = CodemagicPatchFailure.defaultMaxLaunchAttempts
    ) {
        self.storage = storage
        self.embeddedBundle = embeddedBundle
        self.installer = CodemagicPatchPackageInstaller(storage: storage, embeddedBundle: embeddedBundle)
        self.maxLaunchAttempts = maxLaunchAttempts
        super.init()
    }

    @objc override public convenience init() {
        self.init(storage: .inDocumentsDirectory())
    }

    /// Re-read state for in-process activation. Charge a pending package only when its hash
    /// changes.
    func resolveBootSelection(
        binaryVersion: String,
        onCrashRollback: (String, String) -> Void = { _, _ in }
    ) -> CodemagicPatchBootSelection {
        prepareBootState(binaryVersion: binaryVersion, onCrashRollback: onCrashRollback)

        let state = storage.readState()
        let failed = state.failedInstall?.packageHash
        let selection: CodemagicPatchBootSelection
        if let pending = state.pending?.packageHash,
           pending != failed,
           isBootEligible(pending, binaryVersion) {
            selection = .pending(pending)
        } else if let current = state.current?.packageHash, isBootEligible(current, binaryVersion) {
            selection = .current(current)
        } else {
            selection = .embedded
        }

        var previousPendingHash: String?
        if case .pending(let hash)? = bootSelection {
            previousPendingHash = hash
        }
        // Recorded before the charge write is even attempted, not after — see the
        // Android port's identical comment (CodemagicPatch.kt) for why: a swallowed
        // write failure below must not leave the stale previous selection in place,
        // or a later call would double-charge for what is still the same boot of the
        // same package.
        bootSelection = selection

        if case .pending(let hash) = selection, hash != previousPendingHash {
            // Charge once per *boot of this package*, not once per call — see this
            // method's own doc comment for why per-call and per-process are both wrong.
            try? storage.mutateState { $0.chargePendingLaunch(hash) }
        }

        return selection
    }

    /// Evaluate rollback against the first boot snapshot only. Report a rollback after it
    /// commits, never when merely charging an attempt.
    private func prepareBootState(binaryVersion: String, onCrashRollback: (String, String) -> Void) {
        if bootSelection != nil {
            return
        }

        let state = storage.readState()
        let hashes = state.packageHashes
        if hashes.contains(where: { !storage.metadataMatchesBinary(packageHash: $0, binaryVersion: binaryVersion) }) {
            // A new app-store binary invalidates every on-disk pointer: none of them
            // can be trusted to still match this build.
            try? storage.writeState(CodemagicPatchState())
            return
        }

        guard let started = state.pendingStarted else {
            return
        }
        guard let pending = state.pending?.packageHash else {
            try? storage.mutateState { $0.clearPendingLaunchTracking() }
            return
        }
        if started != pending {
            try? storage.mutateState { $0.clearPendingLaunchTracking() }
            return
        }

        // The previous launch booted this package and never confirmed it. That alone
        // does not prove a crash — the OS can reclaim a healthy process first — so
        // spend an attempt and boot it again until the budget runs out.
        // Compared against the count already spent, so a binary that lowers the budget
        // below it rolls back on this very launch.
        if state.pendingLaunchAttempts < maxLaunchAttempts {
            return
        }

        let failedAt = CodemagicPatchUtil.currentIsoTimestamp()
        do {
            try storage.mutateState { state in
                state.failedInstall = CodemagicPatchFailedInstall(
                    packageHash: pending,
                    reason: "crash_rollback",
                    failedAt: failedAt
                )
                state.pending = nil
                state.clearPendingLaunchTracking()
            }
            // Only emit once the rollback is actually durable — a write failure (disk
            // full, before-first-unlock file protection) must leave state.json
            // reporting the same unresolved budget-exhausted pending package, not a
            // rollback that never happened, and must not emit an event for it. The
            // next launch will retry this same mutateState call, not skip it — see
            // the class doc comment's "exactly one event is enqueued per rollback".
            onCrashRollback(pending, failedAt)
        } catch {
            // Fall through silently, matching this function's own degrade-to-embedded
            // contract (see load()'s doc comment) — the budget stays exhausted and
            // this same rollback attempt is retried on the next launch instead.
        }
    }

    private func isBootEligible(_ hash: String, _ binaryVersion: String) -> Bool {
        guard storage.metadataMatchesBinary(packageHash: hash, binaryVersion: binaryVersion) else {
            return false
        }
        return resolveContentsDir(hash) != nil
    }

    /// Nil unless `hash` is a safe hash with a real, non-empty contents directory on
    /// disk.
    func resolveContentsDir(_ hash: String) -> URL? {
        guard CodemagicPatchStorage.isSafePackageHash(hash) else {
            return nil
        }
        let dir = storage.packageContentsDir(hash)
        var isDirectory: ObjCBool = false
        let exists = FileManager.default.fileExists(atPath: dir.path, isDirectory: &isDirectory)
        return exists && isDirectory.boolValue ? dir : nil
    }

    /// Keep the running package alive until the WebView switches roots.
    func currentRunningPackageHash() -> String? {
        switch bootSelection {
        case .pending(let hash), .current(let hash):
            return hash
        default:
            return nil
        }
    }

    /// The embedded hash a check or a patch download uses: nil while an OTA package runs,
    /// so a cold start on a package never reads the file list.
    func usableEmbeddedPackageHash() -> String? {
        currentRunningPackageHash() == nil ? embeddedBundle.pair()?.packageHash : nil
    }

    func getDeviceId() -> String {
        storage.getOrCreateDeviceId()
    }

    func binaryVersion() -> String? {
        guard let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String else {
            return nil
        }
        let trimmed = version.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    public func getBootState(onCrashRollback: (String, String) -> Void = { _, _ in }) -> [String: Any] {
        // Resolve first, *then* read state: resolveBootSelection can itself mutate
        // storage (the crash-loop rollback and the binary-version-mismatch reset both
        // write through `prepareBootState`), so reading state first would report the
        // pre-mutation snapshot instead of what's actually on disk afterward.
        let selection = binaryVersion().map { resolveBootSelection(binaryVersion: $0, onCrashRollback: onCrashRollback) } ?? .embedded
        let state = storage.readState()

        let bootSource: String
        let runningPackageHash: Any
        switch selection {
        case .pending(let hash):
            bootSource = "pending"
            runningPackageHash = hash
        case .current(let hash):
            bootSource = "current"
            runningPackageHash = hash
        case .embedded:
            bootSource = "embedded"
            runningPackageHash = NSNull()
        }

        return [
            "bootSource": bootSource,
            "runningPackageHash": runningPackageHash,
            "confirmedPackageHash": state.current?.packageHash ?? NSNull(),
            "pendingPackageHash": state.pending?.packageHash ?? NSNull(),
            "previousPackageHash": state.previous?.packageHash ?? NSNull(),
            "failedInstall": state.failedInstall.map {
                [
                    "packageHash": $0.packageHash,
                    "reason": $0.reason,
                    "failedAt": $0.failedAt
                ] as [String: Any]
            } ?? NSNull(),
            // Android-only field (ApplicationExitInfo). Always null on iOS — see the
            // doc comment on BootState.androidPreviousProcessExit in src/definitions.ts.
            "androidPreviousProcessExit": NSNull()
        ]
    }

    /// Restore both report timestamps so restarting cannot duplicate Applied or reset the
    /// 24-hour Active window.
    func getPackageMetadata(_ packageHash: String) -> [String: Any]? {
        guard let metadata = storage.packageMetadata(packageHash) else {
            return nil
        }
        return [
            "packageHash": metadata["package_hash"] as? String ?? "",
            "binaryVersion": metadata["binary_version"] as? String ?? "",
            "deploymentKey": metadata["deployment_key"] as? String ?? "",
            "label": metadata["label"] as? String ?? "",
            "isMandatory": metadata["is_mandatory"] as? Bool ?? false,
            "releaseNotes": metadata["release_notes"] ?? NSNull(),
            "installedAt": metadata["installed_at"] as? String ?? "",
            "source": metadata["source"] as? String ?? "",
            "signatureVerified": metadata["signature_verified"] as? Bool ?? false,
            "successReportedAt": metadata["success_reported_at"] ?? NSNull(),
            "lastActiveReportedAt": metadata["last_active_reported_at"] ?? NSNull()
        ]
    }

    /// Staging changes disk state only. The running WebView keeps its current root until
    /// activation.
    func installUpdate(packageHash: String, deploymentKey: String) throws {
        guard let binaryVersion = binaryVersion() else {
            throw NSError(domain: "CodemagicPatch", code: 1, userInfo: [NSLocalizedDescriptionKey: "binary version unavailable"])
        }
        try installer.install(CodemagicPatchPackageInstaller.InstallContext(
            packageHash: packageHash,
            binaryVersion: binaryVersion,
            deploymentKey: deploymentKey,
            runningPackageHash: currentRunningPackageHash()
        ))
    }

    /// The deployment key in the package's `update.json`, or nil when it is missing or blank.
    func packageDeploymentKey(_ packageHash: String) -> String? {
        guard let key = storage.packageMetadata(packageHash)?["deployment_key"] as? String,
              !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }
        return key
    }

    func setPackageDeploymentKey(packageHash: String, deploymentKey: String, label: String, releaseNotes: String?) throws {
        try installer.setPackageDeploymentKey(
            packageHash: packageHash,
            deploymentKey: deploymentKey,
            label: label,
            releaseNotes: releaseNotes
        )
    }

    func discardPendingUpdate(packageHash: String) throws {
        try installer.discardPending(packageHash: packageHash, runningPackageHash: currentRunningPackageHash())
    }

    func confirmPendingUpdate() throws {
        try installer.confirmPending()
        // The confirmed package is still whatever was already rendering — only its
        // state.json bookkeeping changed (pending -> current) — so the cache is
        // updated to match, not reset.
        if case .pending(let hash) = bootSelection {
            bootSelection = .current(hash)
        }
    }

    /// Reverting on disk must not change which bundle the WebView is still using.
    func stageEmbeddedRevert() throws {
        try installer.stageEmbeddedRevert(runningPackageHash: currentRunningPackageHash())
    }

    /// Collect old files only after boot selection reflects the new WebView root.
    func garbageCollectAfterActivation() {
        installer.garbageCollectSupersededPackages(runningPackageHash: currentRunningPackageHash())
    }

    func clearUpdatesForTests() {
        storage.advanceClearGeneration()
        installer.clearForTests()
        bootSelection = nil
    }
}
