import Foundation
import Capacitor

@objc(CodemagicPatchPlugin)
public class CodemagicPatchPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CodemagicPatchPlugin"
    public let jsName = "CodemagicPatch"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getBootState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchManifest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDeviceId", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPackageMetadata", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enqueueMetricEvent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "confirmPendingUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPackageDeploymentKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discardPendingUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stageEmbeddedRevert", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearUpdatesForTests", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reloadBundle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "verifyJwtSignature", returnType: CAPPluginReturnPromise)
    ]

    /// The one storage object of the plugin: the implementation, the manifest client, the
    /// downloader and the metrics queue share it, and with it the clear counter that
    /// `clearUpdatesForTests()` advances.
    private let storage = CodemagicPatchStorage.inDocumentsDirectory()
    private let embeddedBundle = CodemagicPatchEmbeddedBundle.app()

    /// Not `private`: `CodemagicPatchPlugin+PackageLifecycle.swift` (a separate file,
    /// purely to stay under SwiftLint's `type_body_length` limit — same reason as
    /// `CodemagicPatchPlugin+NetworkError.swift`/`+Signature.swift`) needs it too.
    /// Replaced once at the top of `load()`, before any use, with an instance carrying
    /// the configured launch-attempt budget.
    private(set) lazy var implementation = CodemagicPatch(storage: storage, embeddedBundle: embeddedBundle)

    /// Cache the startup configuration so transient read failures cannot change settings
    /// mid-session.
    private var config: Result<CodemagicPatchConfig, Error> = .failure(
        CodemagicPatchConfigError(message: "CodemagicPatch not loaded yet")
    )

    /// The one `config` field `CodemagicPatchPlugin+Signature.swift` needs — a small,
    /// derived accessor rather than broadening `config` itself past `private`.
    func resolvedPublicKeyPem() -> String {
        (try? config.get())?.publicKey ?? ""
    }

    private var manifestClient: CodemagicPatchManifestClient?
    private var downloader: CodemagicPatchDownloader?

    /// Capture the original asset path before an OTA selection overwrites it.
    var embeddedAppLocation: URL?

    /// Keep recording metrics even with an invalid configuration. Flushing requires an API
    /// URL.
    private lazy var metricsDelivery = CodemagicPatchMetricsDelivery(queue: CodemagicPatchMetricsQueue(storage: storage))

    /// Apply the selection before the WebView loads its first URL. Fall back to bundled
    /// assets on errors so a broken update cannot block startup. See
    /// specs/adr/0004-update-application-and-boot-selection.md.
    override public func load() {
        // See embeddedAppLocation's own doc comment — must run before anything below
        // could ever call setServerBasePath(), which is why it's the very first thing
        // this method does.
        embeddedAppLocation = bridge?.config.appLocation

        implementation = CodemagicPatch(
            storage: storage,
            embeddedBundle: embeddedBundle,
            maxLaunchAttempts: CodemagicPatchConfigResolver.resolveMaxLaunchAttempts(pluginConfig: getConfig())
        )

        // Config resolution is independent of boot selection below: a misconfigured
        // deploymentKey/apiUrl must not stop a previously-installed package from
        // booting — it only ever blocks the *network* methods (fetchManifest,
        // downloadUpdate) that actually need it.
        config = Result(catching: { try CodemagicPatchConfigResolver.resolve(pluginConfig: self.getConfig()) })
        if case .success(let resolved) = config {
            manifestClient = CodemagicPatchManifestClient(config: resolved, storage: storage)
            downloader = CodemagicPatchDownloader(storage: storage, embeddedBundle: embeddedBundle)
        }
        if case .failure(let error) = config {
            CAPLog.print("⚡️ ❌ CodemagicPatch configuration is invalid:", error.localizedDescription)
        }

        metricsDelivery.observeForegroundEntry { try? self.config.get().apiUrl }
        observeAppStateChanges()

        guard let binaryVersion = implementation.binaryVersion() else {
            return
        }
        let selection = implementation.resolveBootSelection(binaryVersion: binaryVersion) { packageHash, failedAt in
            self.enqueueCrashRollbackEvent(binaryVersion: binaryVersion, packageHash: packageHash, failedAt: failedAt)
        }
        switch selection {
        case .pending(let hash), .current(let hash):
            applyBootSelection(hash)
        case .embedded:
            // Leave Capacitor's own bundled-asset default in place.
            break
        }
    }

    /// Rollback can happen before JavaScript starts, so native owns this event.
    func enqueueCrashRollbackEvent(binaryVersion: String, packageHash: String, failedAt: String) {
        let envelope = CodemagicPatchCrashRollbackEvent.envelope(
            binaryVersion: binaryVersion,
            deviceId: implementation.getDeviceId(),
            deploymentKey: implementation.packageDeploymentKey(packageHash) ?? (try? config.get())?.deploymentKey ?? "",
            packageHash: packageHash,
            failedAt: failedAt
        )
        if let envelope {
            metricsDelivery.enqueue(envelope)
        }
    }

    private func rejectUnimplemented(_ call: CAPPluginCall, method: String, phase: Int) {
        call.reject(
            "CodemagicPatch.\(method)() is not implemented yet (planned for Phase \(phase); " +
                "see specs/IMPLEMENTATION-PLAN.md).",
            "UNIMPLEMENTED"
        )
    }

    @objc func getBootState(_ call: CAPPluginCall) {
        // A crash rollback can, in principle, first resolve here rather than in
        // load() — resolveBootSelection() only memoizes *after* binaryVersion() is
        // known, and load() bails out before that if binaryVersion() is briefly
        // unavailable. Passing the same callback here, not just in load(), is what
        // keeps that edge case from silently dropping the one Failed event a genuine
        // rollback must emit.
        let bootState = implementation.getBootState { packageHash, failedAt in
            self.enqueueCrashRollbackEvent(
                binaryVersion: self.implementation.binaryVersion() ?? "",
                packageHash: packageHash,
                failedAt: failedAt
            )
        }
        call.resolve(bootState)
    }

    @objc func fetchManifest(_ call: CAPPluginCall) {
        guard case .success(let cfg) = config else {
            if case .failure(let error) = config {
                call.reject("CodemagicPatch configuration is invalid: \(error.localizedDescription)", "CONFIGURATION_INVALID")
            }
            return
        }

        let deploymentKey = call.getString("deploymentKey").flatMap {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0
        } ?? cfg.deploymentKey
        let binaryVersion = implementation.binaryVersion()
        let runningHash = implementation.currentRunningPackageHash()
        let embeddedHash = implementation.usableEmbeddedPackageHash()

        let context: [String: Any] = [
            "deploymentKey": deploymentKey,
            "binaryVersion": binaryVersion ?? NSNull(),
            "buildTime": CodemagicPatchBuildRecord.buildTime.map { NSNumber(value: $0) } ?? NSNull(),
            "runningPackageHash": runningHash ?? NSNull(),
            "embeddedPackageHash": embeddedHash ?? NSNull(),
            // Blank, not the hydrated device id: a missing binary version means no
            // fetch happens below, and applyNativeManifestContext() (src/protocol/
            // checkForUpdate.ts) deliberately never lets an empty native deviceId
            // clobber whatever ensureHydrated() already hydrated from a real
            // getDeviceId() call earlier in this same round.
            "deviceId": binaryVersion == nil ? "" : implementation.getDeviceId(),
            "publicKeyConfigured": cfg.publicKey != nil
        ]

        guard let binaryVersion = binaryVersion else {
            call.resolve([
                "status": "not-found",
                "source": "binary-version",
                "manifestJson": NSNull(),
                "metaJson": NSNull(),
                "context": context
            ])
            return
        }

        guard let manifestClient = manifestClient else {
            call.reject("CodemagicPatch configuration is invalid", "CONFIGURATION_INVALID")
            return
        }

        do {
            let result = try manifestClient.fetchManifest(binaryVersion: binaryVersion, runningPackageHash: runningHash,
                                                          embeddedPackageHash: embeddedHash, deploymentKey: deploymentKey)
            call.resolve([
                "status": result.status,
                "source": result.source,
                "manifestJson": result.manifestJson ?? NSNull(),
                "metaJson": result.metaJson ?? NSNull(),
                "context": context
            ])
        } catch {
            // JS needs the resolved key to attribute failures even when no manifest request
            // has succeeded.
            rejectNetworkError(call, method: "fetchManifest", error: error,
                               context: ["deployment_key": deploymentKey, "binary_version": binaryVersion])
        }
    }

    @objc func getDeviceId(_ call: CAPPluginCall) {
        call.resolve(["deviceId": implementation.getDeviceId()])
    }

    @objc func getPackageMetadata(_ call: CAPPluginCall) {
        guard let packageHash = call.getString("packageHash"), !packageHash.isEmpty else {
            call.reject("packageHash is required", "INVALID_ARGUMENT")
            return
        }
        call.resolve(["metadata": implementation.getPackageMetadata(packageHash) ?? NSNull()])
    }

    @objc func enqueueMetricEvent(_ call: CAPPluginCall) {
        // A malformed metric must never reject the bridge call or interrupt an update.
        if let eventJson = call.getString("eventJson"), !eventJson.isEmpty {
            metricsDelivery.enqueue(eventJson)
        }
        call.resolve()
    }

    @objc func downloadUpdate(_ call: CAPPluginCall) {
        guard let packageHash = call.getString("packageHash"), !packageHash.isEmpty,
              let artifactType = call.getString("artifactType"), !artifactType.isEmpty,
              let urlString = call.getString("url"), !urlString.isEmpty,
              let deploymentKey = call.getString("deploymentKey"), !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("packageHash, artifactType, url and deploymentKey are required", "INVALID_ARGUMENT")
            return
        }
        if case .failure(let error) = config {
            call.reject("CodemagicPatch configuration is invalid: \(error.localizedDescription)", "CONFIGURATION_INVALID")
            return
        }
        guard let downloader = downloader else {
            call.reject("CodemagicPatch configuration is invalid", "CONFIGURATION_INVALID")
            return
        }

        let metadata = call.getObject("metadata") ?? [:]
        let expectedBytes = call.getInt("expectedBytes").map { Int64($0) }
        let runningHash = implementation.currentRunningPackageHash()
        let basePackageHash = artifactType == "patch" ? runningHash ?? implementation.usableEmbeddedPackageHash() : nil

        do {
            try downloader.download(
                CodemagicPatchDownloader.Request(
                    packageHash: packageHash,
                    artifactType: artifactType,
                    url: urlString,
                    expectedBytes: expectedBytes,
                    deploymentKey: deploymentKey,
                    label: metadata["label"] as? String ?? packageHash,
                    isMandatory: metadata["isMandatory"] as? Bool ?? false,
                    releaseNotes: metadata["releaseNotes"] as? String,
                    signatureVerified: metadata["signatureVerified"] as? Bool ?? false,
                    releasedAt: CodemagicPatchUtil.positiveMillis(metadata["releasedAt"]),
                    basePackageHash: basePackageHash,
                    runningPackageHash: runningHash
                ),
                onProgress: { [weak self] receivedBytes in
                    self?.emitDownloadProgress(
                        packageHash: packageHash,
                        artifactType: artifactType,
                        expectedBytes: expectedBytes,
                        receivedBytes: receivedBytes
                    )
                }
            )
        } catch {
            rejectNetworkError(call, method: "downloadUpdate", error: error)
            return
        }
        call.resolve()
    }

    /// Matches `NativeDownloadProgressEvent` (src/protocol/downloadUpdate.ts) exactly.
    private func emitDownloadProgress(packageHash: String, artifactType: String, expectedBytes: Int64?, receivedBytes: Int64) {
        notifyListeners("CodemagicPatchDownloadProgress", data: [
            "packageHash": packageHash,
            "artifactType": artifactType,
            "receivedBytes": max(receivedBytes, 0),
            "totalBytes": max(expectedBytes ?? 0, 0)
        ])
    }

    // installUpdate, confirmPendingUpdate, stageEmbeddedRevert, clearUpdatesForTests
    // and reloadBundle live in CodemagicPatchPlugin+PackageLifecycle.swift — see
    // `implementation`'s own doc comment for why.
}
