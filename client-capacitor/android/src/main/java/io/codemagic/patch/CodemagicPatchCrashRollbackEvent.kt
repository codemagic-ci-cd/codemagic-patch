package io.codemagic.patch

/**
 * Native must record crash rollbacks because the failed package may never reach JavaScript.
 */
internal object CodemagicPatchCrashRollbackEvent {
    /** The failed package's own key, or the configured one when its `update.json` has none. */
    fun deploymentKey(
        packageDeploymentKey: String?,
        configDeploymentKey: String?,
    ): String = packageDeploymentKey?.takeIf { it.isNotBlank() } ?: configDeploymentKey ?: ""

    fun envelope(
        binaryVersion: String,
        deviceId: String,
        deploymentKey: String,
        packageHash: String,
        failedAt: String,
        previousProcessExit: String?,
    ): String {
        val eventId = CodemagicPatchUtil.crashRollbackEventId(deviceId, packageHash, failedAt)
        val attributes =
            jsObjectOf(
                mapOf(
                    "reason" to "install_fail",
                    "failure_subtype" to "crash_rollback",
                ),
            )
        previousProcessExit?.let { exitReason ->
            attributes.put(
                "payload",
                jsObjectOf(mapOf("android_previous_process_exit" to exitReason)).toString(),
            )
        }
        val envelope =
            jsObjectOf(
                mapOf(
                    "event_id" to eventId,
                    "event_name" to "Failed",
                    "emitted_at" to failedAt,
                    "device_id" to deviceId,
                    "deployment_key" to deploymentKey,
                    "binary_version" to binaryVersion,
                    "running_package_hash" to null,
                    "target_package_hash" to packageHash,
                    "platform" to "capacitor",
                    "attributes" to attributes,
                ),
            )
        return envelope.toString()
    }
}
