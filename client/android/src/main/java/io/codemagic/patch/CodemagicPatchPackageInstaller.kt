package io.codemagic.patch

import android.system.Os
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream

/**
 * The download record does not name the install's key: a later download of the hash under
 * another key replaced it, or an SDK that recorded no key wrote it. Download again.
 */
internal class CodemagicPatchDownloadSupersededException(message: String) : IllegalStateException(message)

/** An install may use [record] only when it names the install's own [deploymentKey]. */
internal fun codemagicPatchCheckDownloadRecordKey(record: JSONObject, deploymentKey: String) {
  require(deploymentKey.isNotBlank()) { "deploymentKey is required" }
  val recordKey = (record.opt("deployment_key") as? String)?.takeIf { it.isNotBlank() }
      ?: throw CodemagicPatchDownloadSupersededException("download record names no deployment key")
  if (recordKey != deploymentKey) {
    throw CodemagicPatchDownloadSupersededException("download record belongs to another deployment key")
  }
}

internal class CodemagicPatchPackageInstaller(private val storage: CodemagicPatchStorage) {
  data class InstallContext(
    val packageHash: String,
    val binaryVersion: String,
    val deploymentKey: String,
    val runningPackageHash: String?,
    /** The app's usable embedded pair, set only while no OTA package runs. */
    val embeddedPair: CodemagicPatchEmbeddedPair?,
    /** Opens a path of the embedded tree; the product reads the APK's assets. */
    val openEmbeddedFile: (String) -> InputStream,
  )

  fun install(context: InstallContext) {
    require(storage.isSafePackageHash(context.packageHash)) { "unsafe packageHash" }
    val record = storage.readJson("downloads/${context.packageHash}/download.json")
      ?: error("download record missing")
    val metadata = record.optJSONObject("metadata") ?: JSONObject()
    val current = storage.readState().current?.packageHash
    require(record.optString("package_hash") == context.packageHash) {
      "download record package hash mismatch"
    }
    codemagicPatchCheckDownloadRecordKey(record, context.deploymentKey)
    val artifactType = record.optString("artifact_type")
    require(artifactType == "patch" || artifactType == "full_bundle") {
      "download record artifact type is invalid"
    }
    val expectedPayload = if (artifactType == "patch") "payload.patch.zst" else "payload.tar.zst"
    require(record.optString("payload") == expectedPayload) { "download payload path is invalid" }

    val tmpRoot = File(storage.root, "tmp/${context.packageHash}")
    val tmpContents = File(tmpRoot, "contents")
    tmpRoot.deleteRecursively()
    try {
      tmpRoot.mkdirs()

      val payload = File(storage.root, "downloads/${context.packageHash}/$expectedPayload")
      if (!payload.isFile) error("download payload missing")
      if (artifactType == "patch") {
        val baseContents = patchBaseContents(context, record.optString("base_package_hash"), tmpRoot)
        if (!NativeBundleOps.applyDirectoryPatch(
            baseContents.absolutePath,
            payload.absolutePath,
            tmpContents.absolutePath
        )) {
          error("patch application failed")
        }
      } else {
        if (!NativeBundleOps.extractBundle(payload.absolutePath, tmpContents.absolutePath)) {
          error("bundle extraction failed")
        }
      }

      if (!NativeBundleOps.validateContentsTree(tmpContents.absolutePath)) {
        error("unsafe package contents")
      }

      val computedHash = NativeHashing.computePackageHash(tmpContents.absolutePath)
      if (computedHash != context.packageHash) {
        error("package hash mismatch")
      }

      promotePackageContents(context.packageHash, tmpContents)
    } finally {
      tmpRoot.deleteRecursively()
    }

    val updateJson = codemagicPatchUpdateJson(
      packageHash = context.packageHash,
      binaryVersion = context.binaryVersion,
      deploymentKey = context.deploymentKey,
      artifactType = artifactType,
      metadata = metadata,
      installedAt = CodemagicPatchUtil.currentIsoTimestamp(),
      installedByBuildTimeMs = storage.buildTime(),
    )
    storage.writeJson("packages/${context.packageHash}/update.json", updateJson)
    storage.mutateState { state ->
      if (current != null && current != context.packageHash) {
        state.previous = CodemagicPatchPackagePointer(current)
      }
      state.pending = CodemagicPatchPackagePointer(context.packageHash)
      state.clearPendingLaunchTracking()
    }
  }

