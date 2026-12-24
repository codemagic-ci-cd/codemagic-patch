// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/android/src/main/java/io/codemagic/patch/CodemagicPatchModule.kt (Apache-2.0).
// HttpURLConnection avoids adding a network dependency for two JSON requests.
package io.codemagic.patch

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.function.Supplier

internal class CodemagicPatchManifestClient(
    private val config: CodemagicPatchConfig,
    private val storage: CodemagicPatchStorage,
    // Where the parallel meta.json fetch runs; null keeps CompletableFuture's own
    // default. Overridable so a test can tell when that fetch has finished, which
    // nothing else exposes — see CodemagicPatchManifestClientTest.kt.
    private val metaExecutor: Executor? = null,
) {
    /** Mirrors `ManifestFetchResult` (src/definitions.ts) field-for-field. */
    data class Result(
        val status: String,
        val source: String,
        val manifestJson: String?,
        val metaJson: String?,
    )

    /** What the embedded-manifest memory of one fetch is recorded and looked up under. */
    private data class MemoryKey(
        val deploymentKey: String,
        val binaryVersion: String,
        val clearGeneration: Int,
    )

    private data class HttpBody(
        val status: Int,
        val body: String?,
        /** SHA-256 of the body bytes as received, before decoding; null for a non-`2xx`. */
        val bodySha256: String?,
    ) {
        val isSuccess: Boolean get() = status in 200..299
    }

    /** A missing package-specific manifest falls back to the binary version. */
    fun fetchManifest(
        binaryVersion: String,
        runningPackageHash: String?,
        embeddedPackageHash: String? = null,
        deploymentKey: String? = null,
    ): Result {
        val clearGeneration = storage.currentClearGeneration
        val base = config.downloadBaseUrl.trimEnd('/')
        val deploymentKey = deploymentKey ?: config.deploymentKey
        val fallbackUrl = "$base/$deploymentKey/$binaryVersion/manifest.json"
        val metaUrl = "$base/$deploymentKey/meta.json"
        val primaryUrl = { hash: String -> "$base/$deploymentKey/$binaryVersion/$hash/manifest.json" }

        val fetchMeta = Supplier { runCatching { getWithStatus(metaUrl) }.getOrNull() }
        val metaFuture =
            if (metaExecutor == null) {
                CompletableFuture.supplyAsync(fetchMeta)
            } else {
                CompletableFuture.supplyAsync(fetchMeta, metaExecutor)
            }

        val (selected, source) =
            when {
                runningPackageHash != null -> {
                    val candidate = getWithStatus(primaryUrl(runningPackageHash))
                    if (candidate.status == 404) getWithStatus(fallbackUrl) to "binary-version" else candidate to "running-package"
                }
                embeddedPackageHash != null ->
                    fetchAtEmbeddedHash(
                        embeddedPackageHash,
                        primaryUrl(embeddedPackageHash),
                        fallbackUrl,
                        MemoryKey(deploymentKey, binaryVersion, clearGeneration),
                    )
                else -> getWithStatus(fallbackUrl) to "binary-version"
            }

        // Metadata is optional. A stalled meta.json request must not delay the manifest.
        val metaJson =
            try {
                metaFuture.get(0, TimeUnit.SECONDS)
            } catch (_: Exception) {
                null
            }?.takeIf { it.status == 200 }?.body

        if (selected.status == 404) {
            return Result(status = "not-found", source = "binary-version", manifestJson = null, metaJson = metaJson)
        }
        if (!selected.isSuccess) {
            throw CodemagicPatchHttpException(selected.status, "manifest fetch failed with HTTP ${selected.status}")
        }
        return Result(status = "ok", source = source, manifestJson = selected.body, metaJson = metaJson)
    }

    /**
     * A `404` or `403` at the embedded hash means no manifest there; only this request
     * reads a `403` that way.
     */
    private fun fetchAtEmbeddedHash(
        embeddedPackageHash: String,
        primaryUrl: String,
        fallbackUrl: String,
        memoryKey: MemoryKey,
    ): Pair<HttpBody, String> {
        val memory =
            storage.readEmbeddedManifestMemory()?.takeIf {
                it.isFor(memoryKey.deploymentKey, memoryKey.binaryVersion, embeddedPackageHash)
            }

        if (memory != null) {
            val fallback = getWithStatus(fallbackUrl)
            if (memory.sameAnswer(fallback.status, fallback.bodySha256)) {
                return fallback to "binary-version"
            }
            // The binary-version answer is already in hand: a failed request at the hash must
            // not lose it. The memory stays, so the next check asks at the hash again.
            val primary =
                try {
                    getWithStatus(primaryUrl, MISSING_AT_EMBEDDED_HASH)
                } catch (_: Exception) {
                    return fallback to "binary-version"
                }
            if (primary.isSuccess) {
                storage.deleteEmbeddedManifestMemory(memoryKey.clearGeneration)
                return primary to "embedded-package"
            }
            remember(fallback, embeddedPackageHash, memoryKey)
            return fallback to "binary-version"
        }

        val primary = getWithStatus(primaryUrl, MISSING_AT_EMBEDDED_HASH)
        if (primary.isSuccess) {
            return primary to "embedded-package"
        }
        val fallback = getWithStatus(fallbackUrl)
        remember(fallback, embeddedPackageHash, memoryKey)
        return fallback to "binary-version"
    }

    private fun remember(
        fallback: HttpBody,
        embeddedPackageHash: String,
        memoryKey: MemoryKey,
    ) {
        storage.writeEmbeddedManifestMemory(
            CodemagicPatchEmbeddedManifestMemory(
                deploymentKey = memoryKey.deploymentKey,
                binaryVersion = memoryKey.binaryVersion,
                embeddedPackageHash = embeddedPackageHash,
                status = fallback.status,
                bodySha256 = fallback.bodySha256,
            ),
            memoryKey.clearGeneration,
        )
    }

    /** Any `2xx` and the [missingStatuses] are answers; every other status throws. */
    private fun getWithStatus(
        urlString: String,
        missingStatuses: Set<Int> = setOf(404),
    ): HttpBody {
        val connection = URL(urlString).openConnection() as HttpURLConnection
        connection.requestMethod = "GET"
        connection.connectTimeout = 10_000
        connection.readTimeout = 10_000
        try {
            val status = connection.responseCode
            if (status in missingStatuses) {
                return HttpBody(status, null, null)
            }
            if (status !in 200..299) {
                val errorBody = CodemagicPatchFailure.readErrorBody(connection.errorStream)
                throw CodemagicPatchHttpException(status, CodemagicPatchFailure.storageErrorMessage(errorBody))
            }
            val bytes = connection.inputStream.use { it.readBytes() }
            return HttpBody(status, bytes.toString(Charsets.UTF_8), CodemagicPatchEmbeddedManifestMemory.sha256Hex(bytes))
        } catch (error: IOException) {
            throw error
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        val MISSING_AT_EMBEDDED_HASH = setOf(403, 404)
    }
}
