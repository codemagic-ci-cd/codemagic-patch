// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/ios/CodemagicPatchModule.swift (Apache-2.0).
import Foundation

/// One committed WAL entry, resolved from disk for a flush attempt.
struct CodemagicPatchMetricEvent {
    let url: URL
    let eventId: String
    let envelope: [String: Any]
}

/// Only final download outcomes consume the failure budget. Preserve unknown failure reasons.
final class CodemagicPatchMetricsQueue {
    private static let maxQueueSize = 100
    private static let retentionSeconds: TimeInterval = 7 * 24 * 60 * 60

    private let storage: CodemagicPatchStorage

    init(storage: CodemagicPatchStorage) {
        self.storage = storage
    }

    /// Persist before sending. A failed write may drop a metric but must never fail the SDK
    /// operation.
    func enqueue(_ eventJson: String) {
        guard let data = eventJson.data(using: .utf8),
              let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let eventId = event["event_id"] as? String, isSafeEventId(eventId) else {
            return
        }
        try? CodemagicPatchDownloadFailureBudget.persist(event, storage: storage) { committed in
            if event["retryable_download"] != nil {
                let id = committed["event_id"] as? String ?? eventId
                try storage.writeJson("events/\(id).json", committed)
            } else {
                try storage.writeBytes("events/\(eventId).json", data)
            }
        }
        applyMetricMetadataSideEffect(event)
        storage.enforceEventQueueCap(maxEvents: Self.maxQueueSize)
    }

    /// Prune expired or corrupt records at flush time.
    func listPendingForFlush() -> [CodemagicPatchMetricEvent] {
        let dir = storage.root.appendingPathComponent("events", isDirectory: true)
        let files = (try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        )) ?? []
        let cutoff = Date().addingTimeInterval(-Self.retentionSeconds)

        let sorted = files
            .filter { $0.pathExtension == "json" }
            .sorted { modificationDate(of: $0) < modificationDate(of: $1) }

        return sorted.compactMap { url in
            if modificationDate(of: url) < cutoff {
                try? FileManager.default.removeItem(at: url)
                return nil
            }
            guard let data = try? Data(contentsOf: url),
                  let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let eventId = envelope["event_id"] as? String, isSafeEventId(eventId) else {
                try? FileManager.default.removeItem(at: url)
                return nil
            }
            return CodemagicPatchMetricEvent(url: url, eventId: eventId, envelope: envelope)
        }
    }

    /// Use the storage layer's deletion semantics for a missing queue file.
    func remove(_ event: CodemagicPatchMetricEvent) {
        storage.removeItemDurably(at: event.url)
    }

    private func modificationDate(of url: URL) -> Date {
        (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
    }

    private func isSafeEventId(_ eventId: String) -> Bool {
        guard !eventId.isEmpty else { return false }
        return eventId.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil
    }

    /// Persist Applied and Active timestamps for deduplication across launches. Keep the
    /// legacy success_reported_at key and ignore reports queued under a previous deployment.
    private func applyMetricMetadataSideEffect(_ event: [String: Any]) {
        guard let eventName = event["event_name"] as? String,
              eventName == "Active" || eventName == "Applied",
              let packageHash = event["target_package_hash"] as? String,
              CodemagicPatchStorage.isSafePackageHash(packageHash),
              var metadata = storage.readJson("packages/\(packageHash)/update.json"),
              let deploymentKey = event["deployment_key"] as? String,
              deploymentKey == metadata["deployment_key"] as? String else {
            return
        }

        let emittedAt = event["emitted_at"] as? String ?? CodemagicPatchUtil.currentIsoTimestamp()
        if eventName == "Active" {
            metadata["last_active_reported_at"] = emittedAt
        } else {
            metadata["success_reported_at"] = emittedAt
        }
        try? storage.writeJson("packages/\(packageHash)/update.json", metadata)
    }
}

/// Native must record crash rollbacks because the failed package may never reach JavaScript.
enum CodemagicPatchCrashRollbackEvent {
    static func envelope(
        binaryVersion: String,
        deviceId: String,
        deploymentKey: String,
        packageHash: String,
        failedAt: String
    ) -> String? {
        let eventId = CodemagicPatchUtil.crashRollbackEventId(deviceId: deviceId, packageHash: packageHash, failedAt: failedAt)
        let envelope: [String: Any] = [
            "event_id": eventId,
            "event_name": "Failed",
            "emitted_at": failedAt,
            "device_id": deviceId,
            "deployment_key": deploymentKey,
            "binary_version": binaryVersion,
            "running_package_hash": NSNull(),
            "target_package_hash": packageHash,
            "platform": "capacitor",
            "attributes": [
                "reason": "install_fail",
                "failure_subtype": "crash_rollback"
            ]
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: envelope) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }
}
