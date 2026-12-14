import Capacitor
import Foundation

/// Extracted out of `CodemagicPatchPlugin` itself purely to stay under SwiftLint's
/// `type_body_length` limit (the same reason `CodemagicPatchCrashRollbackEvent` and
/// `CodemagicPatchMetricsDelivery.observeForegroundEntry` were split out in Phase 5) —
/// this is still plugin-bridging glue, not domain logic, so it stays an extension of
/// the plugin class rather than moving to its own type.
extension CodemagicPatchPlugin {
    /// Shared HTTP-failure rejection for `fetchManifest`/`downloadUpdate`: carries the
    /// HTTP status/message under `error.data.detail_code`/`detail_message`
    /// (`src/protocol/failurePayload.ts`'s `networkFailurePayload`) — verified against
    /// Capacitor's actual bridge, `PluginCallResult.swift`'s error nesting (see
    /// specs/UPSTREAM-DIVERGENCE.md's "Native rejection detail" row).
    ///
    /// `context` merges additional string fields onto the same `data` object —
    /// `fetchManifest()` uses this to carry `deployment_key` (the key the fetch used) and
    /// `binary_version` onto a *rejected* call too, not just a resolved one:
    /// `state.binaryVersion` (src/protocol/runtime.ts) has no other source before a
    /// manifest fetch first succeeds, and a `Failed(reason=network)` event with a blank
    /// `deployment_key` is silently dropped by the server's required-field validation.
    func rejectNetworkError(_ call: CAPPluginCall, method: String, error: Error, context: [String: Any] = [:]) {
        var data: [String: Any] = [
            CodemagicPatchFailure.detailCodeKey: CodemagicPatchFailure.httpStatusCode(error),
            CodemagicPatchFailure.detailMessageKey: error.localizedDescription
        ]
        if method == "downloadUpdate", CodemagicPatchFailure.isRetryableDownloadError(error) {
            data["retryable_download"] = "true"
        }
        for (key, value) in context {
            data[key] = value
        }
        call.reject("CodemagicPatch.\(method)() failed: \(error.localizedDescription)", "NETWORK_ERROR", error, data)
    }
}
