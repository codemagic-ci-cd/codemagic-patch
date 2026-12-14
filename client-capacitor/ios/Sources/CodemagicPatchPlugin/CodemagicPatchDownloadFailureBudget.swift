// Mirrors the React Native SDK’s CodemagicPatchDownloadFailureBudget (Apache-2.0).
import Foundation

enum CodemagicPatchDownloadFailureBudget {
    private static let path = "state/download-failures.json"
    private static let threshold = 3

    private static let lock = NSLock()

    static func persist(
        _ record: [String: Any],
        storage: CodemagicPatchStorage,
        write: ([String: Any]) throws -> Void
    ) throws {
        var event = record
        let retryable = event.removeValue(forKey: "retryable_download") as? Bool == true
        let attributes = event["attributes"] as? [String: Any]
        let name = event["event_name"] as? String
        let downloadFailure = name == "Failed" && attributes?["status"] as? String == "download"
        let deliveryType = attributes?["delivery_type"] as? String
        let recovered = (name == "Downloaded" && deliveryType == "full_bundle")
            || (name == "Ready" && deliveryType == "patch")
        guard downloadFailure || recovered,
              let key = event["deployment_key"] as? String, !key.isEmpty,
              let binary = event["binary_version"] as? String, !binary.isEmpty,
              let hash = event["target_package_hash"] as? String, !hash.isEmpty else {
            try write(event)
            return
        }

        lock.lock()
        defer { lock.unlock() }
        let scope = "\(key.utf8.count):\(key)\(binary.utf8.count):\(binary)\(hash)"
        var streaks = storage.readJson(path) ?? [:]
        guard downloadFailure && retryable else {
            if streaks.removeValue(forKey: scope) != nil { try? storage.writeJson(path, streaks) }
            try write(event)
            return
        }

        let streak = streaks[scope] as? [String: Any]
        let count = streak?["count"] as? Int ?? 0
        guard count < threshold else { return }
        // A crash after the event write but before the count write can replay this ID.
        let reportID = (streak?["id"] as? String).flatMap(UUID.init(uuidString:)) ?? UUID()
        if count + 1 == threshold {
            let id = "Failed-\(reportID.uuidString)"
            event["event_id"] = id
            if storage.readJson("events/\(id).json") == nil { try write(event) }
        }
        streaks[scope] = ["count": count + 1, "id": reportID.uuidString]
        try storage.writeJson(path, streaks)
    }
}
