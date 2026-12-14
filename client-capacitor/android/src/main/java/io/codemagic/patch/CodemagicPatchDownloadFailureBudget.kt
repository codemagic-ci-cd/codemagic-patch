// Mirrors the React Native SDK’s CodemagicPatchDownloadFailureBudget (Apache-2.0).
package io.codemagic.patch

import org.json.JSONObject
import java.util.UUID

internal object CodemagicPatchDownloadFailureBudget {
    private const val PATH = "state/download-failures.json"
    private const val THRESHOLD = 3

    @Synchronized
    fun persist(
        event: JSONObject,
        storage: CodemagicPatchStorage,
        write: (JSONObject) -> Unit,
    ) {
        val retryable = event.remove("retryable_download") == true
        val name = event.optString("event_name")
        val attributes = event.optJSONObject("attributes")
        val downloadFailure = name == "Failed" && attributes?.optString("status") == "download"
        val deliveryType = attributes?.optString("delivery_type")
        val recovered =
            (name == "Downloaded" && deliveryType == "full_bundle") ||
                (name == "Ready" && deliveryType == "patch")
        val key = event.opt("deployment_key") as? String
        val binary = event.opt("binary_version") as? String
        val hash = event.opt("target_package_hash") as? String
        if ((!downloadFailure && !recovered) || key.isNullOrEmpty() || binary.isNullOrEmpty() || hash.isNullOrEmpty()) {
            write(event)
            return
        }

        val scope = "${key.length}:$key${binary.length}:$binary$hash"
        val streaks = storage.readJson(PATH) ?: JSONObject()
        if (!downloadFailure || !retryable) {
            if (streaks.remove(scope) != null) runCatching { storage.writeJson(PATH, streaks) }
            write(event)
            return
        }

        val streak = streaks.optJSONObject(scope)
        val count = streak?.optInt("count") ?: 0
        if (count >= THRESHOLD) return
        // A crash after the event write but before the count write can replay this ID.
        val reportId = streak?.optString("id")?.let { runCatching { UUID.fromString(it) }.getOrNull() } ?: UUID.randomUUID()
        if (count + 1 == THRESHOLD) {
            event.put("event_id", "Failed-$reportId")
            if (storage.readJson("events/Failed-$reportId.json") == null) write(event)
        }
        streaks.put(scope, JSONObject().put("count", count + 1).put("id", reportId.toString()))
        storage.writeJson(PATH, streaks)
    }
}
