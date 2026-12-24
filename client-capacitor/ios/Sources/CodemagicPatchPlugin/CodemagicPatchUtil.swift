// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/ios/CodemagicPatchUtil.swift (Apache-2.0). `positiveMillis` is ported from
// client/ios/CodemagicPatchClient/CodemagicPatchUtil.swift at the internal monorepo's commit
// a91334717c3e925095746946c6ce768bf36bb34a (CMP-176).
import Foundation
import Security

enum CodemagicPatchUtil {
    /// Verify the release JWT with RS256 against the configured public key.
    static func verifyJwtSignature(jwt: String, expectedHash: String, publicKeyPem: String) -> Bool {
        guard !jwt.isEmpty, !expectedHash.isEmpty, !publicKeyPem.isEmpty else { return false }

        let parts = jwtParts(from: jwt)
        guard parts.count == 3,
              let payloadData = base64UrlDecode(parts[1]),
              let signatureData = base64UrlDecode(parts[2]),
              let payload = try? JSONSerialization.jsonObject(with: payloadData) as? [String: Any],
              payload["contentHash"] as? String == expectedHash,
              let publicKey = publicKey(fromPem: publicKeyPem) else {
            return false
        }

        let signedData = Data("\(parts[0]).\(parts[1])".utf8)
        return SecKeyVerifySignature(
            publicKey,
            .rsaSignatureMessagePKCS1v15SHA256,
            signedData as CFData,
            signatureData as CFData,
            nil
        )
    }

    /// A positive whole number of milliseconds from JSON, otherwise nil.
    static func positiveMillis(_ value: Any?) -> Int64? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID() else {
            return nil
        }
        let millis = number.doubleValue
        guard millis > 0, millis <= 9_007_199_254_740_991, millis.rounded(.down) == millis else {
            return nil
        }
        return Int64(millis)
    }

    static func currentIsoTimestamp() -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: Date())
    }

    /// Match the JS sanitizer because event IDs also serve as queue filenames.
    static func sanitizeEventIdComponent(_ value: String) -> String {
        value.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
    }

    /// Crash-rollback event_id must be unique per (device, package, occurrence) so the
    /// server's global dedup on event_id does not collapse fleet-wide rollbacks into a
    /// single Failed row. Every dynamic component is sanitized: the id doubles as the
    /// on-disk queue filename, so an unsafe character (e.g. a stray "/") would otherwise
    /// write under a nested path the top-level event scanner never flushes.
    static func crashRollbackEventId(deviceId: String, packageHash: String, failedAt: String) -> String {
        let device = sanitizeEventIdComponent(deviceId)
        let hash = sanitizeEventIdComponent(packageHash)
        let failed = sanitizeEventIdComponent(failedAt)
        return "crash-rollback-\(device)-\(hash)-\(failed)"
    }

    /// Preserve empty segments so malformed tokens fail consistently across platforms.
    static func jwtParts(from jwt: String) -> [String] {
        jwt.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    }

    private static func base64UrlDecode(_ value: String) -> Data? {
        var normalized = value
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padding = normalized.count % 4
        if padding > 0 {
            normalized.append(String(repeating: "=", count: 4 - padding))
        }
        return Data(base64Encoded: normalized)
    }

    /// `CodemagicPatchPublicKey` is a standard SPKI PEM (`-----BEGIN PUBLIC KEY-----`),
    /// the format the CLI's own signer's counterpart public key export produces.
    private static func publicKey(fromPem pem: String) -> SecKey? {
        let body = pem
            .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
            .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
            .replacingOccurrences(of: "\\s", with: "", options: .regularExpression)

        guard let data = Data(base64Encoded: body) else { return nil }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
            kSecAttrKeyClass as String: kSecAttrKeyClassPublic,
            kSecAttrKeySizeInBits as String: 2048
        ]
        return SecKeyCreateWithData(data as CFData, attributes as CFDictionary, nil)
    }
}
