// Adapted from codemagic-ci-cd/codemagic-patch@f22294f7c2599b79979b8620e5cb6db4bf3bdf0a
// client/ios/CodemagicPatchModule.swift's fetchManifest() (Apache-2.0) — same URL
// construction, parallel meta.json fetch, and primary/fallback 404 handling. Uses plain
// `URLSession` data tasks (matching upstream), synchronised with a semaphore the same
// way this project's own `CodemagicPatchDownloader`/upstream's synchronous iOS style
// already does — safe because Capacitor's own plugin-call dispatch queue is a
// dedicated background queue, never the main thread (verified against
// `CapacitorBridge.swift`'s `dispatchQueue`, a serial queue distinct from
// `DispatchQueue.main`).
import Foundation

final class CodemagicPatchManifestClient {
    /// Mirrors `ManifestFetchResult` (src/definitions.ts) field-for-field, minus
    /// `context` — the plugin assembles that separately, since it needs boot-selection
    /// state this client has no reason to know about.
    struct Result {
        let status: String
        let source: String
        let manifestJson: String?
        let metaJson: String?
    }

    private struct HttpBody {
        let status: Int
        let body: String?
        /// SHA-256 of the body bytes as received, before decoding; nil for a non-`2xx`.
        let bodySha256: String?

        var isSuccess: Bool { (200...299).contains(status) }
    }

    /// What the embedded-manifest memory of one fetch is recorded and looked up under.
    private struct MemoryKey {
        let deploymentKey: String
        let binaryVersion: String
        let clearGeneration: Int
    }

    private let config: CodemagicPatchConfig
    private let storage: CodemagicPatchStorage
    private let session: URLSession
    private let scheduleMetaFetch: (@escaping () -> Void) -> Void

    /// `scheduleMetaFetch` starts the parallel meta.json fetch; the default puts it on
    /// a background queue. Overridable so a test can tell when that fetch has finished,
    /// which nothing else exposes — see CodemagicPatchManifestClientTests.swift.
    init(
        config: CodemagicPatchConfig,
        storage: CodemagicPatchStorage,
        session: URLSession = .shared,
        scheduleMetaFetch: @escaping (@escaping () -> Void) -> Void = { fetch in
            DispatchQueue.global(qos: .utility).async { fetch() }
        }
    ) {
        self.config = config
        self.storage = storage
        self.session = session
        self.scheduleMetaFetch = scheduleMetaFetch
    }

    /// `PROTOCOL.md` § Manifest Path Rule: try the primary path
    /// (`{deploymentKey}/{binaryVersion}/{runningPackageHash}/manifest.json`) when a
    /// package is currently running; on a 404 there (or when there is no running
    /// package to try a primary path for at all), fall back to
    /// `{deploymentKey}/{binaryVersion}/manifest.json`. On the embedded bundle with a
    /// usable embedded hash, the primary path is asked at that hash, unless the memory
    /// says it was missing and the binary-version answer has not changed since.
    /// `meta.json` is fetched in parallel and is informational only — any failure there
    /// yields `nil` and never fails or delays this call (`PROTOCOL-CONFORMANCE.md` M5).
    /// `deploymentKey` replaces the configured key for this fetch and its memory.
    func fetchManifest(
        binaryVersion: String,
        runningPackageHash: String?,
        embeddedPackageHash: String? = nil,
        deploymentKey: String? = nil
    ) throws -> Result {
        let clearGeneration = storage.currentClearGeneration
        let base = config.downloadBaseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let deploymentKey = deploymentKey ?? config.deploymentKey
        let fallbackUrl = "\(base)/\(deploymentKey)/\(binaryVersion)/manifest.json"
        let metaUrl = "\(base)/\(deploymentKey)/meta.json"
        func primaryUrl(_ hash: String) -> String {
            "\(base)/\(deploymentKey)/\(binaryVersion)/\(hash)/manifest.json"
        }

        var metaResult: HttpBody?
        let metaGroup = DispatchGroup()
        metaGroup.enter()
        scheduleMetaFetch { [weak self] in
            metaResult = try? self?.requestSync(metaUrl)
            metaGroup.leave()
        }

        let selected: HttpBody
        let source: String
        if let runningPackageHash {
            let candidate = try requestSync(primaryUrl(runningPackageHash))
            (selected, source) = candidate.status == 404
                ? (try requestSync(fallbackUrl), "binary-version")
                : (candidate, "running-package")
        } else if let embeddedPackageHash {
            (selected, source) = try fetchAtEmbeddedHash(
                embeddedPackageHash,
                primaryUrl: primaryUrl(embeddedPackageHash),
                fallbackUrl: fallbackUrl,
                memoryKey: MemoryKey(deploymentKey: deploymentKey, binaryVersion: binaryVersion, clearGeneration: clearGeneration)
            )
        } else {
            selected = try requestSync(fallbackUrl)
            source = "binary-version"
        }

        // Code-review finding (critical): this used to wait up to metaTimeout (10s)
        // *after* the manifest had already resolved, so a stalled meta.json origin
        // delayed every OTA check by up to 10 extra seconds — directly contradicting
        // this method's own doc comment and PROTOCOL-CONFORMANCE.md's M5 row (both
        // already claimed "never fails or delays this call", which the code didn't
        // actually do). meta.json is informational-only and fetched in parallel
        // specifically so a slow origin can never hold up the manifest path — so this
        // now polls with a zero timeout: use metaResult only if it is *already*
        // available the instant the manifest request completes, otherwise fall back to
        // nil immediately, exactly as an outright meta.json failure already does.
        //
        // Reading metaResult is still safe to do unconditionally here: a
        // DispatchGroup's leave() happens-before any wait() that observes the group
        // reach zero (.success), which `.now()` still relies on — the only case that
        // changed is that a *not-yet-arrived* result is now treated identically to a
        // *timed-out* one (both nil), removing the need to reason about the
        // .timedOut-without-happens-before case this comment used to warn about.
        let metaJson = metaGroup.wait(timeout: .now()) == .success && metaResult?.status == 200
            ? metaResult?.body
            : nil

        if selected.status == 404 {
            return Result(status: "not-found", source: "binary-version", manifestJson: nil, metaJson: metaJson)
        }
        guard selected.isSuccess else {
            throw CodemagicPatchFailure.httpError(
                status: selected.status,
                message: "manifest fetch failed with HTTP \(selected.status)"
            )
        }
        return Result(status: "ok", source: source, manifestJson: selected.body, metaJson: metaJson)
    }

