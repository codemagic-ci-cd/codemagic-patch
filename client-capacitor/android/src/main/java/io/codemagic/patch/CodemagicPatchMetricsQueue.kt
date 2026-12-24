// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/android/src/main/java/io/codemagic/patch/CodemagicPatchModule.kt (Apache-2.0).
package io.codemagic.patch

import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

/** One committed WAL entry, resolved from disk for a flush attempt. */
internal data class CodemagicPatchMetricEvent(
    val file: File,
    val eventId: String,
    val envelope: JSONObject,
)

/**
 * Only final download outcomes consume the failure budget. Preserve unknown failure reasons.
 */
internal class CodemagicPatchMetricsQueue(
    private val storage: CodemagicPatchStorage,
) {
    private companion object {
        const val MAX_QUEUE_SIZE = 100
        val RETENTION_MILLIS = TimeUnit.DAYS.toMillis(7)
        val UNSAFE_EVENT_ID = Regex("[^A-Za-z0-9._-]")
    }

    /**
     * Persist before sending. A failed write may drop a metric but must never fail the SDK
     * operation.
     */
    fun enqueue(eventJson: String) {
        try {
            val event = JSONObject(eventJson)
            val eventId = event.optString("event_id").takeIf(::isSafeEventId) ?: return
            val hasLocalMarker = event.has("retryable_download")
            CodemagicPatchDownloadFailureBudget.persist(event, storage) { committed ->
                if (hasLocalMarker) {
                    storage.writeJson("events/${committed.getString("event_id")}.json", committed)
                } else {
                    storage.writeText("events/$eventId.json", eventJson)
                }
            }
            applyMetricMetadataSideEffect(event)
            storage.enforceEventQueueCap(MAX_QUEUE_SIZE)
        } catch (_: Exception) {
            // Best-effort: drop the event rather than propagate.
        }
    }

    /** Prune expired or corrupt records at flush time. */
    fun listPendingForFlush(): List<CodemagicPatchMetricEvent> {
        val cutoffMs = System.currentTimeMillis() - RETENTION_MILLIS
        return storage
            .committedEventFiles()
            .mapNotNull { file ->
                if (file.lastModified() < cutoffMs) {
                    file.delete()
                    return@mapNotNull null
                }
                val envelope =
                    try {
                        JSONObject(file.readText(Charsets.UTF_8))
                    } catch (_: Exception) {
                        file.delete()
                        return@mapNotNull null
                    }
                val eventId = envelope.optString("event_id").takeIf(::isSafeEventId)
                if (eventId == null) {
                    file.delete()
                    return@mapNotNull null
                }
                CodemagicPatchMetricEvent(file, eventId, envelope)
            }
    }

    fun remove(event: CodemagicPatchMetricEvent) {
        storage.delete("events/${event.file.name}")
    }

    private fun isSafeEventId(eventId: String): Boolean = eventId.isNotBlank() && !UNSAFE_EVENT_ID.containsMatchIn(eventId)

    /**
     * Persist Applied and Active timestamps for deduplication across launches. Keep the
     * legacy success_reported_at key and ignore reports queued under a previous deployment.
     */
    private fun applyMetricMetadataSideEffect(event: JSONObject) {
        val eventName = event.optString("event_name")
        if (eventName != "Active" && eventName != "Applied") return

        val packageHash = event.optString("target_package_hash")
        if (!storage.isSafePackageHash(packageHash)) return

        val metadata = storage.packageMetadata(packageHash) ?: return
        val packageDeploymentKey = metadata.opt("deployment_key") as? String
        if (packageDeploymentKey == null || event.opt("deployment_key") != packageDeploymentKey) return
        val emittedAt = event.optString("emitted_at").takeIf { it.isNotBlank() } ?: CodemagicPatchUtil.currentIsoTimestamp()
        if (eventName == "Active") {
            metadata.put("last_active_reported_at", emittedAt)
        } else {
            metadata.put("success_reported_at", emittedAt)
        }
        storage.writeJson("packages/$packageHash/update.json", metadata)
    }
}
