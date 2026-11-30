package io.codemagic.patch

import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

internal class CodemagicPatchDownloader(private val storage: CodemagicPatchStorage) {
  data class Request(
    val packageHash: String,
    val artifactType: String,           // "patch" or "full_bundle"
    val url: String,
    /** Recorded in `download.json`; an install must name the same key. */
    val deploymentKey: String,
    val expectedBytes: Long?,
    val metadata: Map<String, Any?>,
    val runningPackageHash: String?,
    /** The app's usable embedded hash, set only while no OTA package runs. */
    val embeddedPackageHash: String?,
  )

  fun download(request: Request, onProgress: (receivedBytes: Long) -> Unit) {
    val patchBaseHash = request.runningPackageHash ?: request.embeddedPackageHash
    val hasPatchBase = when {
      request.runningPackageHash != null -> storage.packageContentsDir(request.runningPackageHash).isDirectory
      else -> request.embeddedPackageHash != null
    }
    if (request.artifactType == "patch" && !hasPatchBase) {
      error("patch download requires a current OTA base")
    }
    val downloadDir = File(storage.root, "downloads/${request.packageHash}")
    storage.delete("downloads/${request.packageHash}")
    downloadDir.mkdirs()

    val payloadName = if (request.artifactType == "patch") "payload.patch.zst" else "payload.tar.zst"
    val expectedBytes = if (request.expectedBytes != null) {
      require(request.expectedBytes >= 0) { "invalid expected byte count" }
      request.expectedBytes.takeIf { it > 0 }
    } else {
      null
    }

    val connection = URL(request.url).openConnection() as HttpURLConnection
    connection.connectTimeout = 10_000
    connection.readTimeout = 180_000
    var downloadedBytes = 0L
    try {
      // Read the status before touching the input stream: HttpURLConnection
      // turns a non-2xx into a FileNotFoundException whose message is nothing
      // but the requested URL, discarding both the status and the origin's
      // error document. Both are what the failure payload is made of.
      val status = connection.responseCode
      if (status !in 200..299) {
        throw CodemagicPatchHttpException(
          status,
          CodemagicPatchFailure.storageErrorMessage(
            CodemagicPatchFailure.readErrorBody(connection.errorStream)
          )
        )
      }
      connection.inputStream.use { input ->
        downloadedBytes = storage.writeStream(
          "downloads/${request.packageHash}/$payloadName",
          input,
        ) { received ->
          onProgress(received)
        }
      }
    } finally {
      connection.disconnect()
    }

    if (expectedBytes != null && downloadedBytes != expectedBytes) {
      downloadDir.deleteRecursively()
      error("expected $expectedBytes bytes, received $downloadedBytes")
    }

    val record = JSONObject()
      .put("package_hash", request.packageHash)
      .put("artifact_type", request.artifactType)
      .put("payload", payloadName)
      .put("deployment_key", request.deploymentKey)
      .put("metadata", JSONObject(request.metadata))
      .put("downloaded_at", CodemagicPatchUtil.currentIsoTimestamp())
    if (request.artifactType == "patch") {
      record.put("base_package_hash", patchBaseHash)
    }
    storage.writeJson("downloads/${request.packageHash}/download.json", record)
  }
}
