import Capacitor
import Foundation

extension CodemagicPatchPlugin {
    /// State-only — see `CodemagicPatch.installUpdate`'s own doc comment for why this
    /// must never touch the WebView, for any install mode including `IMMEDIATE`.
    /// Activation happens exclusively in `reloadBundle`, below.
    @objc func installUpdate(_ call: CAPPluginCall) {
        guard let packageHash = call.getString("packageHash"), !packageHash.isEmpty,
              let deploymentKey = call.getString("deploymentKey"), !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("packageHash and deploymentKey are required", "INVALID_ARGUMENT")
            return
        }
        do {
            try implementation.installUpdate(packageHash: packageHash, deploymentKey: deploymentKey)
        } catch let error as CodemagicPatchDownloadSupersededError {
            call.reject("installUpdate failed: \(error.localizedDescription)", "NOT_DOWNLOADED")
            return
        } catch {
            call.reject("installUpdate failed: \(error.localizedDescription)", "INTEGRITY_ERROR")
            return
        }
        call.resolve()
    }

    @objc func confirmPendingUpdate(_ call: CAPPluginCall) {
        do {
            try implementation.confirmPendingUpdate()
        } catch {
            call.reject("confirmPendingUpdate failed: \(error.localizedDescription)", "INTEGRITY_ERROR")
            return
        }
        call.resolve()
    }

    @objc func setPackageDeploymentKey(_ call: CAPPluginCall) {
        guard let packageHash = call.getString("packageHash"), !packageHash.isEmpty,
              let deploymentKey = call.getString("deploymentKey"), !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let label = call.getString("label") else {
            call.reject("packageHash, deploymentKey and label are required", "INVALID_ARGUMENT")
            return
        }
        do {
            try implementation.setPackageDeploymentKey(
                packageHash: packageHash,
                deploymentKey: deploymentKey,
                label: label,
                releaseNotes: call.getString("releaseNotes")
            )
        } catch {
            call.reject("setPackageDeploymentKey failed: \(error.localizedDescription)", "INTEGRITY_ERROR")
            return
        }
        call.resolve()
    }

    @objc func discardPendingUpdate(_ call: CAPPluginCall) {
        guard let packageHash = call.getString("packageHash"), !packageHash.isEmpty else {
            call.reject("packageHash is required", "INVALID_ARGUMENT")
            return
        }
        do {
            try implementation.discardPendingUpdate(packageHash: packageHash)
        } catch {
            call.reject("discardPendingUpdate failed: \(error.localizedDescription)", "INTEGRITY_ERROR")
            return
        }
        call.resolve()
    }

    @objc func stageEmbeddedRevert(_ call: CAPPluginCall) {
        do {
            try implementation.stageEmbeddedRevert()
        } catch {
            call.reject("stageEmbeddedRevert failed: \(error.localizedDescription)", "INTEGRITY_ERROR")
            return
        }
        call.resolve()
    }

    @objc func clearUpdatesForTests(_ call: CAPPluginCall) {
        implementation.clearUpdatesForTests()
        call.resolve()
    }

    /// Activate staged changes only on reload so deferred installs leave the running app
    /// untouched.
    @objc func reloadBundle(_ call: CAPPluginCall) {
        guard let binaryVersion = implementation.binaryVersion() else {
            reloadWebView()
            call.resolve()
            return
        }
        let selection = implementation.resolveBootSelection(binaryVersion: binaryVersion) { packageHash, failedAt in
            self.enqueueCrashRollbackEvent(binaryVersion: binaryVersion, packageHash: packageHash, failedAt: failedAt)
        }
        switch selection {
        case .pending(let hash), .current(let hash):
            applyBootSelection(hash)
        case .embedded:
            applyEmbeddedBootSelection()
        }
        reloadWebView()
        // Whatever was running before this activation (if anything) is no longer
        // protected by `currentRunningPackageHash()` now that `resolveBootSelection`
        // above has moved `bootSelection` on — safe to reclaim it.
        implementation.garbageCollectAfterActivation()
        call.resolve()
    }

    /// `WKWebView` is main-thread-only, and plugin methods run on Capacitor's bridge
    /// queue — so only the reload hops, the same split Capacitor's own
    /// `CAPBridgeViewController.setServerBasePath(path:)` makes (base path on the
    /// calling queue, the WebView load on main). Queued ahead of `call.resolve()`'s own
    /// main-queue delivery to JS, so the reload is still issued first.
    private func reloadWebView() {
        DispatchQueue.main.async { [weak self] in
            self?.bridge?.webView?.reload()
        }
    }

    /// Capacitor silently ignores missing directories. Verify the path before switching.
    func applyBootSelection(_ packageHash: String) {
        guard let contentsDir = implementation.resolveContentsDir(packageHash) else {
            return
        }
        bridge?.setServerBasePath(contentsDir.path)
    }

    /// A live revert needs an explicit switch back to bundled assets.
    func applyEmbeddedBootSelection() {
        guard let embeddedAppLocation else {
            return
        }
        bridge?.setServerBasePath(embeddedAppLocation.path)
    }
}
