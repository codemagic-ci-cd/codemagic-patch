package io.codemagic.patch

import android.content.Context
import com.getcapacitor.Bridge
import com.getcapacitor.JSObject
import com.getcapacitor.Logger
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "CodemagicPatch")
class CodemagicPatchPlugin : Plugin() {
    private lateinit var implementation: CodemagicPatch

    private companion object {
        const val CAP_WEBVIEW_SETTINGS_PREFS_NAME = "CapWebViewSettings"
        const val CAP_SERVER_PATH_PREF_KEY = "serverBasePath"
        const val APP_STATE_CHANGE_EVENT = "CodemagicPatchAppStateChange"
        const val APP_STATE_ACTIVE = "active"
        const val APP_STATE_BACKGROUND = "background"
    }

    /**
     * Cache the startup configuration so transient read failures cannot change settings
     * mid-session.
     */
    private var config: Result<CodemagicPatchConfig> = Result.failure(IllegalStateException("CodemagicPatch not loaded yet"))
    private var manifestClient: CodemagicPatchManifestClient? = null
    private var downloader: CodemagicPatchDownloader? = null

    /**
     * Keep recording metrics even with an invalid configuration. Flushing requires an API
     * URL.
     */
    private lateinit var metricsDelivery: CodemagicPatchMetricsDelivery

    /**
     * Android constructs the local server after plugin loading, so setServerBasePath is
     * unsafe here. See specs/adr/0004-update-application-and-boot-selection.md.
     */
    override fun load() {
        val storage = CodemagicPatchStorage(context)
        val embeddedBundle = CodemagicPatchEmbeddedBundle.fromAssets(context)
        val maxLaunchAttempts =
            runCatching { CodemagicPatchConfigResolver.resolveMaxLaunchAttempts(context, getConfig()) }
                .getOrDefault(CodemagicPatchFailure.DEFAULT_MAX_LAUNCH_ATTEMPTS)
        implementation = CodemagicPatch(context, storage, maxLaunchAttempts, embeddedBundle)
        metricsDelivery = CodemagicPatchMetricsDelivery(CodemagicPatchMetricsQueue(storage))

        // Config resolution is independent of boot selection below: a misconfigured
        // deploymentKey/apiUrl must not stop a previously-installed package from
        // booting — it only ever blocks the *network* methods (fetchManifest,
        // downloadUpdate) that actually need it.
        config = runCatching { CodemagicPatchConfigResolver.resolve(context, getConfig()) }
        config.getOrNull()?.let { resolved ->
            manifestClient = CodemagicPatchManifestClient(resolved, storage)
            downloader = CodemagicPatchDownloader(storage, embeddedBundle)
        }
        config.exceptionOrNull()?.let {
            Logger.error("CodemagicPatch", "Configuration is invalid: ${it.message}", it)
        }

        // An exception during bridge construction could prevent every subsequent cold boot.
        try {
            val binaryVersion = implementation.binaryVersion() ?: return
            when (
                val selection =
                    implementation.resolveBootSelection(binaryVersion) { packageHash, failedAt ->
                        enqueueCrashRollbackEvent(binaryVersion, packageHash, failedAt)
                    }
            ) {
                is CodemagicPatchBootSelection.Pending -> applyBootSelectionAtLoad(selection.packageHash)
                is CodemagicPatchBootSelection.Current -> applyBootSelectionAtLoad(selection.packageHash)
                is CodemagicPatchBootSelection.Embedded -> {
                    // Clear the previous override or Capacitor will restore it on the
                    // embedded boot.
                    clearPersistedServerBasePath()
                }
            }
        } catch (_: Exception) {
            // Fall through silently — the WebView already defaults to the embedded
            // bundle unless setServerBasePath was called, so doing nothing here *is*
            // the fallback.
        }
    }

    /** Android calls onResume on both the first launch and later foreground transitions. */
    override fun handleOnResume() {
        config.getOrNull()?.apiUrl?.let(metricsDelivery::flushAsync)
        notifyAppStateChange(APP_STATE_ACTIVE)
    }