    /// A `404` or `403` at the embedded hash means no manifest there; only this request
    /// reads a `403` that way.
    private func fetchAtEmbeddedHash(
        _ embeddedPackageHash: String,
        primaryUrl: String,
        fallbackUrl: String,
        memoryKey: MemoryKey
    ) throws -> (HttpBody, String) {
        let memory = storage.readEmbeddedManifestMemory().flatMap {
            $0.isFor(
                deploymentKey: memoryKey.deploymentKey,
                binaryVersion: memoryKey.binaryVersion,
                embeddedPackageHash: embeddedPackageHash
            ) ? $0 : nil
        }

        if let memory {
            let fallback = try requestSync(fallbackUrl)
            if memory.sameAnswer(status: fallback.status, bodySha256: fallback.bodySha256) {
                return (fallback, "binary-version")
            }
            // The binary-version answer is already in hand: a failed request at the hash must
            // not lose it. The memory stays, so the next check asks at the hash again.
            guard let primary = try? requestSync(primaryUrl, missingStatuses: [403, 404]) else {
                return (fallback, "binary-version")
            }
            if primary.isSuccess {
                storage.deleteEmbeddedManifestMemory(ifClearGeneration: memoryKey.clearGeneration)
                return (primary, "embedded-package")
            }
            remember(fallback, embeddedPackageHash: embeddedPackageHash, memoryKey: memoryKey)
            return (fallback, "binary-version")
        }

        let primary = try requestSync(primaryUrl, missingStatuses: [403, 404])
        if primary.isSuccess {
            return (primary, "embedded-package")
        }
        let fallback = try requestSync(fallbackUrl)
        remember(fallback, embeddedPackageHash: embeddedPackageHash, memoryKey: memoryKey)
        return (fallback, "binary-version")
    }

    private func remember(_ fallback: HttpBody, embeddedPackageHash: String, memoryKey: MemoryKey) {
        storage.writeEmbeddedManifestMemory(
            CodemagicPatchEmbeddedManifestMemory(
                deploymentKey: memoryKey.deploymentKey,
                binaryVersion: memoryKey.binaryVersion,
                embeddedPackageHash: embeddedPackageHash,
                status: fallback.status,
                bodySha256: fallback.bodySha256
            ),
            ifClearGeneration: memoryKey.clearGeneration
        )
    }

    /// Any `2xx` and the `missingStatuses` are answers; every other status throws.
    private func requestSync(_ urlString: String, missingStatuses: Set<Int> = [404]) throws -> HttpBody {
        guard let url = URL(string: urlString) else {
            throw CodemagicPatchFailure.httpError(status: 0, message: "invalid manifest URL: \(urlString)")
        }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "GET"

        let semaphore = DispatchSemaphore(value: 0)
        var httpBody: HttpBody?
        var requestError: Error?

        session.dataTask(with: request) { data, response, error in
            defer { semaphore.signal() }
            if let error = error {
                requestError = error
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if missingStatuses.contains(status) {
                httpBody = HttpBody(status: status, body: nil, bodySha256: nil)
                return
            }
            if !(200...299).contains(status) {
                requestError = CodemagicPatchFailure.httpError(
                    status: status,
                    message: CodemagicPatchFailure.storageErrorMessage(CodemagicPatchFailure.readErrorBody(data: data))
                )
                return
            }
            // Decoded with replacement, so a `2xx` always has a manifest string; the
            // digest is of the bytes as received.
            let bytes = data ?? Data()
            httpBody = HttpBody(
                status: status,
                // swiftlint:disable:next optional_data_string_conversion
                body: String(decoding: bytes, as: UTF8.self),
                bodySha256: CodemagicPatchEmbeddedManifestMemory.sha256Hex(bytes)
            )
        }.resume()

        semaphore.wait()
        if let requestError = requestError {
            throw requestError
        }
        guard let httpBody = httpBody else {
            throw CodemagicPatchFailure.httpError(status: 0, message: "no response for \(urlString)")
        }
        return httpBody
    }
}
