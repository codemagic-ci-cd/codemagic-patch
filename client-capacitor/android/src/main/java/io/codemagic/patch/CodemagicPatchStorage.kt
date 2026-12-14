// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/android/src/main/java/io/codemagic/patch/CodemagicPatchStorage.kt (Apache-2.0).
// No logic changes — the on-device layout (codemagic-patch/{packages,state,downloads,
// tmp,events}), atomic write-to-temp-then-rename with fsync, and the package-hash safety
// regex are all protocol/security properties, not RN-specific ones. One shape change:
// `root` is now an explicit constructor parameter (defaulted to the real on-device
// location) rather than always derived from `context.filesDir`, so tests can point it
// at an isolated temp directory without touching the real app storage — see
// CodemagicPatchStateMachineTest.kt.
//
// The release-time condition in `metadataMatchesBinary`
// (`codemagicPatchMetadataMatchesBinary`) is ported from the same upstream file at the
// internal monorepo's commit a91334717c3e925095746946c6ce768bf36bb34a (CMP-176). The build time
// is a constructor parameter for the same reason `root` is; it defaults to the app's own
// build record.
package io.codemagic.patch

import android.system.Os
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.UUID

internal class CodemagicPatchStorage(
    private val context: android.content.Context,
    val root: File = File(context.filesDir, "codemagic-patch"),
    private val buildTime: () -> Long? = { CodemagicPatchBuildRecord.buildTime(context) },
) {
    private val stateDir = File(root, "state")
    private val clearLock = Any()

    /** Advanced by `clearUpdatesForTests()`; a check started before a clear writes no memory. */
    private var clearGeneration = 0

    val currentClearGeneration: Int
        get() = synchronized(clearLock) { clearGeneration }

    fun advanceClearGeneration() {
        synchronized(clearLock) { clearGeneration += 1 }
    }

    /** Runs [body] only while no clear has happened since [generation] was read. */
    fun withClearGeneration(
        generation: Int,
        body: () -> Unit,
    ) {
        synchronized(clearLock) {
            if (generation == clearGeneration) body()
        }
    }

    init {
        root.mkdirs()
        stateDir.mkdirs()
    }

    fun readJson(relativePath: String): JSONObject? {
        val file = File(root, relativePath)
        if (!file.isFile) return null
        return try {
            JSONObject(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            null
        }
    }

    fun listFiles(relativePath: String): List<File> {
        val dir = File(root, relativePath)
        return dir.listFiles()?.filter { it.isFile }?.toList() ?: emptyList()
    }

    fun writeJson(
        relativePath: String,
        json: JSONObject,
    ) {
        durableWrite(relativePath, json.toString().toByteArray(Charsets.UTF_8))
    }

    /**
     * Writes [text] verbatim rather than through [writeJson] — used for a metric event
     * envelope, which native "does not add, strip, or transform" (client/specs/metrics/
     * Spec.md § Native Queue Bridge Contract): re-parsing it into a `JSONObject` and
     * re-serializing is semantically a no-op for a JSON *object*, but writing the
     * original string sidesteps the question entirely.
     */
    fun writeText(
        relativePath: String,
        text: String,
    ) {
        durableWrite(relativePath, text.toByteArray(Charsets.UTF_8))
    }

    /**
     * Streams [input] to `relativePath` durably (temp file + fsync + atomic rename —
     * the same [durableWrite] every other write in this class uses), reporting bytes
     * written so far after every chunk. Used by the downloader for artifact payloads,
     * which are too large to buffer fully in memory the way [writeJson]/[writeBytes] do.
     */
    fun writeStream(
        relativePath: String,
        input: InputStream,
        onProgress: ((Long) -> Unit)? = null,
    ): Long {
        val target = File(root, relativePath)
        return durableWrite(target) { output ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var written = 0L
            while (true) {
                val read = CodemagicPatchFailure.readDownloadChunk(input, buffer)
                if (read < 0) break
                output.write(buffer, 0, read)
                written += read.toLong()
                onProgress?.invoke(written)
            }
            written
        }
    }

    fun readState(): CodemagicPatchState = CodemagicPatchState.fromJson(readJson("state/state.json") ?: JSONObject(), ::isSafePackageHash)

    fun writeState(state: CodemagicPatchState) {
        writeJson("state/state.json", state.toJson())
    }

    fun mutateState(mutator: (CodemagicPatchState) -> Unit) {
        val state = readState()
        mutator(state)
        writeState(state)
    }

    private fun durableWrite(
        relativePath: String,
        bytes: ByteArray,
    ) {
        val target = File(root, relativePath)
        durableWrite(target) { output ->
            output.write(bytes)
            Unit
        }
    }

    private fun <T> durableWrite(
        target: File,
        write: (FileOutputStream) -> T,
    ): T {
        val parent = target.parentFile ?: error("target has no parent")
        parent.mkdirs()
        val tmp = File(parent, ".${target.name}.${UUID.randomUUID()}.tmp")
        val result =
            try {
                FileOutputStream(tmp).use { output ->
                    val value = write(output)
                    output.fd.sync()
                    value
                }
            } catch (error: Exception) {
                tmp.delete()
                throw error
            }
        try {
            Os.rename(tmp.absolutePath, target.absolutePath)
        } catch (error: Exception) {
            tmp.delete()
            throw error
        }
        fsyncDirectory(parent)
        return result
    }

    fun delete(relativePath: String) {
        val target = File(root, relativePath)
        val parent = target.parentFile
        target.deleteRecursively()
        if (parent != null) {
            fsyncDirectory(parent)
        }
    }

    fun fsyncDirectory(directory: File) {
        try {
            FileInputStream(directory).use { input ->
                input.fd.sync()
            }
        } catch (_: Exception) {
            // Directory fsync is best-effort across Android API levels/filesystems.
        }
    }

    fun fsyncTree(file: File) {
        if (file.isDirectory) {
            file.listFiles()?.forEach { fsyncTree(it) }
            fsyncDirectory(file)
            return
        }
        if (file.isFile) {
            FileInputStream(file).use { input ->
                input.fd.sync()
            }
        }
    }

    fun packageMetadata(packageHash: String): JSONObject? =
        if (isSafePackageHash(packageHash)) readJson("packages/$packageHash/update.json") else null

    fun packageContentsDir(packageHash: String): File = File(root, "packages/$packageHash/contents")

    fun metadataMatchesBinary(
        packageHash: String,
        binaryVersion: String,
    ): Boolean {
        if (!isSafePackageHash(packageHash)) return false
        return codemagicPatchMetadataMatchesBinary(
            readJson("packages/$packageHash/update.json"),
            packageHash,
            binaryVersion,
            buildTime,
        )
    }

    /**
     * Committed event files, oldest first.
     *
     * The plugin-call thread writes and evicts events while the metrics executor flushes
     * and deletes them, so a listed file can vanish mid-sort. Each mtime is read once: a
     * key that changes between comparisons (a deleted file reports 0) breaks TimSort's
     * contract and throws.
     */
    fun committedEventFiles(): List<File> =
        listFiles("events")
            .filter { it.name.endsWith(".json") }
            .map { it to it.lastModified() }
            .sortedBy { it.second }
            .map { it.first }

    fun enforceEventQueueCap(maxEvents: Int = 100) {
        val committed = committedEventFiles()
        val overflow = committed.size - maxEvents
        if (overflow > 0) {
            committed.take(overflow).forEach { it.delete() }
        }
    }

    fun isSafePackageHash(packageHash: String): Boolean =
        packageHash.isNotBlank() &&
            Regex("^[a-f0-9]{64}$").matches(packageHash)

    fun getDeviceId(): String {
        val prefs = context.getSharedPreferences("codemagic-patch", android.content.Context.MODE_PRIVATE)
        val existing = prefs.getString("device_id", null)
        if (!existing.isNullOrBlank()) return existing
        val generated = UUID.randomUUID().toString()
        prefs.edit().putString("device_id", generated).apply()
        return generated
    }
}

/**
 * Whether an installed package may still boot on this binary: same binary version, and
 * not released before the binary was built. [buildTime] is read only for a package that
 * has a stored release time.
 */
internal fun codemagicPatchMetadataMatchesBinary(
    metadata: JSONObject?,
    packageHash: String,
    binaryVersion: String,
    buildTime: () -> Long?,
): Boolean {
    if (metadata == null ||
        metadata.optString("package_hash") != packageHash ||
        metadata.optString("binary_version") != binaryVersion
    ) {
        return false
    }
    val releasedAt = codemagicPatchPositiveMillis(metadata.opt("released_at_ms")) ?: return true
    val builtAt = buildTime() ?: return true
    return releasedAt >= builtAt
}
