// Adapted from client/android/src/main/java/io/codemagic/patch/CodemagicPatchBuildRecord.kt
// (Apache-2.0) at the internal monorepo's commit a91334717c3e925095746946c6ce768bf36bb34a
// (CMP-176). The streaming read and the validity rule are unchanged. Two changes,
// documented in specs/UPSTREAM-DIVERGENCE.md: the asset is read from the web directory
// (`assets/public/CodemagicPatchBuild.json`), where the Capacitor writer puts it, not
// from the root of `assets/`; and `read(InputStream)` is its own function, so a test can
// hand it a record of its own.
package io.codemagic.patch

import android.content.Context
import android.util.JsonReader
import android.util.JsonToken
import java.io.InputStream
import java.io.InputStreamReader

/**
 * `buildTime` from the app's `CodemagicPatchBuild.json` asset (specs/build-metadata.md),
 * read at most once per process and only when a caller needs it.
 */
internal object CodemagicPatchBuildRecord {
    /** Always the web directory the binary shipped with, whatever package the WebView serves. */
    private const val ASSET_PATH = "public/CodemagicPatchBuild.json"

    private val lock = Any()

    @Volatile private var loaded = false

    @Volatile private var cached: Long? = null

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

    /** Null for a missing or unreadable asset, like a record without a usable `buildTime`. */
    private fun read(context: Context): Long? =
        try {
            context.assets.open(ASSET_PATH).use { read(it) }
        } catch (_: Exception) {
            null
        }

    fun read(input: InputStream): Long? =
        try {
            JsonReader(InputStreamReader(input, Charsets.UTF_8)).use { readBuildTime(it) }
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
