package io.codemagic.patch

import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong

/** The manifest requests of a check on the embedded bundle. */
internal enum class CodemagicPatchManifestRequest {
  /** The primary URL at the embedded hash. */
  EMBEDDED_HASH,
  BINARY_VERSION,
}

/** An HTTP answer as the memory compares it: the status, and for a 2xx the SHA-256 of the body bytes. */
internal data class CodemagicPatchManifestAnswer(val status: Int, val bodySha256: String?) {
  val isSuccess: Boolean get() = status in 200..299

  companion object {
    fun of(status: Int, body: ByteArray?): CodemagicPatchManifestAnswer =
        CodemagicPatchManifestAnswer(
          status,
          if (status in 200..299) codemagicPatchSha256Hex(body ?: ByteArray(0)) else null,
        )
  }
}

/** What a remembered answer belongs to; a memory of another identity is no memory. */
internal data class CodemagicPatchEmbeddedManifestIdentity(
    val deploymentKey: String,
    val binaryVersion: String,
    val embeddedPackageHash: String,
)

/** `state/embedded-manifest.json`: the binary-version answer seen when the embedded hash had no manifest. */
internal data class CodemagicPatchEmbeddedManifestMemory(
    val identity: CodemagicPatchEmbeddedManifestIdentity,
    val answer: CodemagicPatchManifestAnswer,
) {
  fun toJson(): String =
      JSONObject()
        .put("deployment_key", identity.deploymentKey)
        .put("binary_version", identity.binaryVersion)
        .put("embedded_package_hash", identity.embeddedPackageHash)
        .put("status", answer.status)
        .put("body_sha256", answer.bodySha256 ?: JSONObject.NULL)
        .toString()

  companion object {
    const val PATH = "state/embedded-manifest.json"

    private val HEX_64 = Regex("^[0-9a-f]{64}$")

    /** The remembered answer for [identity], or null when the text is not a memory of it. */
    fun read(text: String?, identity: CodemagicPatchEmbeddedManifestIdentity): CodemagicPatchManifestAnswer? {
      if (text == null) return null
      val json = try {
        JSONObject(text)
      } catch (_: Exception) {
        return null
      }
      val remembered = CodemagicPatchEmbeddedManifestIdentity(
        deploymentKey = json.opt("deployment_key") as? String ?: return null,
        binaryVersion = json.opt("binary_version") as? String ?: return null,
        embeddedPackageHash = json.opt("embedded_package_hash") as? String ?: return null,
      )
      if (remembered != identity) return null
      val status = json.opt("status") as? Int ?: return null
      val digest = json.opt("body_sha256")
      return when {
        status in 200..299 && digest is String && HEX_64.matches(digest) ->
            CodemagicPatchManifestAnswer(status, digest)
        status == 404 && digest == JSONObject.NULL -> CodemagicPatchManifestAnswer(status, null)
        else -> null
      }
    }
  }
}

/** What a check does with the memory once it has its answer. */
internal enum class CodemagicPatchMemoryChange { KEEP, DELETE, STORE_BINARY_VERSION_ANSWER }

internal sealed class CodemagicPatchEmbeddedManifestStep {
  data class Ask(val request: CodemagicPatchManifestRequest) : CodemagicPatchEmbeddedManifestStep()

  /** The check answers with what [request] returned. */
  data class Use(
      val request: CodemagicPatchManifestRequest,
      val memory: CodemagicPatchMemoryChange,
  ) : CodemagicPatchEmbeddedManifestStep()
}

/**
 * The next step of a check on the embedded bundle, from the memory and the answers so far.
 * [embeddedHash] is a 2xx, 403 or 404 and [binaryVersion] a 2xx or 404: any other answer
 * fails the check before it gets here.
 */
internal fun codemagicPatchNextEmbeddedManifestStep(
    remembered: CodemagicPatchManifestAnswer?,
    embeddedHash: CodemagicPatchManifestAnswer?,
    binaryVersion: CodemagicPatchManifestAnswer?,
): CodemagicPatchEmbeddedManifestStep {
  if (remembered != null) {
    if (binaryVersion == null) {
      return CodemagicPatchEmbeddedManifestStep.Ask(CodemagicPatchManifestRequest.BINARY_VERSION)
    }
    if (binaryVersion == remembered) {
      return CodemagicPatchEmbeddedManifestStep.Use(
        CodemagicPatchManifestRequest.BINARY_VERSION,
        CodemagicPatchMemoryChange.KEEP,
      )
    }
  }
  if (embeddedHash == null) {
    return CodemagicPatchEmbeddedManifestStep.Ask(CodemagicPatchManifestRequest.EMBEDDED_HASH)
  }
  if (embeddedHash.isSuccess) {
    return CodemagicPatchEmbeddedManifestStep.Use(
      CodemagicPatchManifestRequest.EMBEDDED_HASH,
      CodemagicPatchMemoryChange.DELETE,
    )
  }
  require(embeddedHash.status == 404 || embeddedHash.status == 403) {
    "unexpected status ${embeddedHash.status} at the embedded hash"
  }
  if (binaryVersion == null) {
    return CodemagicPatchEmbeddedManifestStep.Ask(CodemagicPatchManifestRequest.BINARY_VERSION)
  }
  return CodemagicPatchEmbeddedManifestStep.Use(
    CodemagicPatchManifestRequest.BINARY_VERSION,
    CodemagicPatchMemoryChange.STORE_BINARY_VERSION_ANSWER,
  )
}

internal fun codemagicPatchSha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

/** Reads and writes the memory file; call on the io executor, like the rest of `state/`. */
internal class CodemagicPatchEmbeddedManifestStore(private val storage: CodemagicPatchStorage) {
  companion object {
    // Advanced by clearUpdatesForTests(), so a check that started before a clear writes nothing.
    private val clears = AtomicLong(0)

    fun invalidate() {
      clears.incrementAndGet()
    }
  }

  fun generation(): Long = clears.get()

  fun read(identity: CodemagicPatchEmbeddedManifestIdentity): CodemagicPatchManifestAnswer? =
      try {
        CodemagicPatchEmbeddedManifestMemory.read(
          storage.readText(CodemagicPatchEmbeddedManifestMemory.PATH),
          identity,
        )
      } catch (_: Exception) {
        null
      }

  /** Best effort: a memory that is not written or deleted only costs the next check a request. */
  fun apply(change: CodemagicPatchMemoryChange, memory: CodemagicPatchEmbeddedManifestMemory?, generation: Long) {
    if (change == CodemagicPatchMemoryChange.KEEP || generation != clears.get()) return
    try {
      if (change == CodemagicPatchMemoryChange.STORE_BINARY_VERSION_ANSWER && memory != null) {
        storage.writeText(CodemagicPatchEmbeddedManifestMemory.PATH, memory.toJson())
      } else if (change == CodemagicPatchMemoryChange.DELETE) {
        storage.delete(CodemagicPatchEmbeddedManifestMemory.PATH)
      }
    } catch (_: Exception) {}
  }
}