  /** The old tree of a patch: the running package's contents, or a staged copy of the embedded tree. */
  private fun patchBaseContents(context: InstallContext, base: String, tmpRoot: File): File {
    val embedded = context.embeddedPair
    if (embedded != null && context.runningPackageHash == null && base == embedded.packageHash) {
      val staged = File(tmpRoot, "embedded/contents")
      codemagicPatchStageEmbeddedTree(embedded.files, context.openEmbeddedFile, staged)
      return staged
    }
    val baseEligible = base.isNotBlank() &&
        base == context.runningPackageHash &&
        storage.metadataMatchesBinary(base, context.binaryVersion)
    val baseContents = storage.packageContentsDir(base)
    if (!baseEligible || !baseContents.isDirectory) {
      error("patch base package missing")
    }
    return baseContents
  }

  fun confirmPending() {
    storage.mutateState { state ->
      val pending = state.pending?.packageHash
      if (pending != null) {
        state.current = CodemagicPatchPackagePointer(pending)
        state.pending = null
        state.clearPendingLaunchTracking()
      }
    }
  }

  fun stageEmbeddedRevert() {
    storage.mutateState { state ->
      state.current = null
      state.previous = null
      state.pending = null
      state.clearPendingLaunchTracking()
    }
  }

  fun clearForTests() {
    storage.delete("packages")
    storage.delete("downloads")
    storage.delete("tmp")
    storage.delete("state")
  }

  private fun promotePackageContents(packageHash: String, tmpContents: File) {
    val packageRoot = File(storage.root, "packages/$packageHash")
    val contentsDir = File(packageRoot, "contents")
    packageRoot.mkdirs()

    if (contentsDir.exists()) {
      val existingValid =
          contentsDir.isDirectory &&
              NativeBundleOps.validateContentsTree(contentsDir.absolutePath) &&
              NativeHashing.computePackageHash(contentsDir.absolutePath) == packageHash
      require(existingValid) { "existing package contents are invalid" }
      return
    }

    storage.fsyncTree(tmpContents)
    Os.rename(tmpContents.absolutePath, contentsDir.absolutePath)
    storage.fsyncDirectory(packageRoot)
  }
}

/**
 * Copies every path of [files] into [contentsDir], reading each through [open].
 * A path that cannot be opened or copied throws; [files] already passed the path test.
 */
internal fun codemagicPatchStageEmbeddedTree(
    files: List<String>,
    open: (String) -> InputStream,
    contentsDir: File,
) {
  contentsDir.mkdirs()
  for (path in files) {
    val target = File(contentsDir, path)
    target.parentFile?.mkdirs()
    open(path).use { input ->
      FileOutputStream(target).use { output -> input.copyTo(output) }
    }
  }
}

internal fun codemagicPatchUpdateJson(
    packageHash: String,
    binaryVersion: String,
    deploymentKey: String,
    artifactType: String,
    metadata: JSONObject,
    installedAt: String,
    installedByBuildTimeMs: Long?,
): JSONObject =
    JSONObject()
      .put("package_hash", packageHash)
      .put("binary_version", binaryVersion)
      .put("deployment_key", deploymentKey)
      .put("label", metadata.optString("label", packageHash))
      .put("is_mandatory", metadata.optBoolean("isMandatory", false))
      .put("release_notes", nullableMetadataString(metadata, "releaseNotes"))
      .put("installed_at", installedAt)
      .put("source", artifactType)
      .put("signature_verified", metadata.optBoolean("signatureVerified", false))
      .apply {
        codemagicPatchPositiveMillis(metadata.opt("releasedAt"))?.let { put("released_at_ms", it) }
        installedByBuildTimeMs?.let { put("installed_by_build_time_ms", it) }
      }

private fun nullableMetadataString(metadata: JSONObject, key: String): Any =
    if (metadata.isNull(key)) JSONObject.NULL else metadata.optString(key)
