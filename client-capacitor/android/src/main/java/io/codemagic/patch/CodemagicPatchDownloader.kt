// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/android/src/main/java/io/codemagic/patch/CodemagicPatchDownloader.kt
// (Apache-2.0). Same HttpURLConnection-based streaming download, byte-count check (not
// a hash check — package_hash verification happens later, over the *extracted* contents
// tree, in CodemagicPatchPackageInstaller.install(); see specs/PROTOCOL-CONFORMANCE.md
// H10/A9), and download.json record shape, including the `deployment_key` taken from the
// `downloadUpdate` request that installUpdate() checks its own request's key against.
//
// The release time in the download record follows upstream's `metadata.releasedAt`
// (client/specs/sdk-native/Spec.md, the internal monorepo's commit
// a91334717c3e925095746946c6ce768bf36bb34a, CMP-176). Upstream stores the request's
// metadata as received; this package copies it field by field, so the field is named
// in `Request` and in `codemagicPatchDownloadRecord`.
package io.codemagic.patch

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

internal class CodemagicPatchDownloader(
    private val storage: CodemagicPatchStorage,
    private val embeddedBundle: CodemagicPatchEmbeddedBundle,
) {
    data class Request(
        val packageHash: String,
        val artifactType: String,
        val url: String,
        val expectedBytes: Long?,
        val deploymentKey: String,
        val label: String,
        val isMandatory: Boolean,
        val releaseNotes: String?,
        val signatureVerified: Boolean,
        /** Release time in Unix ms; null when the manifest gave no usable one. */
        val releasedAt: Long?,
        /** Required when [artifactType] is `"patch"`; the package the patch applies against. */
        val basePackageHash: String?,
        /** The OTA package the app runs, null on the embedded bundle; picks the patch base rule. */
        val runningPackageHash: String?,
    )

    fun download(
        request: Request,
        onProgress: ((Long) -> Unit)? = null,
    ) {
        require(storage.isSafePackageHash(request.packageHash)) { "unsafe packageHash" }
        require(request.artifactType == "patch" || request.artifactType == "full_bundle") {
            "artifactType must be \"patch\" or \"full_bundle\""
        }
        val payloadName = if (request.artifactType == "patch") "payload.patch.zst" else "payload.tar.zst"

        if (request.artifactType == "patch") {
            require(hasPatchBase(request)) { "patch download requires an existing base package on disk" }
        }

        val relativePath = "downloads/${request.packageHash}/$payloadName"
        val downloadedBytes = streamToStorage(request.url, relativePath, onProgress)

        if (request.expectedBytes != null && downloadedBytes != request.expectedBytes) {
            storage.delete("downloads/${request.packageHash}")
            error(
                "downloaded byte count ($downloadedBytes) does not match expected " +
                    "(${request.expectedBytes})",
            )
        }

        storage.writeJson(
            "downloads/${request.packageHash}/download.json",
            codemagicPatchDownloadRecord(request, payloadName, CodemagicPatchUtil.currentIsoTimestamp()),
        )
    }

    /**
     * The rule [CodemagicPatchPackageInstaller] applies: the running package on disk, or,
     * with none running, the usable embedded hash.
     */
    private fun hasPatchBase(request: Request): Boolean {
        val base = request.basePackageHash
        if (base.isNullOrBlank()) return false
        val running = request.runningPackageHash
        if (running != null) return base == running && storage.packageContentsDir(base).isDirectory
        return base == embeddedBundle.pair()?.packageHash
    }

    private fun streamToStorage(
        urlString: String,
        relativePath: String,
        onProgress: ((Long) -> Unit)?,
    ): Long {
        val connection = URL(urlString).openConnection() as HttpURLConnection
        connection.requestMethod = "GET"
        connection.connectTimeout = 10_000
        connection.readTimeout = 180_000
        try {
            // Read the status before touching a stream: HttpURLConnection turns a
            // non-2xx into a bare IOException the moment getInputStream() is called,
            // discarding the status — it must be captured here, while it's still known.
            val status = connection.responseCode
            if (status !in 200..299) {
                val errorBody = CodemagicPatchFailure.readErrorBody(connection.errorStream)
                throw CodemagicPatchHttpException(status, CodemagicPatchFailure.storageErrorMessage(errorBody))
            }
            return connection.inputStream.use { input -> storage.writeStream(relativePath, input, onProgress) }
        } catch (error: IOException) {
            throw error
        } finally {
            connection.disconnect()
        }
    }
}

/**
 * `downloads/{hash}/download.json`: what [CodemagicPatchPackageInstaller] reads back at
 * install time.
 */
internal fun codemagicPatchDownloadRecord(
    request: CodemagicPatchDownloader.Request,
    payloadName: String,
    downloadedAt: String,
): JSONObject {
    val metadata =
        JSONObject()
            .put("label", request.label)
            .put("isMandatory", request.isMandatory)
            .put("releaseNotes", request.releaseNotes ?: JSONObject.NULL)
            .put("signatureVerified", request.signatureVerified)
    if (request.releasedAt != null) {
        metadata.put("releasedAt", request.releasedAt)
    }
    val record =
        JSONObject()
            .put("package_hash", request.packageHash)
            .put("deployment_key", request.deploymentKey)
            .put("artifact_type", request.artifactType)
            .put("payload", payloadName)
            .put("metadata", metadata)
            .put("downloaded_at", downloadedAt)
    if (request.basePackageHash != null) {
        record.put("base_package_hash", request.basePackageHash)
    }
    return record
}