    /**
     * The other half of the app-state signal JS's lifecycle activation and `start()`'s
     * `ON_APP_RESUME` re-check run on — see [notifyAppStateChange].
     */
    override fun handleOnPause() {
        notifyAppStateChange(APP_STATE_BACKGROUND)
    }

    /**
     * Preserve AppState names so the shared lifecycle logic recognizes foreground
     * transitions.
     */
    private fun notifyAppStateChange(appState: String) {
        notifyListeners(APP_STATE_CHANGE_EVENT, JSObject().put("appState", appState))
    }

    /** Rollback can happen before JavaScript starts, so native owns this event. */
    private fun enqueueCrashRollbackEvent(
        binaryVersion: String,
        packageHash: String,
        failedAt: String,
    ) {
        val envelope =
            CodemagicPatchCrashRollbackEvent.envelope(
                binaryVersion = binaryVersion,
                deviceId = implementation.getDeviceId(),
                deploymentKey =
                    CodemagicPatchCrashRollbackEvent.deploymentKey(
                        packageDeploymentKey = implementation.packageDeploymentKey(packageHash),
                        configDeploymentKey = config.getOrNull()?.deploymentKey,
                    ),
                packageHash = packageHash,
                failedAt = failedAt,
                previousProcessExit = implementation.previousProcessExit(),
            )
        metricsDelivery.enqueue(envelope)
    }

    /** Capacitor silently ignores missing directories. Verify the path before switching. */
    private fun applyBootSelection(packageHash: String) {
        val contentsDir = implementation.resolveContentsDir(packageHash) ?: return
        bridge.setServerBasePath(contentsDir.absolutePath)
    }

    /** A live revert needs an explicit switch back to bundled assets. */
    private fun applyEmbeddedBootSelection() {
        clearPersistedServerBasePath()
        bridge.setServerAssetPath(Bridge.DEFAULT_WEB_ASSET_DIR)
    }

    /**
     * Bridge reads this preference before the first URL loads. This cold-boot exception to
     * ADR-0004 requires clearing stale paths on embedded boots.
     */
    private fun applyBootSelectionAtLoad(packageHash: String) {
        val contentsDir = implementation.resolveContentsDir(packageHash) ?: return
        webViewSettingsPrefs().edit().putString(CAP_SERVER_PATH_PREF_KEY, contentsDir.absolutePath).apply()
    }

    /** See [applyBootSelectionAtLoad]'s doc comment for why this is needed. */
    private fun clearPersistedServerBasePath() {
        webViewSettingsPrefs().edit().remove(CAP_SERVER_PATH_PREF_KEY).apply()
    }

    /**
     * Matches `com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME`/`CAP_SERVER_PATH`
     * (not importable directly — package-private in that class) exactly, since
     * `Bridge.loadWebView()` reads this same file/key by those literal names.
     */
    private fun webViewSettingsPrefs() = context.getSharedPreferences(CAP_WEBVIEW_SETTINGS_PREFS_NAME, Context.MODE_PRIVATE)

    private fun rejectUnimplemented(
        call: PluginCall,
        method: String,
        phase: Int,
    ) {
        call.reject(
            "CodemagicPatch.$method() is not implemented yet (planned for Phase $phase; " +
                "see specs/IMPLEMENTATION-PLAN.md).",
            "UNIMPLEMENTED",
        )
    }

    /**
     * Capacitor rethrows uncaught plugin exceptions on its worker thread, crashing the app.
     * Reject the JS call with the operation's error code instead.
     */
    private fun runOrReject(
        call: PluginCall,
        method: String,
        errorCode: String = "INTEGRITY_ERROR",
        block: () -> Unit,
    ) {
        try {
            block()
        } catch (error: Exception) {
            call.reject("CodemagicPatch.$method() failed: ${error.message}", errorCode)
        }
    }

