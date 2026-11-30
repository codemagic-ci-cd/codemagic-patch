import CryptoKit
import Foundation

/**
 What the binary-version manifest answered when the manifest at the embedded hash
 was last missing (`state/embedded-manifest.json`). While the binary-version answer
 stays the same, the device does not ask at the embedded hash again.
 */
struct CodemagicPatchEmbeddedManifestMemory: Equatable {
  static let relativePath = "state/embedded-manifest.json"

  let deploymentKey: String
  let binaryVersion: String
  let embeddedPackageHash: String
  let status: Int
  /// SHA-256 of the body bytes for a 2xx, nil otherwise.
  let bodySha256: String?

  /// The answer to remember, or nil for a status that is not remembered.
  init?(
    deploymentKey: String,
    binaryVersion: String,
    embeddedPackageHash: String,
    status: Int,
    body: Data?
  ) {
    let digest: String?
    if (200...299).contains(status) {
      digest = codemagicPatchSha256Hex(body ?? Data())
    } else if status == 404 {
      digest = nil
    } else {
      return nil
    }
    self.deploymentKey = deploymentKey
    self.binaryVersion = binaryVersion
    self.embeddedPackageHash = embeddedPackageHash
    self.status = status
    self.bodySha256 = digest
  }

  init?(json: [String: Any]) {
    guard let deploymentKey = json["deployment_key"] as? String,
          let binaryVersion = json["binary_version"] as? String,
          let embeddedPackageHash = json["embedded_package_hash"] as? String,
          let statusNumber = json["status"] as? NSNumber,
          CFGetTypeID(statusNumber) != CFBooleanGetTypeID(),
          statusNumber.doubleValue == Double(statusNumber.intValue) else {
      return nil
    }
    let status = statusNumber.intValue
    let digest: String?
    if (200...299).contains(status) {
      guard let value = json["body_sha256"] as? String, CodemagicPatchStorage.isSafePackageHash(value) else {
        return nil
      }
      digest = value
    } else if status == 404, json["body_sha256"] is NSNull {
      digest = nil
    } else {
      return nil
    }
    self.deploymentKey = deploymentKey
    self.binaryVersion = binaryVersion
    self.embeddedPackageHash = embeddedPackageHash
    self.status = status
    self.bodySha256 = digest
  }

  var json: [String: Any] {
    [
      "deployment_key": deploymentKey,
      "binary_version": binaryVersion,
      "embedded_package_hash": embeddedPackageHash,
      "status": status,
      "body_sha256": bodySha256 as Any? ?? NSNull()
    ]
  }
}

func codemagicPatchSha256Hex(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
