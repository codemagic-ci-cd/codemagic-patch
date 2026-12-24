// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/android/src/main/java/io/codemagic/patch/CodemagicPatchUtil.kt (Apache-2.0).
package io.codemagic.patch

import android.util.Base64
import com.getcapacitor.JSObject
import org.json.JSONObject
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * JSONObject.put removes the key for a Java null. Use JSONObject.NULL to preserve an
 * explicit null on the bridge.
 */
internal fun JSObject.putNullable(
    key: String,
    value: Any?,
): JSObject = put(key, value ?: JSObject.NULL)

internal fun jsObjectOf(map: Map<String, Any?>): JSObject {
    val result = JSObject()
    for ((key, value) in map) {
        result.putNullable(key, value)
    }
    return result
}

internal object CodemagicPatchUtil {
    /** Verify the release JWT with RS256 against the configured public key. */
    fun verifyJwtSignature(
        jwt: String,
        expectedHash: String,
        publicKeyPem: String,
    ): Boolean {
        if (jwt.isBlank() || expectedHash.isBlank() || publicKeyPem.isBlank()) return false
        val parts = jwtParts(jwt)
        if (parts.size != 3) return false

        return try {
            val urlSafeFlags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
            val payload = String(Base64.decode(parts[1], urlSafeFlags), Charsets.UTF_8)
            if (JSONObject(payload).optString("contentHash") != expectedHash) return false

            val keyBytes =
                Base64.decode(
                    publicKeyPem
                        .replace("-----BEGIN PUBLIC KEY-----", "")
                        .replace("-----END PUBLIC KEY-----", "")
                        .replace("\\s".toRegex(), ""),
                    Base64.DEFAULT,
                )
            val publicKey = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(keyBytes))
            val verifier = Signature.getInstance("SHA256withRSA")
            verifier.initVerify(publicKey)
            verifier.update("${parts[0]}.${parts[1]}".toByteArray(Charsets.UTF_8))
            verifier.verify(Base64.decode(parts[2], urlSafeFlags))
        } catch (_: Exception) {
            false
        }
    }

    /** Preserve empty segments so malformed tokens fail consistently across platforms. */
    internal fun jwtParts(jwt: String): List<String> = jwt.split(".")

    fun currentIsoTimestamp(): String {
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        format.timeZone = TimeZone.getTimeZone("UTC")
        return format.format(Date())
    }

    // Match the JS sanitizer because event IDs also serve as queue filenames.
    fun sanitizeEventIdComponent(value: String): String = value.replace(Regex("[^A-Za-z0-9._-]"), "_")

    // Crash-rollback event_id must be unique per (device, package, occurrence) so the
    // server's global dedup on event_id does not collapse fleet-wide rollbacks into a
    // single Failed row. Every dynamic component is sanitized: the id doubles as the
    // on-disk queue filename, so an unsafe character (e.g. a stray "/" ) would otherwise
    // write under a nested path the top-level event scanner never flushes.
    fun crashRollbackEventId(
        deviceId: String,
        packageHash: String,
        failedAt: String,
    ): String =
        "crash-rollback-" +
            "${sanitizeEventIdComponent(deviceId)}-" +
            "${sanitizeEventIdComponent(packageHash)}-" +
            sanitizeEventIdComponent(failedAt)
}
