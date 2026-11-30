package io.codemagic.patch

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream

/**
 * The embedded pair of the app's build record (`embeddedPackageHash`, `embeddedFiles`,
 * specs/build-metadata.md): the baseline a patch can apply to while the embedded bundle
 * runs. Read in full the first time it is needed, apart from the `buildTime` head read
 * at boot, and kept for the process.
 *
 * [openFile] opens a listed path of the embedded tree; staging reads through it.
 */
internal class CodemagicPatchEmbeddedBundle(
    private val readRecord: () -> InputStream?,
    val openFile: (String) -> InputStream,
) {
    data class EmbeddedPair(
        val packageHash: String,
        val files: List<String>,
    )

    private val lock = Any()
    private var loaded = false
    private var cached: EmbeddedPair? = null

    /** Null when the record is missing or its pair is unusable: no baseline, not an error. */
    fun pair(): EmbeddedPair? =
        synchronized(lock) {
            if (!loaded) {
                cached =
                    try {
                        readRecord()?.use { codemagicPatchEmbeddedPair(it.readBytes().toString(Charsets.UTF_8)) }
                    } catch (_: Exception) {
                        null
                    }
                loaded = true
            }
            cached
        }

    companion object {
        /** The web directory the binary shipped with, as [CodemagicPatchBuildRecord] reads it. */
        fun fromAssets(context: Context): CodemagicPatchEmbeddedBundle =
            CodemagicPatchEmbeddedBundle(
                readRecord = { context.assets.open("public/CodemagicPatchBuild.json") },
                openFile = { path -> context.assets.open("public/$path") },
            )
    }
}

private val PACKAGE_HASH = Regex("^[a-f0-9]{64}$")

internal fun codemagicPatchEmbeddedPair(recordJson: String): CodemagicPatchEmbeddedBundle.EmbeddedPair? {
    val record =
        try {
            JSONObject(recordJson)
        } catch (_: Exception) {
            return null
        }
    val hash = record.opt("embeddedPackageHash") as? String ?: return null
    val files = record.opt("embeddedFiles") as? JSONArray ?: return null
    if (!PACKAGE_HASH.matches(hash) || files.length() == 0) return null
    val paths =
        (0 until files.length()).map { index ->
            val path = files.opt(index) as? String
            if (path == null || !codemagicPatchIsSafeEmbeddedPath(path)) return null
            path
        }
    return CodemagicPatchEmbeddedBundle.EmbeddedPair(hash, paths)
}

/** The strings become file paths under the staging directory, so none may leave it. */
internal fun codemagicPatchIsSafeEmbeddedPath(path: String): Boolean {
    if (path.isEmpty() || path.startsWith("/") || path.contains('\\') || path.contains('\u0000')) return false
    return path.split("/").all { it.isNotEmpty() && it != "." && it != ".." }
}

/** Copies every listed path, read through [open], to the same path under [destination]. */
internal fun codemagicPatchStageEmbeddedFiles(
    files: List<String>,
    open: (String) -> InputStream,
    destination: File,
) {
    destination.mkdirs()
    for (path in files) {
        require(codemagicPatchIsSafeEmbeddedPath(path)) { "unsafe embedded path" }
        val target = File(destination, path)
        target.parentFile?.mkdirs()
        open(path).use { input -> FileOutputStream(target).use { output -> input.copyTo(output) } }
    }
}
