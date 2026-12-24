import Capacitor
import Foundation

extension CodemagicPatchPlugin {
    /// Keep HTTP details under error.data. A failed first fetch must include the resolved
    /// deployment key and binary version before JS has that context.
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
