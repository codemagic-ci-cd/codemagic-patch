package io.codemagic.patch

import android.content.Context
import android.util.JsonReader
import android.util.JsonToken
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStreamReader

/**
 * `buildTime` from the app's `CodemagicPatchBuild.json` asset (specs/build-metadata.md),
 * read at most once per process: at boot when `state.json` has a pointer, and at install.
 */
internal object CodemagicPatchBuildRecord {
  private const val ASSET_NAME = "CodemagicPatchBuild.json"

  private val lock = Any()
  @Volatile private var loaded = false
  @Volatile private var cached: Long? = null

  private val embeddedLock = Any()
  @Volatile private var embeddedLoaded = false
  @Volatile private var embeddedCached: CodemagicPatchEmbeddedPair? = null

  fun buildTime(context: Context): Long? {
    if (loaded) return cached
    synchronized(lock) {
      if (!loaded) {
        cached = read(context)
        loaded = true
      }
    }
    return cached
  }

  /** The usable embedded pair, parsed from the whole file once per process; callers ask only while no OTA package runs. */
  fun embeddedPair(context: Context): CodemagicPatchEmbeddedPair? {
    if (embeddedLoaded) return embeddedCached
    synchronized(embeddedLock) {
      if (!embeddedLoaded) {
        embeddedCached = readEmbeddedPair(context)
        embeddedLoaded = true
      }
    }
    return embeddedCached
  }

  private fun readEmbeddedPair(context: Context): CodemagicPatchEmbeddedPair? =
      try {
        val text = context.assets.open(ASSET_NAME).use { it.readBytes() }.toString(Charsets.UTF_8)
        codemagicPatchEmbeddedPair(text)
      } catch (_: Exception) {
        null
      }

  private fun read(context: Context): Long? =
      try {
        context.assets.open(ASSET_NAME).use { input ->
          JsonReader(InputStreamReader(input, Charsets.UTF_8)).use { readBuildTime(it) }
        }
      } catch (_: Exception) {
        null
      }

  // The writer puts `buildTime` second, so this stops before the file list.
  private fun readBuildTime(reader: JsonReader): Long? {
    reader.beginObject()
    while (reader.hasNext()) {
      if (reader.nextName() != "buildTime") {
        reader.skipValue()
        continue
      }
      return if (reader.peek() == JsonToken.NUMBER) codemagicPatchBuildTime(reader.nextString()) else null
    }
    return null
  }
}

/** The embedded bundle's hash and the asset paths of its tree, as the build record lists them. */
internal data class CodemagicPatchEmbeddedPair(
    val packageHash: String,
    val files: List<String>,
)

private val PACKAGE_HASH = Regex("^[0-9a-f]{64}$")

/** The record's embedded pair when it is usable; null means no baseline. */
internal fun codemagicPatchEmbeddedPair(recordText: String): CodemagicPatchEmbeddedPair? {
  val record = try {
    JSONObject(recordText)
  } catch (_: Exception) {
    return null
  }
  val hash = record.opt("embeddedPackageHash") as? String ?: return null
  if (!PACKAGE_HASH.matches(hash)) return null
  val list = record.opt("embeddedFiles") as? JSONArray ?: return null
  if (list.length() == 0) return null
  val files = ArrayList<String>(list.length())
  for (index in 0 until list.length()) {
    val path = list.opt(index) as? String ?: return null
    if (!codemagicPatchIsSafeEmbeddedPath(path)) return null
    files.add(path)
  }
  return CodemagicPatchEmbeddedPair(hash, files)
}

/** A relative path that cannot leave the directory it is joined to. */
internal fun codemagicPatchIsSafeEmbeddedPath(path: String): Boolean {
  if (path.isEmpty() || path.startsWith("/") || path.contains('\\') || path.contains('\u0000')) {
    return false
  }
  return path.split('/').none { it.isEmpty() || it == "." || it == ".." }
}

private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
// The last instant an ISO 8601 date can express (specs/build-metadata.md §3.1 rule 6).
private const val MAX_BUILD_TIME = 8_640_000_000_000_000L
private val POSITIVE_INTEGER_LITERAL = Regex("^[1-9][0-9]{0,15}$")

/** A JSON number literal as a build time: digits only, within the date range; otherwise unknown. */
internal fun codemagicPatchBuildTime(literal: String): Long? =
    if (POSITIVE_INTEGER_LITERAL.matches(literal)) {
      literal.toLong().takeIf { it <= MAX_BUILD_TIME }
    } else {
      null
    }

/** A positive whole number of milliseconds, otherwise null. */
internal fun codemagicPatchPositiveMillis(value: Any?): Long? {
  val number = (value as? Number)?.toDouble() ?: return null
  if (number <= 0.0 || number > MAX_SAFE_INTEGER.toDouble() || number != Math.floor(number)) {
    return null
  }
  return number.toLong()
}
