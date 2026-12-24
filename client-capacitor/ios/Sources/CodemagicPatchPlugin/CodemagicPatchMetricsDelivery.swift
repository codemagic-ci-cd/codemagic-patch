// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/ios/CodemagicPatchModule.swift (Apache-2.0). Keep synchronous network waits off the
// main thread.
import Foundation
import UIKit

/// Delivery runs independently of enqueueing so network retries cannot block new events.
final class CodemagicPatchMetricsDelivery {
    private static let batchLimit = 100
    private static let maxRetryAttempts = 5

    private let queue: CodemagicPatchMetricsQueue
    private let session: URLSession
    // Real production defaults (1s base, 60s cap); overridable so tests can exercise
    // the full retry/backoff/exhaustion path in well under a second instead of the
    // ~30s a real cap would take — see CodemagicPatchMetricsDeliveryTests.swift.
    private let baseRetryInterval: TimeInterval
    private let maxRetryInterval: TimeInterval
    // A dedicated serial queue, not a concurrent one: a concurrent queue would let a
    // delayed retry race a fresh flush, and the retry state below is only ever touched here.
    private let dispatchQueue = DispatchQueue(label: "io.codemagic.patch.metrics")

    private var retryAttempt = 0
    private var retryScheduled = false
    private var backoffUntil: Date?

    init(
        queue: CodemagicPatchMetricsQueue,
        session: URLSession = .shared,
        baseRetryInterval: TimeInterval = 1,
        maxRetryInterval: TimeInterval = 60
    ) {
        self.queue = queue
        self.session = session
        self.baseRetryInterval = baseRetryInterval
        self.maxRetryInterval = maxRetryInterval
    }

    /// The bridge must wait for the write attempt to finish before resolving.
    func enqueue(_ eventJson: String) {
        queue.enqueue(eventJson)
    }

    /// Only foreground entry triggers a flush. Keep blocking network calls off the lifecycle
    /// thread.
    func flushAsync(apiUrl: String) {
        guard !apiUrl.isEmpty else { return }
        let trimmed = apiUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        dispatchQueue.async { [weak self] in
            self?.flush(apiUrl: trimmed)
        }
    }

    private func flush(apiUrl: String) {
        if isRetryDeferred() { return }
        // Clear it here, on the serial queue, whether this call is a fresh foreground-entry
        // flush (where it's already false) or the scheduled retry's own invocation
        // (where this is the "the wait is over" transition) — see scheduleRetry.
        retryScheduled = false

        var events = queue.listPendingForFlush()
        while !events.isEmpty {
            let batch = Array(events.prefix(Self.batchLimit))
            guard sendBatch(apiUrl: apiUrl, batch: batch) else { return }
            events.removeFirst(batch.count)
        }
    }

    /// Returns `false` on a transient failure (a retry was scheduled), `true` otherwise.
    private func sendBatch(apiUrl: String, batch: [CodemagicPatchMetricEvent]) -> Bool {
        guard let url = URL(string: "\(apiUrl)/v1/metrics/events"),
              let body = try? JSONSerialization.data(withJSONObject: ["events": batch.map { $0.envelope }]) else {
            // A malformed URL/body can never succeed on retry — drop this batch rather
            // than spin on it forever.
            batch.forEach(queue.remove)
            return true
        }

        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body

        let semaphore = DispatchSemaphore(value: 0)
        var statusCode: Int?
        var responseData: Data?
        var retryAfter: String?
        var responseError: Error?
        session.dataTask(with: request) { data, response, error in
            if let http = response as? HTTPURLResponse {
                statusCode = http.statusCode
                retryAfter = http.value(forHTTPHeaderField: "Retry-After")
            }
            responseData = data
            responseError = error
            semaphore.signal()
        }.resume()
        semaphore.wait()

        guard responseError == nil, let status = statusCode else {
            // Network error (no response): transient, retry with backoff.
            scheduleRetry(apiUrl: apiUrl, retryAfter: retryAfter)
            return false
        }

        if (200...299).contains(status) {
            acknowledged(batch: batch, data: responseData).forEach(queue.remove)
            resetRetry()
            return true
        }
        if (400...499).contains(status), status != 408, status != 429 {
            // Permanent client error other than the two transient 4xx codes:
            // malformed payloads will not succeed on retry.
            batch.forEach(queue.remove)
            resetRetry()
            return true
        }
        // 408, 429, or 5xx: transient server error, retry with backoff.
        scheduleRetry(apiUrl: apiUrl, retryAfter: retryAfter)
        return false
    }

    /// An absent acknowledgement list accepts the whole batch. An explicit list accepts only
    /// the named events.
    private func acknowledged(batch: [CodemagicPatchMetricEvent], data: Data?) -> [CodemagicPatchMetricEvent] {
        guard let data, !data.isEmpty,
              let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let ids = body["acknowledged_event_ids"] as? [Any] else {
            return batch
        }
        let acknowledgedIds = Set(ids.compactMap { $0 as? String })
        return batch.filter { acknowledgedIds.contains($0.eventId) }
    }

    private func isRetryDeferred() -> Bool {
        guard retryScheduled, let until = backoffUntil else { return false }
        return Date() < until
    }

    private func resetRetry() {
        retryAttempt = 0
        backoffUntil = nil
    }

    /// After the retry budget runs out, leave queued events for the next foreground entry.
    private func scheduleRetry(apiUrl: String, retryAfter: String?) {
        guard retryAttempt < Self.maxRetryAttempts, !retryScheduled else { return }

        let retryAfterSeconds = retryAfter.flatMap { TimeInterval($0) }
        let base = retryAfterSeconds ?? min(maxRetryInterval, baseRetryInterval * pow(2, Double(retryAttempt)))
        let delay = base * (1 + Double.random(in: 0...0.2))
        retryAttempt += 1
        retryScheduled = true
        backoffUntil = Date().addingTimeInterval(delay)

        dispatchQueue.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.flush(apiUrl: apiUrl)
        }
    }
}

extension CodemagicPatchMetricsDelivery {
    /// Flush on native foreground entry, including the first one after launch.
    func observeForegroundEntry(resolvingApiUrl apiUrl: @escaping () -> String?) {
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
            guard let url = apiUrl() else { return }
            self?.flushAsync(apiUrl: url)
        }
    }
}
