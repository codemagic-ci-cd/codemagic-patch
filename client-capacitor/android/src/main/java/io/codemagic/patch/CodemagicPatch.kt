package io.codemagic.patch

import android.content.Context
import java.io.File

internal sealed class CodemagicPatchBootSelection {
    data class Pending(
        val packageHash: String,
    ) : CodemagicPatchBootSelection()

    data class Current(
        val packageHash: String,
    ) : CodemagicPatchBootSelection()

    object Embedded : CodemagicPatchBootSelection()
}

/**
 * Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
 * client/android/src/main/java/io/codemagic/patch/CodemagicPatch.kt (Apache-2.0). Both cold
 * boot and reload select a directory because Capacitor serves a web root. See
 * specs/adr/0004-update-application-and-boot-selection.md.
 */
internal class CodemagicPatch(
    private val context: Context,
    private val storage: CodemagicPatchStorage = CodemagicPatchStorage(context),
    private val maxLaunchAttempts: Int = CodemagicPatchFailure.DEFAULT_MAX_LAUNCH_ATTEMPTS,
    private val embeddedBundle: CodemagicPatchEmbeddedBundle = CodemagicPatchEmbeddedBundle.fromAssets(context),
) {
    private val installer = CodemagicPatchPackageInstaller(storage, embeddedBundle)

    private var bootSelection: CodemagicPatchBootSelection? = null
    private var cachedPreviousProcessExit: String? = null
    private var previousProcessExitCached = false

    /**
     * Re-read state for in-process activation. Charge a pending package only when its hash
     * changes.
     */
    fun resolveBootSelection(
        binaryVersion: String,
        onCrashRollback: (packageHash: String, failedAt: String) -> Unit = { _, _ -> },
    ): CodemagicPatchBootSelection {
        prepareBootState(binaryVersion, onCrashRollback)

        val state = storage.readState()
        val failed = state.failedInstall?.packageHash
        val pending = state.pending?.packageHash
        val selection: CodemagicPatchBootSelection =
            if (pending != null && pending != failed && isBootEligible(pending, binaryVersion)) {
                CodemagicPatchBootSelection.Pending(pending)
            } else {
                val current = state.current?.packageHash
                if (current != null && isBootEligible(current, binaryVersion)) {
                    CodemagicPatchBootSelection.Current(current)
                } else {
                    CodemagicPatchBootSelection.Embedded
                }
            }

        val previousPendingHash = (bootSelection as? CodemagicPatchBootSelection.Pending)?.packageHash
        // Remember the selection before writing so a failed write cannot charge the same
        // launch twice.
        bootSelection = selection

        if (selection is CodemagicPatchBootSelection.Pending && selection.packageHash != previousPendingHash) {
            try {
                storage.mutateState { it.chargePendingLaunch(selection.packageHash) }
            } catch (_: Exception) {
                // Fall through silently — see above.
            }
        }

        return selection
    }

    /**
     * Evaluate rollback against the first boot snapshot only. Report a rollback after it
     * commits, never when merely charging an attempt.
     */
    private fun prepareBootState(
        binaryVersion: String,
        onCrashRollback: (packageHash: String, failedAt: String) -> Unit,
    ) {
        if (bootSelection != null) return

        val state = storage.readState()
        val hashes = state.packageHashes
        if (hashes.any { !storage.metadataMatchesBinary(it, binaryVersion) }) {
            // A new app-store binary invalidates every on-disk pointer: none of them
            // can be trusted to still match this build.
            try {
                storage.writeState(CodemagicPatchState())
            } catch (_: Exception) {
                // Fall through silently — see this method's doc comment.
            }
            return
        }

        val started = state.pendingStarted ?: return
        val pending =
            state.pending?.packageHash ?: run {
                try {
                    storage.mutateState { it.clearPendingLaunchTracking() }
                } catch (_: Exception) {
                    // Fall through silently — see this method's doc comment.
                }
                return
            }
        if (started != pending) {
            try {
                storage.mutateState { it.clearPendingLaunchTracking() }
            } catch (_: Exception) {
                // Fall through silently — see this method's doc comment.
            }
            return
        }

        // The previous launch booted this package and never confirmed it. That alone
        // does not prove a crash — the OS can reclaim a healthy process first — so
        // spend an attempt and boot it again until the budget runs out.
        // Compared against the count already spent, so a binary that lowers the budget
        // below it rolls back on this very launch.
        if (state.pendingStartCount < maxLaunchAttempts) {
            return
        }

        val failedAt = CodemagicPatchUtil.currentIsoTimestamp()
        try {
            storage.mutateState {
                it.failedInstall =
                    CodemagicPatchFailedInstall(
                        packageHash = pending,
                        reason = "crash_rollback",
                        failedAt = failedAt,
                    )
                it.pending = null
                it.clearPendingLaunchTracking()
            }
            // Only emit once the rollback is actually durable — a write failure must
            // leave state.json reporting the same unresolved budget-exhausted pending
            // package, not a rollback that never happened, and must not emit an event
            // for it. The next launch will retry this same mutateState call, not skip
            // it — see this method's own "exactly one event is enqueued per rollback".
            onCrashRollback(pending, failedAt)
        } catch (_: Exception) {
            // Fall through silently, matching this method's own degrade-to-embedded
            // contract — the budget stays exhausted and this same rollback attempt is
            // retried on the next launch instead.
        }
    }

    private fun isBootEligible(
        hash: String,
        binaryVersion: String,
    ): Boolean {
        if (!storage.metadataMatchesBinary(hash, binaryVersion)) return false
        return resolveContentsDir(hash) != null
    }

    /** Null unless [hash] is a safe hash with a real, non-empty contents directory on disk. */
    fun resolveContentsDir(hash: String): File? {
        if (!storage.isSafePackageHash(hash)) return null
        val dir = storage.packageContentsDir(hash)
        return if (dir.isDirectory) dir else null
    }

    /** Keep the running package alive until the WebView switches roots. */
    fun currentRunningPackageHash(): String? =
        when (val selection = bootSelection) {
            is CodemagicPatchBootSelection.Pending -> selection.packageHash
            is CodemagicPatchBootSelection.Current -> selection.packageHash
            else -> null
        }

    /**
     * Why the previous process ended (Android 11+ only), cached for the life of the
     * process — see the class doc comment on [CodemagicPatchBootSelection] for why
     * memoizing matters here (the value is fixed once the process exists; re-querying
     * it costs a binder call for no benefit).
     */
    fun previousProcessExit(): String? {
        if (!previousProcessExitCached) {
            cachedPreviousProcessExit = CodemagicPatchFailure.previousProcessExitReason(context)
            previousProcessExitCached = true
        }
        return cachedPreviousProcessExit
    }

    /**
     * The embedded hash a check or a patch download uses: null while an OTA package
     * runs, so a cold start on a package never reads the file list.
     */
    fun usableEmbeddedPackageHash(): String? = if (currentRunningPackageHash() == null) embeddedBundle.pair()?.packageHash else null

    fun getDeviceId(): String = storage.getDeviceId()

    fun binaryVersion(): String? =
        try {
            context.packageManager
                .getPackageInfo(context.packageName, 0)
                .versionName
                ?.trim()
                ?.takeIf { it.isNotBlank() }
        } catch (_: Exception) {
            null
        }

    fun getBootState(onCrashRollback: (packageHash: String, failedAt: String) -> Unit = { _, _ -> }): Map<String, Any?> {
        // Resolve first, *then* read state: resolveBootSelection can itself mutate
        // storage (the crash-loop rollback and the binary-version-mismatch reset both
        // write through prepareBootState), so reading state first would report the
        // pre-mutation snapshot instead of what's actually on disk afterward.
        val binaryVersion = binaryVersion()
        val selection =
            binaryVersion?.let { resolveBootSelection(it, onCrashRollback) } ?: CodemagicPatchBootSelection.Embedded
        val state = storage.readState()

        val bootSource: String
        val runningPackageHash: String?
        when (selection) {
            is CodemagicPatchBootSelection.Pending -> {
                bootSource = "pending"
                runningPackageHash = selection.packageHash
            }
            is CodemagicPatchBootSelection.Current -> {
                bootSource = "current"
                runningPackageHash = selection.packageHash
            }
            is CodemagicPatchBootSelection.Embedded -> {
                bootSource = "embedded"
                runningPackageHash = null
            }
        }

        return mapOf(
            "bootSource" to bootSource,
            "runningPackageHash" to runningPackageHash,
            "confirmedPackageHash" to state.current?.packageHash,
            "pendingPackageHash" to state.pending?.packageHash,
            "previousPackageHash" to state.previous?.packageHash,
            "failedInstall" to
                state.failedInstall?.let {
                    mapOf(
                        "packageHash" to it.packageHash,
                        "reason" to it.reason,
                        "failedAt" to it.failedAt,
                    )
                },
            "androidPreviousProcessExit" to previousProcessExit(),
        )
    }

    /**
     * Restore both report timestamps so restarting cannot duplicate Applied or reset the
     * 24-hour Active window.
     */
    fun getPackageMetadata(packageHash: String): Map<String, Any?>? {
        val metadata = storage.packageMetadata(packageHash) ?: return null
        return mapOf(
            "packageHash" to metadata.optString("package_hash"),
            "binaryVersion" to metadata.optString("binary_version"),
            "deploymentKey" to metadata.optString("deployment_key"),
            "label" to metadata.optString("label"),
            "isMandatory" to metadata.optBoolean("is_mandatory", false),
            "releaseNotes" to (if (metadata.isNull("release_notes")) null else metadata.optString("release_notes")),
            "installedAt" to metadata.optString("installed_at"),
            "source" to metadata.optString("source"),
            "signatureVerified" to metadata.optBoolean("signature_verified", false),
            "successReportedAt" to (if (metadata.isNull("success_reported_at")) null else metadata.optString("success_reported_at")),
            "lastActiveReportedAt" to
                (if (metadata.isNull("last_active_reported_at")) null else metadata.optString("last_active_reported_at")),
        )
    }

    /**
     * Staging changes disk state only. The running WebView keeps its current root until
     * activation.
     */
    fun installUpdate(
        packageHash: String,
        deploymentKey: String,
    ) {
        val binaryVersion = binaryVersion() ?: error("binary version unavailable")
        installer.install(
            CodemagicPatchPackageInstaller.InstallContext(
                packageHash = packageHash,
                binaryVersion = binaryVersion,
                deploymentKey = deploymentKey,
                runningPackageHash = currentRunningPackageHash(),
            ),
        )
    }

    /** The deployment key in the package's `update.json`, or null when it is missing or blank. */
    fun packageDeploymentKey(packageHash: String): String? =
        storage.packageMetadata(packageHash)?.optString("deployment_key")?.takeIf { it.isNotBlank() }

    fun setPackageDeploymentKey(
        packageHash: String,
        deploymentKey: String,
        label: String,
        releaseNotes: String?,
    ) = installer.setPackageDeploymentKey(packageHash, deploymentKey, label, releaseNotes)

    fun discardPendingUpdate(packageHash: String) = installer.discardPending(packageHash, currentRunningPackageHash())

    fun confirmPendingUpdate() {
        installer.confirmPending()
        // The confirmed package is still whatever was already rendering — only its
        // state.json bookkeeping changed (pending -> current) — so the cache is
        // updated to match, not reset.
        (bootSelection as? CodemagicPatchBootSelection.Pending)?.let {
            bootSelection = CodemagicPatchBootSelection.Current(it.packageHash)
        }
    }

    /** Reverting on disk must not change which bundle the WebView is still using. */
    fun stageEmbeddedRevert() = installer.stageEmbeddedRevert(currentRunningPackageHash())

    /** Collect old files only after boot selection reflects the new WebView root. */
    fun garbageCollectAfterActivation() = installer.garbageCollectSupersededPackages(currentRunningPackageHash())

    fun clearUpdatesForTests() {
        storage.advanceClearGeneration()
        installer.clearForTests()
        bootSelection = null
    }
}
