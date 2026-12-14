package io.codemagic.patch

import android.system.Os
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.UUID

internal class CodemagicPatchStorage(
    private val context: android.content.Context
) {
  val root: File = File(context.filesDir, "codemagic-patch")

  private val stateDir = File(root, "state")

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

  fun readText(relativePath: String): String? {
    val file = File(root, relativePath)
    return if (file.isFile) file.readText(Charsets.UTF_8) else null
  }

  fun listFiles(relativePath: String): List<File> {
    val dir = File(root, relativePath)
    return dir.listFiles()?.filter { it.isFile }?.toList() ?: emptyList()
  }

  fun writeJson(relativePath: String, json: JSONObject) {
    durableWrite(relativePath, json.toString().toByteArray(Charsets.UTF_8))
  }

  fun writeText(relativePath: String, value: String) {
    durableWrite(relativePath, value.toByteArray(Charsets.UTF_8))
  }

  fun writeBytes(relativePath: String, bytes: ByteArray) {
    durableWrite(relativePath, bytes)
  }

  fun writeStream(relativePath: String, input: InputStream, onProgress: ((Long) -> Unit)? = null): Long {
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

  fun readState(): CodemagicPatchState =
      CodemagicPatchState.fromJson(readJson("state/state.json") ?: JSONObject(), ::isSafePackageHash)

  fun writeState(state: CodemagicPatchState) {
    writeJson("state/state.json", state.toJson())
  }

  fun mutateState(mutator: (CodemagicPatchState) -> Unit) {
    val state = readState()
    mutator(state)
    writeState(state)
  }

  private fun durableWrite(relativePath: String, bytes: ByteArray) {
    val target = File(root, relativePath)
    durableWrite(target) { output ->
      output.write(bytes)
      Unit
    }
  }

  private fun <T> durableWrite(target: File, write: (FileOutputStream) -> T): T {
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

  fun packageContentsDir(packageHash: String): File =
      File(root, "packages/$packageHash/contents")

  fun buildTime(): Long? = CodemagicPatchBuildRecord.buildTime(context)

  fun bootEligibility(packageHash: String, binaryVersion: String): CodemagicPatchBootEligibility {
    if (!isSafePackageHash(packageHash)) return CodemagicPatchBootEligibility.IDENTITY_MISMATCH
    return codemagicPatchBootEligibility(
      readJson("packages/$packageHash/update.json"),
      packageHash,
      binaryVersion,
      ::buildTime,
    )
  }

  fun metadataMatchesBinary(packageHash: String, binaryVersion: String): Boolean =
      bootEligibility(packageHash, binaryVersion) == CodemagicPatchBootEligibility.ELIGIBLE

  /**
   * Committed event files, oldest first.
   *
   * The io executor writes and evicts events while the metrics executor
   * flushes and deletes them, so a listed file can vanish mid-sort. Each
   * mtime is read once: a key that changes between comparisons (a deleted
   * file reports 0) breaks TimSort's contract and throws.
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

internal enum class CodemagicPatchBootEligibility {
  ELIGIBLE,
  /** `update.json` is missing or names another package hash or binary version. */
  IDENTITY_MISMATCH,
  /** Released before this build, or, with no release time, installed by another build. */
  OLDER_THAN_BUILD,
}

/**
 * Whether an installed package may still boot on this binary. [buildTime] is
 * read once the package hash and binary version match.
 */
internal fun codemagicPatchBootEligibility(
    metadata: JSONObject?,
    packageHash: String,
    binaryVersion: String,
    buildTime: () -> Long?,
): CodemagicPatchBootEligibility {
  if (metadata == null ||
      metadata.optString("package_hash") != packageHash ||
      metadata.optString("binary_version") != binaryVersion) {
    return CodemagicPatchBootEligibility.IDENTITY_MISMATCH
  }
  val builtAt = buildTime() ?: return CodemagicPatchBootEligibility.ELIGIBLE
  val releasedAt = codemagicPatchPositiveMillis(metadata.opt("released_at_ms"))
  val eligible = if (releasedAt != null) {
    releasedAt >= builtAt
  } else {
    codemagicPatchPositiveMillis(metadata.opt("installed_by_build_time_ms")) == builtAt
  }
  return if (eligible) CodemagicPatchBootEligibility.ELIGIBLE else CodemagicPatchBootEligibility.OLDER_THAN_BUILD
}

/**
 * The state left at boot once ineligible packages are dropped. An identity
 * mismatch on any pointer empties it; an age failure drops that pointer only
 * (`current` takes `previous` with it, `pending` its launch tracking).
 */
internal fun codemagicPatchPruneBootState(
    state: CodemagicPatchState,
    eligibility: (String) -> CodemagicPatchBootEligibility,
): CodemagicPatchState {
  val verdicts = state.packageHashes.distinct().associateWith(eligibility)
  if (verdicts.values.any { it == CodemagicPatchBootEligibility.IDENTITY_MISMATCH }) {
    return CodemagicPatchState()
  }
  val failing = verdicts.filterValues { it != CodemagicPatchBootEligibility.ELIGIBLE }.keys
  val previousFails = state.previous?.packageHash in failing
  val currentFails = state.current?.packageHash in failing
  val pendingFails = state.pending?.packageHash in failing

  val pruned = state.copy()
  if (previousFails || currentFails) {
    pruned.previous = null
  }
  if (currentFails) {
    pruned.current = null
  }
  if (pendingFails) {
    pruned.pending = null
    pruned.clearPendingLaunchTracking()
  }
  return pruned
}
