import CryptoKit
import Foundation

/// `state/embedded-manifest.json`: what the binary-version manifest answered when the
/// manifest at the embedded hash was last missing. While the binary-version answer stays
/// the same, a check asks the binary-version URL alone.
struct CodemagicPatchEmbeddedManifestMemory: Equatable {
    static let relativePath = "state/embedded-manifest.json"

    let deploymentKey: String
    let binaryVersion: String
    let embeddedPackageHash: String
    let status: Int
    /// SHA-256 of the body bytes as received, for a `2xx`; nil otherwise.
    let bodySha256: String?

    func isFor(deploymentKey: String, binaryVersion: String, embeddedPackageHash: String) -> Bool {
        self.deploymentKey == deploymentKey &&
            self.binaryVersion == binaryVersion &&
            self.embeddedPackageHash == embeddedPackageHash
    }

    func sameAnswer(status: Int, bodySha256: String?) -> Bool {
        self.status == status && self.bodySha256 == bodySha256
    }

    func jsonData() throws -> Data {
        let object: [String: Any] = [
            "deployment_key": deploymentKey,
            "binary_version": binaryVersion,
            "embedded_package_hash": embeddedPackageHash,
            "status": status,
            "body_sha256": bodySha256 ?? NSNull()
        ]
        return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }

    static func parse(_ data: Data) -> CodemagicPatchEmbeddedManifestMemory? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let deploymentKey = object["deployment_key"] as? String,
              let binaryVersion = object["binary_version"] as? String,
              let embeddedPackageHash = object["embedded_package_hash"] as? String,
              let statusNumber = object["status"] as? NSNumber,
              CFGetTypeID(statusNumber) != CFBooleanGetTypeID(),
              statusNumber.doubleValue == Double(statusNumber.intValue) else {
            return nil
        }
        let status = statusNumber.intValue
        let digest: String?
        if (200...299).contains(status) {
            guard let value = object["body_sha256"] as? String, CodemagicPatchStorage.isSafePackageHash(value) else {
                return nil
            }
            digest = value
        } else if status == 404, object["body_sha256"] is NSNull {
            digest = nil
        } else {
            return nil
        }
        return CodemagicPatchEmbeddedManifestMemory(
            deploymentKey: deploymentKey,
            binaryVersion: binaryVersion,
            embeddedPackageHash: embeddedPackageHash,
            status: status,
            bodySha256: digest
        )
    }

    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

extension CodemagicPatchStorage {
    func readEmbeddedManifestMemory() -> CodemagicPatchEmbeddedManifestMemory? {
        guard let data = try? Data(contentsOf: url(CodemagicPatchEmbeddedManifestMemory.relativePath)) else {
            return nil
        }
        return CodemagicPatchEmbeddedManifestMemory.parse(data)
    }

    /// Best effort: a memory that cannot be written leaves the next check asking at the hash.
    func writeEmbeddedManifestMemory(_ memory: CodemagicPatchEmbeddedManifestMemory, ifClearGeneration generation: Int) {
        withClearGeneration(generation) {
            guard let data = try? memory.jsonData() else { return }
            try? writeBytes(CodemagicPatchEmbeddedManifestMemory.relativePath, data)
        }
    }

    func deleteEmbeddedManifestMemory(ifClearGeneration generation: Int) {
        withClearGeneration(generation) {
            removeRelative(CodemagicPatchEmbeddedManifestMemory.relativePath)
        }
    }
}
