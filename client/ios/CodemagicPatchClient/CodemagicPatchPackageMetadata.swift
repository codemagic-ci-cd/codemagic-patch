import Foundation

/// The deployment an installed package was last served from, or nil when `update.json` names none.
func codemagicPatchPackageDeploymentKey(_ metadata: [String: Any]?) -> String? {
  guard let key = metadata?["deployment_key"] as? String,
        !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
    return nil
  }
  return key
}

/// Moves `metadata` to `deploymentKey` with the `label` and `releaseNotes` that deployment
/// gives the package; `Active` is due again under that key.
func codemagicPatchRestampPackageMetadata(
  _ metadata: inout [String: Any],
  deploymentKey: String,
  label: String,
  releaseNotes: String?
) {
  metadata["deployment_key"] = deploymentKey
  metadata["label"] = label
  metadata["release_notes"] = releaseNotes ?? NSNull()
  metadata.removeValue(forKey: "last_active_reported_at")
}

/**
 Stamps the report time of an `Active` or `Applied` `event` on `metadata` and
 returns whether it did. An event under another key than the package's, or
 without a key on either side, stamps nothing, so a queued event from before a
 restamp cannot hide the new deployment's `Active`.
 */
func codemagicPatchStampMetricReport(
  _ event: [String: Any],
  on metadata: inout [String: Any],
  now: () -> String
) -> Bool {
  let field: String
  switch event["event_name"] as? String {
  case "Active": field = "last_active_reported_at"
  case "Applied": field = "success_reported_at"
  default: return false
  }
  guard let eventKey = codemagicPatchPackageDeploymentKey(event),
        eventKey == codemagicPatchPackageDeploymentKey(metadata) else {
    return false
  }
  metadata[field] = event["emitted_at"] as? String ?? now()
  return true
}
