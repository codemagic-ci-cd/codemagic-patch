import Foundation

@objc(CodemagicPatch)
public final class CodemagicPatch: NSObject {
  private enum LaunchSelection {
    case pending(String)
    case current(String)
    case embedded
  }

  private static var launchSelection: LaunchSelection?

  static var hasCompletedLaunchSelection: Bool {
    launchSelection != nil
  }

  static var currentLaunchPackageHash: String? {
    switch launchSelection {
    case .pending(let hash), .current(let hash):
      return hash
    case .embedded, .none:
      return nil
    }
  }

  @objc
  public static func bundleURL() -> URL? {
    guard let binaryVersion = currentBinaryVersion() else { return nil }
    return bundleURL(binaryVersion: binaryVersion)
  }

  @objc
  public static func bundleURL(binaryVersion: String) -> URL? {
    guard !binaryVersion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return nil
    }
    return codemagicPatchIoQueueSync {
      selectBundleURL(binaryVersion: binaryVersion)
    }
  }

  private static func selectBundleURL(binaryVersion: String) -> URL? {
    let storage = CodemagicPatchStorage.shared
    // The static path runs from the app delegate, before the module exists,
    // and resolves every envelope value from the bundle and storage alone.
    // CodemagicPatchModule supplies its own resolution for the same values.
    prepareBootState(storage: storage, binaryVersion: binaryVersion) { packageHash, failedAt, packageDeploymentKey in
      writeCrashRollbackEvent(
        storage: storage,
        binaryVersion: binaryVersion,
        deploymentKey: packageDeploymentKey
          ?? Bundle.main.object(forInfoDictionaryKey: "CodemagicPatchDeploymentKey") as? String ?? "",
        deviceId: storage.getOrCreateDeviceId(),
        packageHash: packageHash,
        emittedAt: failedAt
      )
    }

    let state = storage.readState()
    let failed = state.failedInstall?.packageHash
    if let pending = state.pending?.packageHash,
       pending != failed,
       let url = resolveBundle(hash: pending, binaryVersion: binaryVersion) {
      // Repeated reads of the same pending package must not spend another launch attempt.
      var alreadySelected = false
      if case .pending(let selected) = launchSelection, selected == pending {
        alreadySelected = true
      }
      if !alreadySelected {
        try? storage.mutateState { $0.chargePendingLaunch(pending) }
      }
      launchSelection = .pending(pending)
      return url
    }
    if let current = state.current?.packageHash,
       let url = resolveBundle(hash: current, binaryVersion: binaryVersion) {
      launchSelection = .current(current)
      return url
    }
    launchSelection = .embedded
    return nil
  }

  /**
   * Both boot paths must evaluate rollback only once per process. Attribute a rollback to
   * the failed package's deployment key when available.
   */
  internal static func prepareBootState(
    storage: CodemagicPatchStorage,
    binaryVersion: String,
    onCrashRollback: (_ packageHash: String, _ failedAt: String, _ packageDeploymentKey: String?) -> Void
  ) {
    if hasCompletedLaunchSelection {
      return
    }

    let stored = storage.readState()
    let state = codemagicPatchPruneBootState(stored) {
      storage.bootEligibility(packageHash: $0, binaryVersion: binaryVersion)
    }
    if state != stored {
      // The accounting below re-reads state.json, so it must not run on the stale copy.
      guard (try? storage.writeState(state)) != nil else { return }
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

    // The previous launch booted this package and never confirmed it. That
    // alone does not prove a crash — the OS can reclaim a healthy process
    // first — so spend an attempt and boot it again until the budget runs out.
    if state.pendingLaunchAttempts < CodemagicPatchFailure.maxLaunchAttempts() {
      return
    }

    let failedAt = CodemagicPatchUtil.currentIsoTimestamp()
    let packageDeploymentKey = codemagicPatchPackageDeploymentKey(storage.packageMetadata(pending))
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
    } catch {
      return
    }
    onCrashRollback(pending, failedAt, packageDeploymentKey)
  }

  private static func resolveBundle(hash: String, binaryVersion: String) -> URL? {
    let storage = CodemagicPatchStorage.shared
    guard CodemagicPatchStorage.isSafePackageHash(hash),
          storage.metadataMatchesBinary(packageHash: hash, binaryVersion: binaryVersion) else {
      return nil
    }

    let candidate = storage.packageContentsDir(hash).appendingPathComponent("main.jsbundle")
    return FileManager.default.fileExists(atPath: candidate.path) ? candidate : nil
  }

  private static func currentBinaryVersion() -> String? { bundleBinaryVersion() }

  /**
   Writes one crash-rollback `Failed` event to the on-disk queue.

   Every value the envelope cannot derive is passed in, because the two callers
   resolve them from different places — see `prepareBootState`. Failures are
   swallowed: losing the metric is preferable to failing the boot that was
   already rolling a bad package back.
   */
  internal static func writeCrashRollbackEvent(
    storage: CodemagicPatchStorage,
    binaryVersion: String,
    deploymentKey: String,
    deviceId: String,
    packageHash: String,
    emittedAt: String
  ) {
    do {
      let eventId = CodemagicPatchUtil.crashRollbackEventId(
        deviceId: deviceId,
        packageHash: packageHash,
        failedAt: emittedAt
      )
      let event: [String: Any] = [
        "event_id": eventId,
        "event_name": "Failed",
        "emitted_at": emittedAt,
        "device_id": deviceId,
        "deployment_key": deploymentKey,
        "binary_version": binaryVersion,
        "running_package_hash": NSNull(),
        "target_package_hash": packageHash,
        "platform": "ios",
        "attributes": [
          "reason": "install_fail",
          "failure_subtype": "crash_rollback"
        ]
      ]
      try storage.writeJson("events/\(eventId).json", event)
      storage.enforceEventQueueCap()
    } catch {
    }
  }

  /**
   The app's store binary version, straight from the main bundle.

   Shared with `CodemagicPatchModule`, which layers its E2E override on top.
   */
  internal static func bundleBinaryVersion() -> String? {
    guard let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String else {
      return nil
    }
    let trimmed = version.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}