    /**
     * Keep HTTP details under error.data. A failed first fetch must include the resolved
     * deployment key and binary version before JS has that context.
     */
    private fun rejectNetworkError(
        call: PluginCall,
        method: String,
        error: Exception,
        context: Map<String, String> = emptyMap(),
    ) {
        val data = JSObject()
        data.put(CodemagicPatchFailure.DETAIL_CODE_KEY, CodemagicPatchFailure.httpStatusCode(error))
        data.put(CodemagicPatchFailure.DETAIL_MESSAGE_KEY, error.message ?: "")
        if (method == "downloadUpdate" && CodemagicPatchFailure.isRetryableDownloadError(error)) {
            data.put("retryable_download", "true")
        }
        for ((key, value) in context) {
            data.put(key, value)
        }
        call.reject("CodemagicPatch.$method() failed: ${error.message}", "NETWORK_ERROR", data)
    }

    @PluginMethod
    fun getBootState(call: PluginCall) =
        runOrReject(call, "getBootState") {
            // The first rollback decision may happen here if load did not finish.
            val bootState =
                implementation.getBootState { packageHash, failedAt ->
                    enqueueCrashRollbackEvent(implementation.binaryVersion() ?: "", packageHash, failedAt)
                }
            call.resolve(jsObjectOf(bootState))
        }

    @PluginMethod
    fun fetchManifest(call: PluginCall) =
        runOrReject(call, "fetchManifest", errorCode = "NETWORK_ERROR") {
            val cfg =
                config.getOrElse {
                    call.reject("CodemagicPatch configuration is invalid: ${it.message}", "CONFIGURATION_INVALID")
                    return@runOrReject
                }
            val deploymentKey = call.getString("deploymentKey")?.takeIf { it.isNotBlank() } ?: cfg.deploymentKey
            val binaryVersion = implementation.binaryVersion()
            val runningHash = implementation.currentRunningPackageHash()
            val embeddedHash = implementation.usableEmbeddedPackageHash()

            val context = JSObject()
            context.put("deploymentKey", deploymentKey)
            context.putNullable("binaryVersion", binaryVersion)
            context.putNullable("buildTime", CodemagicPatchBuildRecord.buildTime(getContext()))
            context.putNullable("runningPackageHash", runningHash)
            context.putNullable("embeddedPackageHash", embeddedHash)
            // Blank, not the hydrated device id: a missing binary version means no
            // fetch happens below, and applyNativeManifestContext() (src/protocol/
            // checkForUpdate.ts) deliberately never lets an empty native deviceId
            // clobber whatever ensureHydrated() already hydrated from a real
            // getDeviceId() call earlier in this same round.
            context.put("deviceId", if (binaryVersion == null) "" else implementation.getDeviceId())
            context.put("publicKeyConfigured", cfg.publicKey != null)

            val ret = JSObject()
            ret.put("context", context)
            if (binaryVersion == null) {
                ret.put("status", "not-found")
                ret.put("source", "binary-version")
                ret.putNullable("manifestJson", null)
                ret.putNullable("metaJson", null)
                call.resolve(ret)
                return@runOrReject
            }

            val manifestClient = manifestClient ?: error("manifest client unavailable despite valid config")
            val result =
                try {
                    manifestClient.fetchManifest(binaryVersion, runningHash, embeddedHash, deploymentKey)
                } catch (error: Exception) {
                    // JS needs the resolved key to attribute failures even when no manifest
                    // request has succeeded.
                    rejectNetworkError(
                        call,
                        "fetchManifest",
                        error,
                        context = mapOf("deployment_key" to deploymentKey, "binary_version" to binaryVersion),
                    )
                    return@runOrReject
                }
            ret.put("status", result.status)
            ret.put("source", result.source)
            ret.putNullable("manifestJson", result.manifestJson)
            ret.putNullable("metaJson", result.metaJson)
            call.resolve(ret)
        }

    @PluginMethod
    fun getDeviceId(call: PluginCall) =
        runOrReject(call, "getDeviceId") {
            val ret = JSObject()
            ret.put("deviceId", implementation.getDeviceId())
            call.resolve(ret)
        }

