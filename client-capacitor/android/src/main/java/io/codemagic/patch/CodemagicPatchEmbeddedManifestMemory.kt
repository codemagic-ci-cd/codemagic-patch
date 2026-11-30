package io.codemagic.patch

import org.json.JSONObject
import java.security.MessageDigest

/**
 * `state/embedded-manifest.json`: what the binary-version manifest answered when the
 * manifest at the embedded hash was last missing. While the binary-version answer stays
 * the same, a check asks the binary-version URL alone.
 */
internal data class CodemagicPatchEmbeddedManifestMemory(
    val deploymentKey: String,
    val binaryVersion: String,
    val embeddedPackageHash: String,
    val status: Int,
    /** SHA-256 of the body bytes as received, for a `2xx`; null otherwise. */
    val bodySha256: String?,
) {
    fun isFor(
        deploymentKey: String,
        binaryVersion: String,
        embeddedPackageHash: String,
    ): Boolean =
        this.deploymentKey == deploymentKey &&
            this.binaryVersion == binaryVersion &&
            this.embeddedPackageHash == embeddedPackageHash

    fun sameAnswer(
        status: Int,
        bodySha256: String?,
    ): Boolean = this.status == status && this.bodySha256 == bodySha256

    /** Keys in sorted order, so both platforms write the same bytes. */
    fun toJsonString(): String =
        "{" +
            "\"binary_version\":${JSONObject.quote(binaryVersion)}," +
            "\"body_sha256\":${bodySha256?.let { JSONObject.quote(it) } ?: "null"}," +
            "\"deployment_key\":${JSONObject.quote(deploymentKey)}," +
            "\"embedded_package_hash\":${JSONObject.quote(embeddedPackageHash)}," +
            "\"status\":$status" +
            "}"

    companion object {
        const val RELATIVE_PATH = "state/embedded-manifest.json"

        fun parse(json: JSONObject): CodemagicPatchEmbeddedManifestMemory? {
            val deploymentKey = json.opt("deployment_key") as? String ?: return null
            val binaryVersion = json.opt("binary_version") as? String ?: return null
            val embeddedPackageHash = json.opt("embedded_package_hash") as? String ?: return null
            val status = json.opt("status") as? Int ?: return null
            val digest = json.opt("body_sha256")
            return when {
                status in 200..299 && digest is String && HEX_64.matches(digest) ->
                    CodemagicPatchEmbeddedManifestMemory(deploymentKey, binaryVersion, embeddedPackageHash, status, digest)
                status == 404 && digest == JSONObject.NULL ->
                    CodemagicPatchEmbeddedManifestMemory(deploymentKey, binaryVersion, embeddedPackageHash, status, null)
                else -> null
            }
        }

        private val HEX_64 = Regex("^[0-9a-f]{64}$")

        fun sha256Hex(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }
}

internal fun CodemagicPatchStorage.readEmbeddedManifestMemory(): CodemagicPatchEmbeddedManifestMemory? =
    readJson(CodemagicPatchEmbeddedManifestMemory.RELATIVE_PATH)?.let(CodemagicPatchEmbeddedManifestMemory::parse)

/** Best effort: a memory that cannot be written leaves the next check asking at the hash. */
internal fun CodemagicPatchStorage.writeEmbeddedManifestMemory(
    memory: CodemagicPatchEmbeddedManifestMemory,
    clearGeneration: Int,
) = withClearGeneration(clearGeneration) {
    try {
        writeText(CodemagicPatchEmbeddedManifestMemory.RELATIVE_PATH, memory.toJsonString())
    } catch (_: Exception) {
        // See above.
    }
}

internal fun CodemagicPatchStorage.deleteEmbeddedManifestMemory(clearGeneration: Int) =
    withClearGeneration(clearGeneration) {
        delete(CodemagicPatchEmbeddedManifestMemory.RELATIVE_PATH)
    }
