import Foundation
import React
import UIKit

// `public` so the class symbol is exported from this module: under Swift Package
// Manager, CodemagicPatchModule.mm (the CodemagicPatchModuleBridge target) is
// compiled separately and links against _OBJC_CLASS_$_CodemagicPatchModule. Under
// CocoaPods both live in one module and the keyword changes nothing.
@objc(CodemagicPatchModule)
public class CodemagicPatchModule: NSObject {
  @objc var bridge: RCTBridge?

  private let storage = CodemagicPatchStorage.shared
  private let downloader = CodemagicPatchDownloader(storage: CodemagicPatchStorage.shared)
  private let installer = CodemagicPatchPackageInstaller(storage: CodemagicPatchStorage.shared)
  private var metricsRetryAttempt = 0
  private var metricsRetryScheduled = false
  private var metricsBackoffUntil: Date?

  override init() {
    super.init()
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleForegroundEntry),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )
    if UIApplication.shared.applicationState == .active {
      codemagicPatchMetricsQueue.async { [weak self] in
        self?.flushMetricEvents()
      }
    }
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  private func runOnIo(
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock,
    rejectCode: String = "INTEGRITY_ERROR",
    _ work: @escaping () throws -> Any?
  ) {
    codemagicPatchIoQueue.async {
      do {
        resolve(try work() ?? NSNull())
      } catch {
        reject(rejectCode, error.localizedDescription, error)
      }
    }
  }

  private func runOnNetwork(
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock,
    rejectCode: String = "INTEGRITY_ERROR",
    _ work: @escaping () throws -> Any?
  ) {
    codemagicPatchNetworkQueue.async {
      do {
        resolve(try work() ?? NSNull())
      } catch {
        self.rejectClassified(reject, code: rejectCode, message: error.localizedDescription, error: error)
      }
    }
  }

  /**
   Rejects with the SDK's public error code while carrying the failed response's
   HTTP status in userInfo, so JS can build the metric payload without changing
   what host apps catch.
   */
  private func rejectClassified(
    _ reject: @escaping RCTPromiseRejectBlock,
    code: String,
    message: String,
    error: Error,
    retryableDownload: Bool = false
  ) {
    let nsError = error as NSError
    var userInfo: [String: Any] = [
      NSLocalizedDescriptionKey: message,
      CodemagicPatchFailure.detailCodeKey: CodemagicPatchFailure.httpStatusCode(error),
      // The raw platform text, without the caller's URL prefix: `message` is
      // for a developer reading one rejection, this is what the metric
      // payload groups on.
      CodemagicPatchFailure.detailMessageKey: error.localizedDescription
    ]
    if retryableDownload { userInfo["retryable_download"] = "true" }
    reject(code, message, NSError(domain: nsError.domain, code: nsError.code, userInfo: userInfo))
  }

  @objc
  func getBootState(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      self.prepareBootState()
      guard let binaryVersion = self.binaryVersionOrNil() else {
        return self.embeddedBootState()
      }
      let state = self.storage.readState()
      let failedHash = state.failedInstall?.packageHash
      let pendingHash = state.pending?.packageHash
      let pending = pendingHash.flatMap {
        $0 == failedHash || !self.isBootEligible($0, binaryVersion: binaryVersion) ? nil : $0
      }
      let currentHash = state.current?.packageHash
      let current = currentHash.flatMap {
        self.isBootEligible($0, binaryVersion: binaryVersion) ? $0 : nil
      }
      let running = self.nativeBootPackageHash(binaryVersion: binaryVersion)
      let source = running != nil && running == pending ? "pending" : (running != nil && running == current ? "current" : "embedded")
      return [
        "bootSource": source,
        "runningPackageHash": running as Any? ?? NSNull(),
        "confirmedPackageHash": current as Any? ?? NSNull(),
        "pendingPackageHash": pending as Any? ?? NSNull(),
        "previousPackageHash": state.previous?.packageHash as Any? ?? NSNull(),
        "failedInstall": self.failedInstall() as Any? ?? NSNull(),
        // Android-only: iOS exposes no API for why the previous process died.
        "androidPreviousProcessExit": NSNull()
      ]
    }
  }

  @objc
  func fetchManifest(_ request: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let requestedKey = (request["deploymentKey"] as? String).flatMap {
      $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0
    }
    runOnNetwork(resolve: resolve, reject: reject, rejectCode: "NETWORK_ERROR") {
      // Capture boot/config context on the io queue so it cannot interleave with
      // lifecycle mutations (Spec §Thread Safety); only the network I/O below
      // runs on the network queue.
      let snapshot: ManifestCheckSnapshot = codemagicPatchIoQueueSync {
        let deploymentKey = requestedKey ?? self.config("CodemagicPatchDeploymentKey")
        let binaryVersion = self.binaryVersionOrNil()
        let runningHash = binaryVersion.flatMap { self.nativeBootPackageHash(binaryVersion: $0) }
        let context: [String: Any] = [
          "deploymentKey": deploymentKey,
          "binaryVersion": binaryVersion as Any? ?? NSNull(),
          "buildTime": CodemagicPatchBuildRecord.buildTime.map { NSNumber(value: Double($0)) } as Any? ?? NSNull(),
          "runningPackageHash": runningHash as Any? ?? NSNull(),
          "embeddedPackageHash": NSNull(),
          "deviceId": self.getOrCreateDeviceId(),
          "publicKeyConfigured": !self.config("CodemagicPatchPublicKey").isEmpty
        ]
        let memory = runningHash == nil
          ? self.storage.readJson(CodemagicPatchEmbeddedManifestMemory.relativePath)
            .flatMap(CodemagicPatchEmbeddedManifestMemory.init(json:))
          : nil
        return ManifestCheckSnapshot(
          deploymentKey: deploymentKey,
          binaryVersion: binaryVersion,
          runningHash: runningHash,
          context: context,
          memory: memory,
          clearGeneration: self.storage.clearGeneration
        )
      }
      var context = snapshot.context
      guard let binaryVersion = snapshot.binaryVersion else {
        return [
          "status": "not-found",
          "source": "binary-version",
          "manifestJson": NSNull(),
          "metaJson": NSNull(),
          "context": context
        ]
      }
      let deploymentKey = snapshot.deploymentKey
      let base = self.config("CodemagicPatchDownloadBaseUrl").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
      let metaUrl = "\(base)/\(deploymentKey)/meta.json"
      let fallback = "\(base)/\(deploymentKey)/\(binaryVersion)/manifest.json"
      let primaryUrl = { (hash: String) in "\(base)/\(deploymentKey)/\(binaryVersion)/\(hash)/manifest.json" }

      func result(_ response: ManifestResponse, source: String, meta: String?) -> [String: Any] {
        [
          "status": response.status == 404 ? "not-found" : "ok",
          "source": source,
          "manifestJson": response.status == 404 ? NSNull() : response.text as Any,
          "metaJson": meta as Any? ?? NSNull(),
          "context": context
        ]
      }

      if let runningHash = snapshot.runningHash {
        let (meta, candidateResult) = self.getWithMeta(metaUrl, primaryUrl(runningHash))
        let candidate = try candidateResult.get()
        let usedFallback = candidate.status == 404
        let selected = usedFallback ? try self.get(fallback) : candidate
        try self.requireManifestStatus(selected)
        return result(selected, source: usedFallback ? "binary-version" : "running-package", meta: meta)
      }

      guard let embeddedHash = CodemagicPatchBuildRecord.embeddedPair?.packageHash else {
        let (meta, fallbackResult) = self.getWithMeta(metaUrl, fallback)
        let selected = try fallbackResult.get()
        try self.requireManifestStatus(selected)
        return result(selected, source: "binary-version", meta: meta)
      }
      context["embeddedPackageHash"] = embeddedHash

      // A `404` or `403` at the embedded hash means no manifest there. The memory
      // holds the binary-version answer of that time: while it stays the same, the
      // embedded hash is not asked again.
      let rememberedAnswer = snapshot.memory.flatMap {
        $0.deploymentKey == deploymentKey && $0.binaryVersion == binaryVersion && $0.embeddedPackageHash == embeddedHash ? $0 : nil
      }
      func answer(_ response: ManifestResponse) -> CodemagicPatchEmbeddedManifestMemory? {
        CodemagicPatchEmbeddedManifestMemory(
          deploymentKey: deploymentKey,
          binaryVersion: binaryVersion,
          embeddedPackageHash: embeddedHash,
          status: response.status,
          body: response.data
        )
      }
      func isMissing(_ response: ManifestResponse) -> Bool {
        response.status == 404 || response.status == 403
      }

      if let rememberedAnswer = rememberedAnswer {
        let (meta, fallbackResult) = self.getWithMeta(metaUrl, fallback)
        let fallbackResponse = try fallbackResult.get()
        try self.requireManifestStatus(fallbackResponse)
        let currentAnswer = answer(fallbackResponse)
        if currentAnswer == rememberedAnswer {
          return result(fallbackResponse, source: "binary-version", meta: meta)
        }
        // The binary-version answer is already in hand: a failed request at the hash must
        // not lose it. The memory stays, so the next check asks at the hash again.
        guard let primaryResponse = try? self.get(primaryUrl(embeddedHash)),
              (200...299).contains(primaryResponse.status) || isMissing(primaryResponse) else {
          return result(fallbackResponse, source: "binary-version", meta: meta)
        }
        if (200...299).contains(primaryResponse.status) {
          self.storeEmbeddedManifestMemory(nil, ifClearGeneration: snapshot.clearGeneration)
          return result(primaryResponse, source: "embedded-package", meta: meta)
        }
        self.storeEmbeddedManifestMemory(currentAnswer, ifClearGeneration: snapshot.clearGeneration)
        return result(fallbackResponse, source: "binary-version", meta: meta)
      }

      let (meta, primaryResult) = self.getWithMeta(metaUrl, primaryUrl(embeddedHash))
      let primaryResponse = try primaryResult.get()
      if (200...299).contains(primaryResponse.status) {
        return result(primaryResponse, source: "embedded-package", meta: meta)
      }
      guard isMissing(primaryResponse) else {
        throw self.httpStatusError(primaryResponse.status)
      }
      let fallbackResponse = try self.get(fallback)
      try self.requireManifestStatus(fallbackResponse)
      self.storeEmbeddedManifestMemory(answer(fallbackResponse), ifClearGeneration: snapshot.clearGeneration)
      return result(fallbackResponse, source: "binary-version", meta: meta)
    }
  }

  private struct ManifestCheckSnapshot {
    let deploymentKey: String
    let binaryVersion: String?
    let runningHash: String?
    let context: [String: Any]
    let memory: CodemagicPatchEmbeddedManifestMemory?
    let clearGeneration: Int
  }

  private struct ManifestResponse {
    let status: Int
    let data: Data?

    /// Bytes that are not valid UTF-8 are replaced, so a 2xx always has a string.
    var text: String { String(decoding: data ?? Data(), as: UTF8.self) }
  }

  /// Writes, or deletes for nil, the embedded manifest memory on the I/O queue,
  /// unless `clearUpdatesForTests()` ran since the check began. A failed write is
  /// left for the next check.
  private func storeEmbeddedManifestMemory(
    _ memory: CodemagicPatchEmbeddedManifestMemory?,
    ifClearGeneration generation: Int
  ) {
    codemagicPatchIoQueueSync {
      guard self.storage.clearGeneration == generation else { return }
      if let memory = memory {
        try? self.storage.writeJson(CodemagicPatchEmbeddedManifestMemory.relativePath, memory.json)
      } else {
        self.storage.removeRelative(CodemagicPatchEmbeddedManifestMemory.relativePath)
      }
    }
  }

  private func requireManifestStatus(_ response: ManifestResponse) throws {
    guard response.status == 404 || (200...299).contains(response.status) else {
      throw httpStatusError(response.status)
    }
  }

  private func httpStatusError(_ status: Int) -> NSError {
    NSError(
      domain: "CodemagicPatch",
      code: status,
      userInfo: [NSLocalizedDescriptionKey: "HTTP \(status)"]
    )
  }

  /// Fetches meta.json and one manifest concurrently. The data tasks run on
  /// URLSession's own queue, not this serial network queue, so waiting here
  /// cannot deadlock. Meta is fire-and-forget: a body only for a `200`.
  private func getWithMeta(
    _ metaUrl: String,
    _ manifestUrl: String
  ) -> (meta: String?, manifest: Result<ManifestResponse, Error>) {
    let group = DispatchGroup()
    var metaResult: Result<ManifestResponse, Error>?
    var manifestResult: Result<ManifestResponse, Error>?
    getAsync(metaUrl, into: group) { metaResult = $0 }
    getAsync(manifestUrl, into: group) { manifestResult = $0 }
    group.wait()
    var meta: String?
    if case let .success(value)? = metaResult, value.status == 200 {
      meta = value.text
    }
    return (meta, manifestResult!)
  }

  @objc
  func getDeviceId(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      self.getOrCreateDeviceId()
    }
  }

  @objc
  func getPackageMetadata(_ packageHash: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      guard CodemagicPatchStorage.isSafePackageHash(packageHash),
            let metadata = self.storage.readJson("packages/\(packageHash)/update.json"),
            metadata["package_hash"] as? String == packageHash else {
        return NSNull()
      }
      return metadata
    }
  }

  @objc
  func enqueueMetricEvent(_ eventJson: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    codemagicPatchIoQueue.async {
      self.commitMetricEvent(eventJson)
      resolve(nil)
    }
  }

  @objc
  func downloadUpdate(_ request: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    codemagicPatchNetworkQueue.async {
      var requestedUrlString = ""
      do {
        guard let hash = request["packageHash"] as? String,
              let artifactType = request["artifactType"] as? String,
              let urlString = request["url"] as? String,
              let url = URL(string: urlString) else {
          throw NSError(domain: "CodemagicPatch", code: 1, userInfo: [NSLocalizedDescriptionKey: "invalid download request"])
        }
        requestedUrlString = urlString
        guard let deploymentKey = request["deploymentKey"] as? String,
              !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
          throw NSError(domain: "CodemagicPatch", code: 1, userInfo: [NSLocalizedDescriptionKey: "deploymentKey is required"])
        }
        guard CodemagicPatchStorage.isSafePackageHash(hash), artifactType == "patch" || artifactType == "full_bundle" else {
          throw NSError(domain: "CodemagicPatch", code: 1, userInfo: [NSLocalizedDescriptionKey: "invalid download request"])
        }
        guard let binaryVersion = self.binaryVersionOrNil() else {
          throw NSError(domain: "CodemagicPatch", code: 1, userInfo: [NSLocalizedDescriptionKey: "binary version unavailable"])
        }
        let patchBase: CodemagicPatchDownloader.PatchBase?
        if let runningHash = self.nativeBootPackageHash(binaryVersion: binaryVersion) {
          patchBase = .package(runningHash)
        } else if artifactType == "patch", let embeddedHash = CodemagicPatchBuildRecord.embeddedPair?.packageHash {
          patchBase = .embedded(embeddedHash)
        } else {
          patchBase = nil
        }
        let req = CodemagicPatchDownloader.Request(
          packageHash: hash,
          artifactType: artifactType,
          url: url,
          deploymentKey: deploymentKey,
          expectedBytes: (request["expectedBytes"] as? NSNumber)?.int64Value,
          metadata: request["metadata"] as? [String: Any] ?? [:],
          patchBase: patchBase
        )
        let totalForProgress = req.expectedBytes.flatMap { $0 > 0 ? $0 : nil } ?? 0
        try self.downloader.download(request: req) { receivedBytes in
          self.emitDownloadProgress(
            packageHash: hash,
            artifactType: artifactType,
            totalBytes: totalForProgress,
            receivedBytes: receivedBytes
          )
        }
        resolve(nil)
      } catch {
        let prefix = requestedUrlString.isEmpty ? "" : "\(requestedUrlString): "
        self.rejectClassified(
          reject,
          code: "NETWORK_ERROR",
          message: "\(prefix)\(error.localizedDescription)",
          error: error,
          retryableDownload: CodemagicPatchFailure.isRetryableDownloadError(error)
        )
      }
    }
  }

  @objc
  func installUpdate(_ request: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    codemagicPatchIoQueue.async {
      do {
        guard let hash = request["packageHash"] as? String else {
          throw NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: "download record missing"])
        }
        guard let deploymentKey = request["deploymentKey"] as? String,
              !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
          throw NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: "deploymentKey is required"])
        }
        guard let binaryVersion = self.binaryVersionOrNil() else {
          throw NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: "binary version unavailable"])
        }
        try self.installer.install(
          CodemagicPatchPackageInstaller.InstallContext(
            packageHash: hash,
            binaryVersion: binaryVersion,
            deploymentKey: deploymentKey,
            runningPackageHash: self.nativeBootPackageHash(binaryVersion: binaryVersion),
            embeddedFilesDirectory: Bundle.main.bundleURL
          )
        )
        resolve(NSNull())
      } catch let error as CodemagicPatchDownloadSupersededError {
        reject("NOT_DOWNLOADED", error.localizedDescription, error)
      } catch {
        reject("INTEGRITY_ERROR", error.localizedDescription, error)
      }
    }
  }

  @objc
  func confirmPendingUpdate(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      try self.installer.confirmPending()
      return nil
    }
  }

  @objc
  func setPackageDeploymentKey(_ request: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      guard let hash = request["packageHash"] as? String,
            CodemagicPatchStorage.isSafePackageHash(hash),
            let deploymentKey = request["deploymentKey"] as? String,
            !deploymentKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: "invalid deployment key request"])
      }
      guard var metadata = self.storage.packageMetadata(hash),
            metadata["package_hash"] as? String == hash else {
        throw NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: "package metadata missing"])
      }
      codemagicPatchRestampPackageMetadata(&metadata, deploymentKey: deploymentKey)
      try self.storage.writeJson("packages/\(hash)/update.json", metadata)
      return nil
    }
  }

  @objc
  func discardPendingUpdate(_ request: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      guard let hash = request["packageHash"] as? String else {
        throw NSError(domain: "CodemagicPatch", code: 2, userInfo: [NSLocalizedDescriptionKey: "packageHash is required"])
      }
      var state = self.storage.readState()
      if state.discardPending(hash) {
        try self.storage.writeState(state)
      }
      return nil
    }
  }

  @objc
  func stageEmbeddedRevert(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      self.installer.stageEmbeddedRevert()
      return nil
    }
  }

  @objc
  func clearUpdatesForTests(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      self.installer.clearForTests()
      return nil
    }
  }

  @objc
  func reloadBundle(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      if let bundleURL = CodemagicPatch.bundleURL() {
        RCTReloadCommandSetBundleURL(bundleURL)
      }
      RCTTriggerReloadCommandListeners("CodemagicPatch update")
      resolve(nil)
    }
  }

  @objc
  func verifyJwtSignature(_ request: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    runOnIo(resolve: resolve, reject: reject) {
      CodemagicPatchUtil.verifyJwtSignature(
        jwt: request["jwt"] as? String ?? "",
        expectedHash: request["contentHash"] as? String ?? "",
        publicKeyPem: self.config("CodemagicPatchPublicKey")
      )
    }
  }

  @objc
  private func handleForegroundEntry() {
    codemagicPatchMetricsQueue.async { [weak self] in
      self?.flushMetricEvents()
    }
  }

  private func commitMetricEvent(_ eventJson: String) {
    do {
      let event = try JSONSerialization.jsonObject(with: Data(eventJson.utf8)) as? [String: Any]
      let eventId = event?["event_id"] as? String ?? UUID().uuidString
      guard isSafeEventId(eventId) else {
        throw NSError(
          domain: "CodemagicPatch",
          code: 3,
          userInfo: [NSLocalizedDescriptionKey: "unsafe metric event_id"]
        )
      }
      let eventDictionary = event ?? [:]
      try CodemagicPatchDownloadFailureBudget.persist(eventDictionary, storage: storage) { committed in
        let id = committed["event_id"] as? String ?? eventId
        try storage.writeJson("events/\(id).json", committed)
      }
      try applyMetricMetadataSideEffect(eventDictionary)
      storage.enforceEventQueueCap()
    } catch {
    }
  }

  private func isSafeEventId(_ eventId: String) -> Bool {
    guard !eventId.isEmpty, !eventId.contains("..") else { return false }
    return eventId.range(of: #"^[A-Za-z0-9._-]+$"#, options: .regularExpression) != nil
  }

  private func applyMetricMetadataSideEffect(_ event: [String: Any]) throws {
    guard let eventName = event["event_name"] as? String,
          eventName == "Active" || eventName == "Applied",
          let packageHash = event["target_package_hash"] as? String,
          CodemagicPatchStorage.isSafePackageHash(packageHash),
          var metadata = storage.readJson("packages/\(packageHash)/update.json") else {
      return
    }
    guard codemagicPatchStampMetricReport(event, on: &metadata, now: CodemagicPatchUtil.currentIsoTimestamp) else {
      return
    }
    try storage.writeJson("packages/\(packageHash)/update.json", metadata)
  }

  private func failedInstall() -> [String: Any]? {
    guard let failed = storage.readState().failedInstall else { return nil }
    return [
      "packageHash": failed.packageHash,
      "reason": failed.reason,
      "failedAt": failed.failedAt
    ]
  }

  private func embeddedBootState() -> [String: Any] {
    [
      "bootSource": "embedded",
      "runningPackageHash": NSNull(),
      "confirmedPackageHash": NSNull(),
      "pendingPackageHash": NSNull(),
      "previousPackageHash": NSNull(),
      "failedInstall": NSNull(),
      "androidPreviousProcessExit": NSNull()
    ]
  }

  /**
   Runs the rollback decision on the module's side of the boot race.

   The rule itself belongs to `CodemagicPatch`; only the values this entry
   point resolves differently travel from here. Unlike the static path, the
   module can honour E2E overrides for the deployment key, the device id, and
   the binary version.
   */
  private func prepareBootState() {
    guard let binaryVersion = binaryVersionOrNil() else {
      return
    }
    CodemagicPatch.prepareBootState(
      storage: storage,
      binaryVersion: binaryVersion
    ) { packageHash, failedAt, packageDeploymentKey in
      CodemagicPatch.writeCrashRollbackEvent(
        storage: self.storage,
        binaryVersion: binaryVersion,
        deploymentKey: packageDeploymentKey ?? self.config("CodemagicPatchDeploymentKey"),
        deviceId: self.getOrCreateDeviceId(),
        packageHash: packageHash,
        emittedAt: failedAt
      )
    }
  }

  /**
   Runs on the metrics queue while io-queue work keeps writing to the same
   queue. No lock is needed: see the queue invariants in the metrics Spec
   §Thread Safety.

   Never take a lock that io work also takes for the duration of the request.
   The boot path waits on the io queue from the main thread, so a stalled
   upload holding such a lock blocks bundle selection.
   */
  private func flushMetricEvents() {
    if isMetricFlushDeferred() { return }

    let apiUrl = config("CodemagicPatchApiUrl").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !apiUrl.isEmpty,
          let url = URL(string: "\(apiUrl)/v1/metrics/events") else {
      return
    }

    let events = readCommittedMetricEvents().prefix(100)
    guard !events.isEmpty else { return }

    let payload: [String: Any] = [
      "events": events.map { $0.event }
    ]

    guard let body = try? JSONSerialization.data(withJSONObject: payload) else {
      return
    }

    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = body

    let semaphore = DispatchSemaphore(value: 0)
    var statusCode: Int?
    var responseData: Data?
    var retryAfter: String?
    var responseError: Error?
    URLSession.shared.dataTask(with: request) { data, response, error in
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
      scheduleMetricRetry(retryAfter: retryAfter)
      return
    }

    if (200...299).contains(status) {
      acknowledgedMetricUrls(events: Array(events), data: responseData).forEach {
        try? FileManager.default.removeItem(at: $0)
      }
      resetMetricRetry()
    } else if (400...499).contains(status), status != 408, status != 429 {
      events.forEach { try? FileManager.default.removeItem(at: $0.url) }
      resetMetricRetry()
    } else {
      scheduleMetricRetry(retryAfter: retryAfter)
    }
  }

  private func acknowledgedMetricUrls(
    events: [(url: URL, event: [String: Any])],
    data: Data?
  ) -> [URL] {
    guard let data, !data.isEmpty else {
      return events.map { $0.url }
    }
    guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return events.map { $0.url }
    }
    guard let ids = body["acknowledged_event_ids"] as? [String] else {
      return events.map { $0.url }
    }
    let acknowledgedIds = Set(ids)
    return events
      .filter { acknowledgedIds.contains($0.event["event_id"] as? String ?? "") }
      .map { $0.url }
  }

  private func isMetricFlushDeferred() -> Bool {
    if metricsRetryScheduled,
       let until = metricsBackoffUntil,
       Date() < until {
      return true
    }
    return false
  }

  private func resetMetricRetry() {
    metricsRetryAttempt = 0
    metricsBackoffUntil = nil
  }

  private func scheduleMetricRetry(retryAfter: String?) {
    guard metricsRetryAttempt < 5, !metricsRetryScheduled else { return }

    let retryAfterSeconds = retryAfter.flatMap { TimeInterval($0) }
    let baseDelay = retryAfterSeconds ?? min(60, pow(2, Double(metricsRetryAttempt)))
    let delay = baseDelay * (1 + Double.random(in: 0...0.2))
    metricsRetryAttempt += 1
    metricsRetryScheduled = true
    metricsBackoffUntil = Date().addingTimeInterval(delay)

    codemagicPatchMetricsQueue.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      self.metricsRetryScheduled = false
      self.flushMetricEvents()
    }
  }

  private func readCommittedMetricEvents() -> [(url: URL, event: [String: Any])] {
    let cutoff = Date().addingTimeInterval(-7 * 24 * 60 * 60)
    return storage.eventFileURLs().compactMap { url in
      let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
      if modified < cutoff {
        try? FileManager.default.removeItem(at: url)
        return nil
      }

      guard let data = try? Data(contentsOf: url),
            let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        try? FileManager.default.removeItem(at: url)
        return nil
      }
      return (url, event)
    }
  }

  private func isBootEligible(_ packageHash: String, binaryVersion: String) -> Bool {
    guard storage.metadataMatchesBinary(packageHash: packageHash, binaryVersion: binaryVersion) else {
      return false
    }
    return resolveBundle(hash: packageHash, binaryVersion: binaryVersion) != nil
  }

  private func nativeBootPackageHash(binaryVersion: String) -> String? {
    guard let packageHash = CodemagicPatch.currentLaunchPackageHash,
          isBootEligible(packageHash, binaryVersion: binaryVersion) else {
      return nil
    }
    return packageHash
  }

  private func resolveBundle(hash: String, binaryVersion: String) -> URL? {
    guard CodemagicPatchStorage.isSafePackageHash(hash),
          storage.metadataMatchesBinary(packageHash: hash, binaryVersion: binaryVersion) else {
      return nil
    }

    let candidate = storage.packageContentsDir(hash).appendingPathComponent("main.jsbundle")
    return FileManager.default.fileExists(atPath: candidate.path) ? candidate : nil
  }

  private func getOrCreateDeviceId() -> String {
    if let override = e2eConfig("CODEMAGIC_PATCH_E2E_DEVICE_ID_OVERRIDE"), !override.isEmpty {
      return override
    }
    return storage.getOrCreateDeviceId()
  }

  private func config(_ key: String) -> String {
    let envKey: String
    switch key {
    case "CodemagicPatchDeploymentKey": envKey = "CODEMAGIC_PATCH_E2E_DEPLOYMENT_KEY"
    case "CodemagicPatchDownloadBaseUrl": envKey = "CODEMAGIC_PATCH_E2E_DOWNLOAD_BASE_URL"
    case "CodemagicPatchApiUrl": envKey = "CODEMAGIC_PATCH_E2E_API_BASE_URL"
    case "CodemagicPatchBinaryVersion": envKey = "CODEMAGIC_PATCH_E2E_BINARY_VERSION"
    default: envKey = key
    }
    if let e2e = e2eConfig(envKey) { return e2e }
    if key == "CodemagicPatchBinaryVersion" { return binaryVersionOrNil() ?? "" }
    return Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
  }

  private func binaryVersionOrNil() -> String? {
    e2eConfig("CODEMAGIC_PATCH_E2E_BINARY_VERSION") ?? CodemagicPatch.bundleBinaryVersion()
  }

  private func e2eConfig(_ key: String) -> String? {
    guard e2eOverridesEnabled() else { return nil }
    if let env = ProcessInfo.processInfo.environment[key], !env.isEmpty { return env }
    if let argument = launchArgument(key), !argument.isEmpty { return argument }
    return nil
  }

  private func e2eOverridesEnabled() -> Bool {
    guard Bundle.main.object(forInfoDictionaryKey: "CodemagicPatchE2EOverridesEnabled") as? Bool == true else {
      return false
    }
#if targetEnvironment(simulator)
    return true
#else
    return false
#endif
  }

  private func launchArgument(_ key: String) -> String? {
    let dashed = "-\(key)"
    let args = ProcessInfo.processInfo.arguments
    guard let index = args.firstIndex(of: dashed), index + 1 < args.count else {
      return nil
    }
    return args[index + 1]
  }

  private func emitDownloadProgress(
    packageHash: String,
    artifactType: String,
    totalBytes: Int64,
    receivedBytes: Int64
  ) {
    let body: [String: Any] = [
      "packageHash": packageHash,
      "artifactType": artifactType,
      "totalBytes": max(0, totalBytes),
      "receivedBytes": max(0, receivedBytes)
    ]
    DispatchQueue.main.async { [weak self] in
      self?.bridge?.enqueueJSCall(
        "RCTDeviceEventEmitter",
        method: "emit",
        args: ["CodemagicPatchDownloadProgress", body],
        completion: nil
      )
    }
  }

  // 10s manifest-fetch budget (Spec); applied uniformly to meta, primary, and fallback.
  // A URL that does not parse fails like a transport error.
  private func manifestRequest(_ urlString: String) throws -> URLRequest {
    guard let url = URL(string: urlString) else {
      throw URLError(.badURL)
    }
    return URLRequest(url: url, timeoutInterval: 10)
  }

  private func get(_ urlString: String) throws -> ManifestResponse {
    let request = try manifestRequest(urlString)
    let semaphore = DispatchSemaphore(value: 0)
    var result = ManifestResponse(status: 500, data: nil)
    var thrown: Error?

    URLSession.shared.dataTask(with: request) { data, response, error in
      if let error = error { thrown = error }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 500
      result = ManifestResponse(status: status, data: data)
      semaphore.signal()
    }.resume()
    semaphore.wait()
    if let thrown = thrown { throw thrown }
    return result
  }

  // Async GET reporting through the group, so meta + candidate can overlap. Mirrors get;
  // a transport error -> .failure, any HTTP status -> .success.
  private func getAsync(
    _ urlString: String,
    into group: DispatchGroup,
    store: @escaping (Result<ManifestResponse, Error>) -> Void
  ) {
    let request: URLRequest
    do {
      request = try manifestRequest(urlString)
    } catch {
      store(.failure(error))
      return
    }
    group.enter()
    URLSession.shared.dataTask(with: request) { data, response, error in
      defer { group.leave() }
      if let error = error {
        store(.failure(error))
        return
      }
      let status = (response as? HTTPURLResponse)?.statusCode ?? 500
      store(.success(ManifestResponse(status: status, data: data)))
    }.resume()
  }
}