    @PluginMethod
    fun getPackageMetadata(call: PluginCall) =
        runOrReject(call, "getPackageMetadata") {
            val packageHash = call.getString("packageHash")
            if (packageHash.isNullOrBlank()) {
                call.reject("packageHash is required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            val metadata = implementation.getPackageMetadata(packageHash)
            val ret = JSObject()
            ret.put("metadata", metadata?.let { jsObjectOf(it) } ?: JSObject.NULL)
            call.resolve(ret)
        }

    @PluginMethod
    fun enqueueMetricEvent(call: PluginCall) {
        // A malformed metric must never reject the bridge call or interrupt an update.
        val eventJson = call.getString("eventJson")
        if (!eventJson.isNullOrBlank()) {
            metricsDelivery.enqueue(eventJson)
        }
        call.resolve()
    }

    @PluginMethod
    fun downloadUpdate(call: PluginCall) =
        runOrReject(call, "downloadUpdate", errorCode = "NETWORK_ERROR") {
            val packageHash = call.getString("packageHash")
            val artifactType = call.getString("artifactType")
            val url = call.getString("url")
            val deploymentKey = call.getString("deploymentKey")
            if (packageHash.isNullOrBlank() || artifactType.isNullOrBlank() || url.isNullOrBlank() || deploymentKey.isNullOrBlank()) {
                call.reject("packageHash, artifactType, url and deploymentKey are required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            config.exceptionOrNull()?.let {
                call.reject("CodemagicPatch configuration is invalid: ${it.message}", "CONFIGURATION_INVALID")
                return@runOrReject
            }
            val downloader = downloader ?: error("downloader unavailable despite valid config")
            val metadata = call.getObject("metadata") ?: JSObject()
            val expectedBytes = call.getInt("expectedBytes")?.toLong()
            val runningHash = implementation.currentRunningPackageHash()

            try {
                downloader.download(
                    CodemagicPatchDownloader.Request(
                        packageHash = packageHash,
                        artifactType = artifactType,
                        url = url,
                        expectedBytes = expectedBytes,
                        deploymentKey = deploymentKey,
                        label = metadata.getString("label") ?: packageHash,
                        isMandatory = metadata.getBool("isMandatory") ?: false,
                        releaseNotes = metadata.getString("releaseNotes"),
                        signatureVerified = metadata.getBool("signatureVerified") ?: false,
                        releasedAt = codemagicPatchPositiveMillis(metadata.opt("releasedAt")),
                        basePackageHash =
                            if (artifactType == "patch") {
                                runningHash ?: implementation.usableEmbeddedPackageHash()
                            } else {
                                null
                            },
                        runningPackageHash = runningHash,
                    ),
                ) { receivedBytes ->
                    emitDownloadProgress(packageHash, artifactType, expectedBytes, receivedBytes)
                }
            } catch (error: Exception) {
                // Not just CodemagicPatchHttpException: a transport-level failure
                // (connection refused, DNS failure, timeout) is a plain IOException
                // with no HTTP status at all, and must carry data.detail_code = "0"
                // (PROTOCOL.md's no-response sentinel) rather than falling through to
                // runOrReject's data-less rejection.
                rejectNetworkError(call, "downloadUpdate", error)
                return@runOrReject
            }
            call.resolve()
        }

    /** Matches `NativeDownloadProgressEvent` (src/protocol/downloadUpdate.ts) exactly. */
    private fun emitDownloadProgress(
        packageHash: String,
        artifactType: String,
        expectedBytes: Long?,
        receivedBytes: Long,
    ) {
        val event = JSObject()
        event.put("packageHash", packageHash)
        event.put("artifactType", artifactType)
        event.put("receivedBytes", receivedBytes.coerceAtLeast(0))
        event.put("totalBytes", (expectedBytes ?: 0).coerceAtLeast(0))
        notifyListeners("CodemagicPatchDownloadProgress", event)
    }

    /**
     * State-only — see [CodemagicPatch.installUpdate]'s own doc comment for why this
     * must never touch the WebView, for any install mode including `IMMEDIATE`.
     * Activation happens exclusively in [reloadBundle], below.
     */
    @PluginMethod
    fun installUpdate(call: PluginCall) =
        runOrReject(call, "installUpdate") {
            val packageHash = call.getString("packageHash")
            val deploymentKey = call.getString("deploymentKey")
            if (packageHash.isNullOrBlank() || deploymentKey.isNullOrBlank()) {
                call.reject("packageHash and deploymentKey are required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            try {
                implementation.installUpdate(packageHash, deploymentKey)
            } catch (error: CodemagicPatchDownloadSupersededException) {
                call.reject("CodemagicPatch.installUpdate() failed: ${error.message}", "NOT_DOWNLOADED")
                return@runOrReject
            }
            call.resolve()
        }

    @PluginMethod
    fun confirmPendingUpdate(call: PluginCall) =
        runOrReject(call, "confirmPendingUpdate") {
            implementation.confirmPendingUpdate()
            call.resolve()
        }

    @PluginMethod
    fun setPackageDeploymentKey(call: PluginCall) =
        runOrReject(call, "setPackageDeploymentKey") {
            val packageHash = call.getString("packageHash")
            val deploymentKey = call.getString("deploymentKey")
            val label = call.getString("label")
            if (packageHash.isNullOrBlank() || deploymentKey.isNullOrBlank() || label == null) {
                call.reject("packageHash, deploymentKey and label are required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            implementation.setPackageDeploymentKey(packageHash, deploymentKey, label, call.getString("releaseNotes"))
            call.resolve()
        }

    @PluginMethod
    fun discardPendingUpdate(call: PluginCall) =
        runOrReject(call, "discardPendingUpdate") {
            val packageHash = call.getString("packageHash")
            if (packageHash.isNullOrBlank()) {
                call.reject("packageHash is required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            implementation.discardPendingUpdate(packageHash)
            call.resolve()
        }

    @PluginMethod
    fun stageEmbeddedRevert(call: PluginCall) =
        runOrReject(call, "stageEmbeddedRevert") {
            implementation.stageEmbeddedRevert()
            call.resolve()
        }

    @PluginMethod
    fun clearUpdatesForTests(call: PluginCall) =
        runOrReject(call, "clearUpdatesForTests") {
            implementation.clearUpdatesForTests()
            call.resolve()
        }

    /**
     * Activate staged changes only on reload so deferred installs leave the running app
     * untouched.
     */
    @PluginMethod
    fun reloadBundle(call: PluginCall) =
        runOrReject(call, "reloadBundle") {
            val binaryVersion = implementation.binaryVersion()
            if (binaryVersion == null) {
                bridge.reload()
                call.resolve()
                return@runOrReject
            }
            when (
                val selection =
                    implementation.resolveBootSelection(binaryVersion) { packageHash, failedAt ->
                        enqueueCrashRollbackEvent(binaryVersion, packageHash, failedAt)
                    }
            ) {
                is CodemagicPatchBootSelection.Pending -> applyBootSelection(selection.packageHash)
                is CodemagicPatchBootSelection.Current -> applyBootSelection(selection.packageHash)
                is CodemagicPatchBootSelection.Embedded -> applyEmbeddedBootSelection()
            }
            // Whatever was running before this activation (if anything) is no longer
            // protected by `currentRunningPackageHash()` now that `bootSelection` above
            // has moved on — safe to reclaim it.
            implementation.garbageCollectAfterActivation()
            call.resolve()
        }

    @PluginMethod
    fun verifyJwtSignature(call: PluginCall) =
        runOrReject(call, "verifyJwtSignature") {
            val jwt = call.getString("jwt")
            if (jwt.isNullOrEmpty()) {
                call.reject("jwt is required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            val contentHash = call.getString("contentHash")
            if (contentHash.isNullOrEmpty()) {
                call.reject("contentHash is required", "INVALID_ARGUMENT")
                return@runOrReject
            }
            val publicKeyPem = config.getOrNull()?.publicKey ?: ""
            val valid = CodemagicPatchUtil.verifyJwtSignature(jwt, contentHash, publicKeyPem)
            val ret = JSObject()
            ret.put("valid", valid)
            call.resolve(ret)
        }
}
