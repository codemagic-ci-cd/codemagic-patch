package io.codemagic.patch

import org.json.JSONObject

/** The deployment an installed package was last served from, or null when `update.json` names none. */
internal fun codemagicPatchPackageDeploymentKey(metadata: JSONObject?): String? =
    metadata?.optString("deployment_key")?.takeIf { it.isNotBlank() }

/**
 * Moves [metadata] to [deploymentKey] with the [label] and [releaseNotes] that deployment
 * gives the package; `Active` is due again under that key.
 */
internal fun codemagicPatchRestampPackageMetadata(
    metadata: JSONObject,
    deploymentKey: String,
    label: String,
    releaseNotes: String?,
) {
  metadata.put("deployment_key", deploymentKey)
  metadata.put("label", label)
  metadata.put("release_notes", releaseNotes ?: JSONObject.NULL)
  metadata.remove("last_active_reported_at")
}

/**
 * Stamps the report time of an `Active` or `Applied` [event] on [metadata] and
 * returns whether it did. An event under another key than the package's, or
 * without a key on either side, stamps nothing, so a queued event from before a
 * restamp cannot hide the new deployment's `Active`.
 */
internal fun codemagicPatchStampMetricReport(
    event: JSONObject,
    metadata: JSONObject,
    now: () -> String,
): Boolean {
  val field = when (event.optString("event_name")) {
    "Active" -> "last_active_reported_at"
    "Applied" -> "success_reported_at"
    else -> return false
  }
  val eventKey = (event.opt("deployment_key") as? String)?.takeIf { it.isNotBlank() } ?: return false
  val packageKey = (metadata.opt("deployment_key") as? String)?.takeIf { it.isNotBlank() } ?: return false
  if (eventKey != packageKey) return false
  metadata.put(field, if (event.has("emitted_at")) event.optString("emitted_at") else now())
  return true
}
