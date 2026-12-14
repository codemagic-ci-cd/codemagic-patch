package io.codemagic.patch

import android.app.Activity
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeHost
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.JSBundleLoader
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min
import kotlin.math.pow

class CodemagicPatchModule(private val reactContext: ReactApplicationContext) :
    NativeCodemagicPatchSpec(reactContext), LifecycleEventListener {
  private companion object {
    const val TAG = "CodemagicPatchModule"

    // Process-wide so a re-created module instance does not warn again.
    val blankDeploymentKeyWarned = AtomicBoolean(false)
  }

  private val storage = CodemagicPatchStorage(reactContext)
  private val downloader = CodemagicPatchDownloader(storage)
  private val installer = CodemagicPatchPackageInstaller(storage)
  private val embeddedManifestStore = CodemagicPatchEmbeddedManifestStore(storage)
  private val metricsRetryLock = Any()
  private var metricsRetryAttempt = 0
  private var metricsRetryScheduled = false
  private var metricsBackoffUntilMs = 0L

  init {
    reactContext.addLifecycleEventListener(this)
    CodemagicPatchExecutors.metrics.execute { flushMetricEvents() }
  }

  @ReactMethod
  override fun getBootState(promise: Promise) {
    runOnIo(promise) { createBootStateMap() }
  }

  @ReactMethod
  override fun fetchManifest(request: ReadableMap, promise: Promise) {
    val requestedKey =
        if (request.hasKey("deploymentKey") && !request.isNull("deploymentKey")) {
          request.getString("deploymentKey")?.takeIf { it.isNotBlank() }
        } else {
          null
        }
    runOnNetwork(promise, "NETWORK_ERROR") {
      // Capture boot/config context on the io executor so it cannot interleave
      // with lifecycle mutations (Spec §Thread Safety). Only the subsequent
      // network I/O runs on this network executor.
      val captured = captureOnIo {
        val deploymentKey = requestedKey ?: deploymentKey()
        val binaryVersion = binaryVersionOrNull()
        val runningHash = nativeBootPackageHash(binaryVersion)
        val embeddedHash = if (runningHash == null) embeddedPairOrNull()?.packageHash else null
        val context = manifestContext(deploymentKey, binaryVersion, runningHash, embeddedHash)
        val identity = if (binaryVersion != null && embeddedHash != null) {
          CodemagicPatchEmbeddedManifestIdentity(deploymentKey, binaryVersion, embeddedHash)
        } else {
          null
        }
        CapturedManifestContext(
          binaryVersion = binaryVersion,
          context = context,
          embedded = identity,
          remembered = identity?.let { embeddedManifestStore.read(it) },
          memoryGeneration = embeddedManifestStore.generation(),
        )
      }
      val binaryVersion = captured.binaryVersion
      val context = captured.context
      if (binaryVersion == null) {
        return@runOnNetwork Arguments.createMap().apply {
          putString("status", "not-found")
          putString("source", "binary-version")
          putNull("manifestJson")
          putNull("metaJson")
          putMap("context", context)
        }
      }

      val downloadBaseUrl = config("CodemagicPatchDownloadBaseUrl").trimEnd('/')
      if (captured.embedded != null) {
        return@runOnNetwork fetchManifestAtEmbeddedHash(downloadBaseUrl, captured)
      }
      val deploymentKey = context.getString("deploymentKey")!!
      val runningHash = context.getString("runningPackageHash")
      val primaryPath =
          if (runningHash != null) "/$deploymentKey/$binaryVersion/$runningHash/manifest.json"
          else null
      val fallbackPath = "/$deploymentKey/$binaryVersion/manifest.json"

      val metaUrl = "$downloadBaseUrl/$deploymentKey/meta.json"
      // Candidate = running package's hash-specific manifest, else the binary-version one.
      val candidateUrl = "$downloadBaseUrl${primaryPath ?: fallbackPath}"

      // Fetch meta + candidate concurrently on OkHttp's dispatcher threads; the network
      // executor only blocks on the joins below (never re-submits to itself), so no deadlock.
      // meta is fire-and-forget: awaitOrNull() folds any failure or timeout to null and the
      // read keeps 200-only bodies, so only a candidate failure propagates.
      val metaResult = getAsync(metaUrl)
      val candidateResult = getAsync(candidateUrl)
      // callTimeout(10s) bounds each call; this shared 12s deadline is just a safety net.
      // Candidate is joined first so a slow meta response can never starve it.
      val deadlineNanos = System.nanoTime() + TimeUnit.SECONDS.toNanos(12)
      val candidate = candidateResult.awaitOrThrow(deadlineNanos)
      val metaJson = metaResult.awaitOrNull(deadlineNanos)?.takeIf { it.status == 200 }?.body


      val response =
          if (primaryPath != null && candidate.status == 404)
              getWithStatus("$downloadBaseUrl$fallbackPath") to "binary-version"
          else if (primaryPath != null) candidate to "running-package"
          else candidate to "binary-version"

      val body = response.first
      val map = Arguments.createMap()
      map.putString("source", response.second)
      map.putMap("context", context)
      map.putString("metaJson", metaJson)
      if (body.status == 404) {
        map.putString("status", "not-found")
        map.putNull("manifestJson")
      } else {
        map.putString("status", "ok")
        map.putString("manifestJson", body.body)
      }
      map
    }
  }

  private class CapturedManifestContext(
    val binaryVersion: String?,
    val context: WritableMap,
    val embedded: CodemagicPatchEmbeddedManifestIdentity?,
    val remembered: CodemagicPatchManifestAnswer?,
    val memoryGeneration: Long,
  )

  /** On the embedded bundle: asks at the embedded hash unless the remembered binary-version answer still holds. */
  private fun fetchManifestAtEmbeddedHash(downloadBaseUrl: String, captured: CapturedManifestContext): WritableMap {
    val identity = captured.embedded!!
    val deploymentKey = identity.deploymentKey
    val binaryVersion = identity.binaryVersion
    val urls = mapOf(
      CodemagicPatchManifestRequest.EMBEDDED_HASH to
          "$downloadBaseUrl/$deploymentKey/$binaryVersion/${identity.embeddedPackageHash}/manifest.json",
      CodemagicPatchManifestRequest.BINARY_VERSION to
          "$downloadBaseUrl/$deploymentKey/$binaryVersion/manifest.json",
    )
    val answers = mutableMapOf<CodemagicPatchManifestRequest, HttpBody>()
    fun nextStep() = codemagicPatchNextEmbeddedManifestStep(
      captured.remembered,
      answers[CodemagicPatchManifestRequest.EMBEDDED_HASH]?.answer,
      answers[CodemagicPatchManifestRequest.BINARY_VERSION]?.answer,
    )
    // Only the request at the embedded hash reads a 403 as "no manifest".
    fun options(request: CodemagicPatchManifestRequest) =
        HttpOptions(accept403 = request == CodemagicPatchManifestRequest.EMBEDDED_HASH, digest = true)

    // The first request goes out together with meta, as on today's path.
    val first = (nextStep() as CodemagicPatchEmbeddedManifestStep.Ask).request
    val metaResult = getAsync("$downloadBaseUrl/$deploymentKey/meta.json")
    val firstResult = getAsync(urls.getValue(first), options(first))
    val deadlineNanos = System.nanoTime() + TimeUnit.SECONDS.toNanos(12)
    answers[first] = firstResult.awaitOrThrow(deadlineNanos)
    val metaJson = metaResult.awaitOrNull(deadlineNanos)?.takeIf { it.status == 200 }?.body

    var step = nextStep()
    while (step is CodemagicPatchEmbeddedManifestStep.Ask) {
      val request = step.request
      val answer = try {
        getWithStatus(urls.getValue(request), options(request))
      } catch (e: Exception) {
        // The binary-version answer is already in hand: a failed request at the hash must
        // not lose it. The memory stays, so the next check asks at the hash again.
        if (request != CodemagicPatchManifestRequest.EMBEDDED_HASH ||
            CodemagicPatchManifestRequest.BINARY_VERSION !in answers) throw e
        step = CodemagicPatchEmbeddedManifestStep.Use(
          CodemagicPatchManifestRequest.BINARY_VERSION,
          CodemagicPatchMemoryChange.KEEP,
        )
        break
      }
      answers[request] = answer
      step = nextStep()
    }
    val use = step as CodemagicPatchEmbeddedManifestStep.Use
    val body = answers.getValue(use.request)
    val memory = answers[CodemagicPatchManifestRequest.BINARY_VERSION]?.answer?.let {
      CodemagicPatchEmbeddedManifestMemory(identity, it)
    }
    captureOnIo { embeddedManifestStore.apply(use.memory, memory, captured.memoryGeneration) }

    return Arguments.createMap().apply {
      putString(
        "source",
        if (use.request == CodemagicPatchManifestRequest.EMBEDDED_HASH) "embedded-package" else "binary-version",
      )
      putMap("context", captured.context)
      putString("metaJson", metaJson)
      if (body.status == 404) {
        putString("status", "not-found")
        putNull("manifestJson")
      } else {
        putString("status", "ok")
        putString("manifestJson", body.body)
      }
    }
  }

  @ReactMethod
  override fun getDeviceId(promise: Promise) {
    runOnIo(promise) { getDeviceId() }
  }

  @ReactMethod
  override fun getPackageMetadata(packageHash: String, promise: Promise) {
    runOnIo(promise) {
      if (!storage.isSafePackageHash(packageHash)) {
        null
      } else {
        val metadata = storage.packageMetadata(packageHash)
        if (metadata?.optString("package_hash") == packageHash) metadata.toWritableMap() else null
      }
    }
  }

  @ReactMethod
  override fun enqueueMetricEvent(eventJson: String, promise: Promise) {
    runOnIo(promise) {
      commitMetricEvent(eventJson)
      null
    }
  }

  @ReactMethod
  override fun downloadUpdate(request: ReadableMap, promise: Promise) {
    runOnNetwork(promise, "NETWORK_ERROR", download = true) {
      val hash = request.getString("packageHash") ?: error("packageHash is required")
      require(storage.isSafePackageHash(hash)) { "unsafe packageHash" }
      val artifactType = request.getString("artifactType") ?: error("artifactType is required")
      require(artifactType == "patch" || artifactType == "full_bundle") { "invalid artifactType" }
      val binaryVersion = binaryVersionOrNull() ?: error("binary version unavailable")
      val url = request.getString("url") ?: error("url is required")
      val deploymentKey = request.getString("deploymentKey")?.takeIf { it.isNotBlank() }
        ?: error("deploymentKey is required")
      val runningHash = nativeBootPackageHash(binaryVersion)
      val req = CodemagicPatchDownloader.Request(
        packageHash = hash,
        artifactType = artifactType,
        url = url,
        deploymentKey = deploymentKey,
        expectedBytes = if (request.hasKey("expectedBytes") && !request.isNull("expectedBytes")) {
          request.getDouble("expectedBytes").toLong()
        } else {
          null
        },
        metadata = request.getMap("metadata")?.toHashMap() ?: emptyMap(),
        runningPackageHash = runningHash,
        embeddedPackageHash =
            if (runningHash == null && artifactType == "patch") embeddedPairOrNull()?.packageHash else null,
      )
      val totalForProgress = req.expectedBytes?.takeIf { it > 0 } ?: 0L
      downloader.download(req) { receivedBytes ->
        emitDownloadProgress(hash, artifactType, totalForProgress, receivedBytes)
      }
      null
    }
  }

  @ReactMethod
  override fun installUpdate(request: ReadableMap, promise: Promise) {
    CodemagicPatchExecutors.io.execute {
      try {
        val hash = request.getString("packageHash") ?: error("packageHash is required")
        val deploymentKey = request.getString("deploymentKey")?.takeIf { it.isNotBlank() }
          ?: error("deploymentKey is required")
        val binaryVersion = binaryVersionOrNull() ?: error("binary version unavailable")
        val runningHash = nativeBootPackageHash(binaryVersion)
        installer.install(
          CodemagicPatchPackageInstaller.InstallContext(
            packageHash = hash,
            binaryVersion = binaryVersion,
            deploymentKey = deploymentKey,
            runningPackageHash = runningHash,
            embeddedPair = if (runningHash == null) embeddedPairOrNull() else null,
            openEmbeddedFile = { path -> reactContext.assets.open(path) },
          )
        )
        promise.resolve(null)
      } catch (error: CodemagicPatchDownloadSupersededException) {
        promise.reject("NOT_DOWNLOADED", error.message, error)
      } catch (error: Exception) {
        promise.reject("INTEGRITY_ERROR", error.message, error)
      }
    }
  }

  @ReactMethod
  override fun confirmPendingUpdate(promise: Promise) {
    runOnIo(promise) {
      installer.confirmPending()
      null
    }
  }

  @ReactMethod
  override fun setPackageDeploymentKey(request: ReadableMap, promise: Promise) {
    runOnIo(promise) {
      val hash = request.getString("packageHash") ?: error("packageHash is required")
      require(storage.isSafePackageHash(hash)) { "unsafe packageHash" }
      val deploymentKey = request.getString("deploymentKey")?.takeIf { it.isNotBlank() }
        ?: error("deploymentKey is required")
      val metadata = storage.packageMetadata(hash)
        ?.takeIf { it.optString("package_hash") == hash }
        ?: error("package metadata missing")
      codemagicPatchRestampPackageMetadata(metadata, deploymentKey)
      storage.writeJson("packages/$hash/update.json", metadata)
      null
    }
  }

  @ReactMethod
  override fun discardPendingUpdate(request: ReadableMap, promise: Promise) {
    runOnIo(promise) {
      val hash = request.getString("packageHash") ?: error("packageHash is required")
      val state = storage.readState()
      if (state.discardPending(hash)) {
        storage.writeState(state)
      }
      null
    }
  }

  @ReactMethod
  override fun stageEmbeddedRevert(promise: Promise) {
    runOnIo(promise) {
      installer.stageEmbeddedRevert()
      null
    }
  }

  @ReactMethod
  override fun clearUpdatesForTests(promise: Promise) {
    runOnIo(promise) {
      CodemagicPatchEmbeddedManifestStore.invalidate()
      installer.clearForTests()
      null
    }
  }

  @ReactMethod
  override fun reloadBundle(promise: Promise) {
    val application = reactContext.applicationContext as? ReactApplication
    if (application == null) {
      promise.reject("INTEGRITY_ERROR", "Host application does not implement ReactApplication")
      return
    }

    reactContext.runOnUiQueueThread {
      // `ReactApplication.reactNativeHost` is deprecated in the New Architecture
      // and its default getter throws on hosts that only expose `reactHost`
      // (the RN 0.82+ default template `reactHost by lazy { getDefaultReactHost(...) }`).
      // Probe it defensively so a reactHost-only host does not crash the reload.
      val legacyHost: ReactNativeHost? =
          try {
            application.reactNativeHost
          } catch (_: Throwable) {
            null
          }
      // Probe `reactHost` defensively too: the RN <= 0.75 template's getter
      // constructs a ReactHost eagerly via `getDefaultReactHost(...)`, and on a
      // legacy/paper build of those minors the Fabric JNI it initializes is not
      // packaged (pre-0.76 split .so files), so the getter itself throws
      // UnsatisfiedLinkError. Treat that as "no ReactHost" and fall through to
      // the legacy ReactNativeHost reload path.
      val reactHost =
          try {
            application.reactHost
          } catch (_: Throwable) {
            null
          }

      // New-arch reactHost-only host (e.g. RN 0.82+ default `reactHost by lazy {
      // getDefaultReactHost(...) }`). The ReactHost is cached on the Application
      // with a `JSBundleLoader` fixed at construction, and ReactHost exposes no
      // public way to swap it, so neither `activity.recreate()` nor
      // `reactHost.reload()` alone can boot a freshly installed bundle. Replace
      // the cached host's loader in place (via RN internals) and reload.
      if (legacyHost == null) {
        if (reactHost == null) {
          promise.reject("INTEGRITY_ERROR", "Host application does not expose a ReactHost")
          return@runOnUiQueueThread
        }
        promise.resolve(null)
        reloadReactHostInProcess(reactHost)
        return@runOnUiQueueThread
      }

      // Legacy/bridge or hybrid host. Apps may keep this integration after an
      // RN upgrade. Its getter rebuilds the host from getJSBundleFile() once
      // the previous runtime is destroyed and the cached host is dropped.
      if (!legacyHost.hasInstance() && reactHost == null) {
        promise.reject("INTEGRITY_ERROR", "Host application does not expose a ReactHost")
        return@runOnUiQueueThread
      }

      // Expo wraps the host in `expo.modules.ReactNativeHostWrapper` and caches its
      // ReactHost there — not in RN's `DefaultReactHost` singleton. On a new-arch
      // Expo host (running on the ReactHost, so the legacy bridge has no instance),
      // `resetDefaultReactHostSingleton()` + `activity.recreate()` would rebuild from
      // the wrapper's stale cache and boot the pre-install bundle. Swap the live
      // ReactHost's bundle loader in place instead, like the RN 0.82+ reactHost path.
      if (reactHost != null && !legacyHost.hasInstance() && isWrappedReactNativeHost(legacyHost)) {
        promise.resolve(null)
        reloadReactHostInProcess(reactHost)
        return@runOnUiQueueThread
      }

      val activity = reactContext.currentActivity
      if (activity != null) {
        // Recreate against the new disk state, including embedded fallback.
        // The active context determines which owner must release its runtime;
        // exposing a ReactNativeHost does not mean its legacy bridge is active.
        if (reactContext.isBridgeless && reactHost != null) {
          // Activity destruction only sends onHostDestroy(activity); it does not
          // invalidate the ReactInstance or its native modules. Wait for the
          // owning host to finish teardown before another host can be created.
          promise.resolve(null)
          recreateAfterReactHostDestroy(reactHost, activity)
          return@runOnUiQueueThread
        }
        resetDefaultReactHostSingleton()
        if (legacyHost.hasInstance()) {
          legacyHost.clear()
        }
        promise.resolve(null)
        activity.recreate()
        return@runOnUiQueueThread
      }

      // No foreground activity. Fall back to whichever surface the host
      // exposes, then clear the cached state so the next cold launch picks
      // up the new bundle.
      if (reactHost != null) {
        promise.resolve(null)
        reactHost.reload("CodemagicPatch reload")
        return@runOnUiQueueThread
      }
      if (legacyHost.hasInstance()) {
        legacyHost.clear()
      }
      promise.resolve(null)
    }
  }

  private fun recreateAfterReactHostDestroy(reactHost: ReactHost, activity: Activity) {
    try {
      val destruction = reactHost.destroy("CodemagicPatch reload", null)
      // TaskInterface on supported older RN versions has no continuation API.
      // Never wait on the UI or SDK storage queue: teardown needs both alive.
      Thread({
        try {
          destruction.waitForCompletion()
          if (destruction.isCancelled() || destruction.isFaulted()) {
            Log.w(TAG, "reloadBundle: ReactHost teardown failed", destruction.getError())
            return@Thread
          }
          UiThreadUtil.runOnUiThread {
            resetDefaultReactHostSingleton()
            // A host activity may have been closed while teardown was running.
            // Its next launch will obtain a fresh host from the cleared cache.
            if (!activity.isFinishing && !activity.isDestroyed) {
              activity.recreate()
            }
          }
        } catch (e: InterruptedException) {
          Thread.currentThread().interrupt()
          Log.w(TAG, "reloadBundle: ReactHost teardown interrupted", e)
        } catch (e: Exception) {
          Log.w(TAG, "reloadBundle: ReactHost teardown failed", e)
        }
      }, "CodemagicPatchReload").apply { isDaemon = true }.start()
    } catch (e: Exception) {
      Log.w(TAG, "reloadBundle: could not destroy ReactHost", e)
    }
  }

  /** True when `host` is Expo's `expo.modules.ReactNativeHostWrapper` (or any host wrapper under `expo.modules`). */
  private fun isWrappedReactNativeHost(host: ReactNativeHost): Boolean =
      host.javaClass.name.startsWith("expo.modules.")

  /**
   * Reload a host that runs on a [ReactHost] (RN 0.82+ `reactHost by lazy { ... }`,
   * or a new-arch Expo host) so it boots the freshly selected CodemagicPatch bundle.
   *
   * Two delegate shapes need different handling, both covered by
   * [swapReactHostBundleLoader] (which replaces the loader via `@UnstableReactNativeAPI`
   * internals before `reload()`):
   *  • Bare RN (`DefaultReactHostDelegate`): `jsBundleLoader` is a constructor `val`
   *    fixed at host construction, so `reload()` alone reuses the old bundle; the swap
   *    replaces the `jsBundleLoader` field.
   *  • Expo (`ExpoReactHostFactory$ExpoReactHostDelegate`): `jsBundleLoader` is a
   *    getter-only computed `val` whose settable backing field is `_jsBundleLoader`
   *    (Expo keeps it so DevLauncher can replace the loader; the getter returns it when
   *    non-null). Expo SDK <= 54 re-derived the loader from `getJSBundleFile()` on every
   *    access, so a plain `reload()` sufficed; Expo SDK 55 captures `jsBundleFilePath` at
   *    host construction and no longer re-reads it, so the freshly installed bundle must
   *    be injected via `_jsBundleLoader`.
   * The swap is best-effort; if neither field is present the `reload()` below still
   * carries any host whose loader is recomputed dynamically.
   */
  private fun reloadReactHostInProcess(reactHost: ReactHost) {
    try {
      val bundlePath = CodemagicPatch.getJSBundleFile(reactContext.applicationContext)
      if (bundlePath != null) {
        val swapped = swapReactHostBundleLoader(reactHost, JSBundleLoader.createFileLoader(bundlePath))
        Log.i(
            TAG,
            "reloadBundle: in-place bundle-loader swap ${if (swapped) "succeeded" else "failed"} for ${reactHost.javaClass.name}",
        )
      }
      reactHost.reload("CodemagicPatch reload")
      Log.i(TAG, "reloadBundle: reloaded ReactHost in place")
    } catch (e: Throwable) {
      Log.w(TAG, "reloadBundle: in-place ReactHost reload failed", e)
    }
  }

  /**
   * Replace the [JSBundleLoader] a [ReactHost] holds (directly or via its
   * `reactHostDelegate`) so the subsequent `reload()` boots the freshly installed
   * bundle. Returns true when a loader field was located and replaced.
   */
  private fun swapReactHostBundleLoader(reactHost: Any, loader: JSBundleLoader): Boolean {
    // `ReactHostImpl` holds its `ReactHostDelegate` in a field RN renamed when it
    // ported the class from Java to Kotlin (confirmed from RN source):
    //   • RN <= 0.76 (ReactHostImpl.java):  `mReactHostDelegate`
    //   • RN >= 0.82 (ReactHostImpl.kt):    `reactHostDelegate`
    // The delegate exposes the loader under a field name that differs by host:
    //   • Bare RN `DefaultReactHostDelegate`: `override val jsBundleLoader` is a real
    //     backing field (same name on 0.76 / 0.82 / 0.85) — setting it is sufficient.
    //   • Expo `ExpoReactHostFactory$ExpoReactHostDelegate`: `jsBundleLoader` is a
    //     getter-only computed `val`; its settable backing field is `_jsBundleLoader`,
    //     which the getter returns when non-null (Expo SDK 55 no longer re-derives the
    //     loader from getJSBundleFile() per access, so this injection is required).
    // Each host carries only one of these fields; try both and succeed if either is set.
    val delegate =
        readFieldWalkingHierarchy(reactHost, "reactHostDelegate")
            ?: readFieldWalkingHierarchy(reactHost, "mReactHostDelegate")
    if (delegate == null) {
      Log.w(TAG, "reloadBundle: ReactHostDelegate field not found on ${reactHost.javaClass.name}")
      return false
    }
    val setPublic = setFieldWalkingHierarchy(delegate, "jsBundleLoader", loader)
    val setExpoBacking = setFieldWalkingHierarchy(delegate, "_jsBundleLoader", loader)
    return setPublic || setExpoBacking
  }

  private fun readFieldWalkingHierarchy(target: Any, name: String): Any? {
    var cls: Class<*>? = target.javaClass
    while (cls != null) {
      try {
        val field = cls.getDeclaredField(name)
        field.isAccessible = true
        return field.get(target)
      } catch (_: NoSuchFieldException) {
        cls = cls.superclass
      } catch (_: Throwable) {
        return null
      }
    }
    return null
  }

  private fun setFieldWalkingHierarchy(target: Any, name: String, value: Any?): Boolean {
    var cls: Class<*>? = target.javaClass
    while (cls != null) {
      try {
        val field = cls.getDeclaredField(name)
        field.isAccessible = true
        field.set(target, value)
        return true
      } catch (_: NoSuchFieldException) {
        cls = cls.superclass
      } catch (e: Throwable) {
        Log.w(TAG, "reloadBundle: failed to set ${target.javaClass.name}.$name", e)
        return false
      }
    }
    Log.w(TAG, "reloadBundle: field $name not found on ${target.javaClass.name}")
    return false
  }

  @ReactMethod
  override fun verifyJwtSignature(request: ReadableMap, promise: Promise) {
    runOnIo(promise) {
      CodemagicPatchUtil.verifyJwtSignature(
        jwt = request.getString("jwt") ?: "",
        expectedHash = request.getString("contentHash") ?: "",
        publicKeyPem = config("CodemagicPatchPublicKey"),
      )
    }
  }

  override fun onHostResume() {
    CodemagicPatchExecutors.metrics.execute { flushMetricEvents() }
  }

  override fun onHostPause() = Unit

  override fun onHostDestroy() = Unit

  override fun onCatalystInstanceDestroy() {
    reactContext.removeLifecycleEventListener(this)
    super.onCatalystInstanceDestroy()
  }

  private fun runOnIo(
    promise: Promise,
    rejectCode: String = "INTEGRITY_ERROR",
    work: () -> Any?
  ) {
    CodemagicPatchExecutors.io.execute {
      try {
        promise.resolve(work())
      } catch (error: Exception) {
        promise.reject(rejectCode, error.message, error)
      }
    }
  }

  private fun runOnNetwork(
    promise: Promise,
    rejectCode: String = "INTEGRITY_ERROR",
    download: Boolean = false,
    work: () -> Any?
  ) {
    CodemagicPatchExecutors.network.execute {
      try {
        promise.resolve(work())
      } catch (error: Exception) {
        // The reject code stays the SDK's public error value; the failed
        // response's HTTP status rides along in userInfo so JS can build the
        // metric payload without changing what host apps catch.
        val userInfo = Arguments.createMap().apply {
          putString(
            CodemagicPatchFailure.DETAIL_CODE_KEY,
            CodemagicPatchFailure.httpStatusCode(error)
          )
          if (download && CodemagicPatchFailure.isRetryableDownloadError(error)) {
            putString("retryable_download", "true")
          }
          putString(CodemagicPatchFailure.DETAIL_MESSAGE_KEY, error.message ?: "")
        }
        promise.reject(rejectCode, error.message, error, userInfo)
      }
    }
  }

  /**
   * Runs [work] on the serial io executor and blocks the caller until it
   * completes, so storage/boot-state reads stay serialized with all other io
   * work (Spec §Thread Safety) even when invoked from the network executor.
   */
  private fun <T> captureOnIo(work: () -> T): T =
    try {
      CodemagicPatchExecutors.io.submit(Callable { work() }).get()
    } catch (error: ExecutionException) {
      throw error.cause ?: error
    }

  private fun commitMetricEvent(eventJson: String) {
    try {
      val event = JSONObject(eventJson)
      val eventId = event.optString("event_id", System.nanoTime().toString())
      require(isSafeEventId(eventId)) { "unsafe metric event_id" }
      CodemagicPatchDownloadFailureBudget.persist(event, storage) { committed ->
        val id = committed.optString("event_id", eventId)
        storage.writeJson("events/$id.json", committed)
      }
      applyMetricMetadataSideEffect(event)
      storage.enforceEventQueueCap()
    } catch (_: Exception) {}
  }

  private fun isSafeEventId(eventId: String): Boolean =
      eventId.isNotBlank() &&
          !eventId.contains("..") &&
          Regex("^[A-Za-z0-9._-]+$").matches(eventId)

  private fun createBootStateMap(): WritableMap {
    prepareBootState()
    val binaryVersion = binaryVersionOrNull()
    if (binaryVersion == null) {
      return Arguments.createMap().apply {
        putString("bootSource", "embedded")
        putNull("runningPackageHash")
        putNull("confirmedPackageHash")
        putNull("pendingPackageHash")
        putNull("previousPackageHash")
        putNull("failedInstall")
        putString(
          "androidPreviousProcessExit",
          CodemagicPatchFailure.previousProcessExitReason(reactContext)
        )
      }
    }

    val state = storage.readState()
    val failed = state.failedInstall?.packageHash
    val pending = state.pending?.packageHash
      ?.takeIf { it != failed && isPackageBootEligible(it, binaryVersion) }
    val current = state.current?.packageHash
      ?.takeIf { isPackageBootEligible(it, binaryVersion) }
    val running = nativeBootPackageHash()
    val source = when {
      running != null && running == pending -> "pending"
      running != null && running == current -> "current"
      else -> "embedded"
    }
    return Arguments.createMap().apply {
      putString("bootSource", source)
      putString("runningPackageHash", running)
      putString("confirmedPackageHash", current)
      putString("pendingPackageHash", pending)
      putString("previousPackageHash", state.previous?.packageHash)
      // Carried on the boot snapshot rather than fetched per failure: the
      // value is fixed for the process, and every Failed payload wants it.
      putString(
        "androidPreviousProcessExit",
        CodemagicPatchFailure.previousProcessExitReason(reactContext)
      )
      putMap("failedInstall", state.failedInstall?.toFailedInstallMap())
    }
  }

  /**
   * Runs the rollback decision on the module's side of the boot race.
   *
   * The rule itself belongs to `CodemagicPatch`; only the values this entry
   * point resolves differently travel from here. Unlike the static path, the
   * module has a react context and can honour E2E launch-argument overrides
   * for the deployment key, the device id, and the binary version.
   */
  private fun prepareBootState() {
    val binaryVersion = binaryVersionOrNull() ?: return
    CodemagicPatch.prepareBootState(reactContext, storage, binaryVersion) { packageHash, failedAt, packageDeploymentKey ->
      CodemagicPatch.writeCrashRollbackEvent(
        storage = storage,
        binaryVersion = binaryVersion,
        deploymentKey = packageDeploymentKey ?: config("CodemagicPatchDeploymentKey"),
        deviceId = getDeviceId(),
        packageHash = packageHash,
        emittedAt = failedAt,
        attributes = crashRollbackAttributes(reactContext)
      )
    }
  }

  /**
   * Runs on the metrics executor while io-executor work keeps writing to the
   * same queue. No lock is needed: see the queue invariants in the metrics
   * Spec §Thread Safety.
   *
   * Never take a lock that io work also takes for the duration of the
   * request. The static boot path waits on the io executor from the main
   * thread, so a stalled upload holding such a lock surfaced as an ANR in
   * `getJSBundleFile()`.
   */
  private fun flushMetricEvents() {
    if (isMetricFlushDeferred()) return

    val apiUrl = config("CodemagicPatchApiUrl").trimEnd('/')
    if (apiUrl.isBlank()) return

    val events = readCommittedMetricEvents().take(100)
    if (events.isEmpty()) return

    val body = JSONObject()
      .put("events", org.json.JSONArray(events.map { it.second }))
      .toString()

    val connection = (URL("$apiUrl/v1/metrics/events").openConnection() as HttpURLConnection)
    connection.connectTimeout = 10_000
    connection.readTimeout = 10_000
    connection.requestMethod = "POST"
    connection.doOutput = true
    connection.setRequestProperty("content-type", "application/json")

    try {
      connection.outputStream.use { output ->
        output.write(body.toByteArray(Charsets.UTF_8))
      }

      val status = connection.responseCode
      val responseText = responseBody(connection)
      when {
        status in 200..299 -> {
          acknowledgedMetricFiles(events, responseText).forEach {
            storage.delete("events/${it.name}")
          }
          resetMetricRetry()
        }
        status in 400..499 && status != 408 && status != 429 -> {
          events.forEach { storage.delete("events/${it.first.name}") }
          resetMetricRetry()
        }
        else -> scheduleMetricRetry(connection.getHeaderField("Retry-After"))
      }
    } catch (_: Exception) {
      // Metrics delivery is best-effort; committed WAL entries stay queued.
      scheduleMetricRetry(null)
    } finally {
      connection.disconnect()
    }
  }

  private fun responseBody(connection: HttpURLConnection): String {
    val stream = runCatching { connection.inputStream }.getOrElse {
      runCatching { connection.errorStream }.getOrNull()
    } ?: return ""
    return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
  }

  private fun acknowledgedMetricFiles(
    events: List<Pair<File, JSONObject>>,
    responseText: String
  ): List<File> {
    if (responseText.isBlank()) return events.map { it.first }
    val body = runCatching { JSONObject(responseText) }.getOrNull()
      ?: return events.map { it.first }
    val array = body.optJSONArray("acknowledged_event_ids")
      ?: return events.map { it.first }
    val acknowledgedIds = buildSet {
      for (index in 0 until array.length()) {
        array.optString(index).takeIf { it.isNotBlank() }?.let(::add)
      }
    }
    return events
      .filter { acknowledgedIds.contains(it.second.optString("event_id")) }
      .map { it.first }
  }

  private fun isMetricFlushDeferred(): Boolean =
      synchronized(metricsRetryLock) {
        metricsRetryScheduled && System.currentTimeMillis() < metricsBackoffUntilMs
      }

  private fun resetMetricRetry() {
    synchronized(metricsRetryLock) {
      metricsRetryAttempt = 0
      metricsBackoffUntilMs = 0L
    }
  }

  private fun scheduleMetricRetry(retryAfterHeader: String?) {
    val delayMs = synchronized(metricsRetryLock) {
      if (metricsRetryAttempt >= 5 || metricsRetryScheduled) return
      val retryAfterMs = retryAfterHeader?.toLongOrNull()?.let { it * 1000L }
      val baseMs = retryAfterMs ?: min(
        60_000.0,
        1000.0 * 2.0.pow(metricsRetryAttempt.toDouble())
      ).toLong()
      val jitteredMs = (baseMs * (1.0 + Math.random() * 0.2)).toLong()
      metricsRetryAttempt += 1
      metricsRetryScheduled = true
      metricsBackoffUntilMs = System.currentTimeMillis() + jitteredMs
      jitteredMs
    }

    CodemagicPatchExecutors.metrics.schedule({
      synchronized(metricsRetryLock) {
        metricsRetryScheduled = false
      }
      flushMetricEvents()
    }, delayMs, TimeUnit.MILLISECONDS)
  }

  private fun readCommittedMetricEvents(): List<Pair<File, JSONObject>> {
    val cutoffMs = System.currentTimeMillis() - 7L * 24L * 60L * 60L * 1000L
    return storage.committedEventFiles()
      .mapNotNull { file ->
        try {
          if (file.lastModified() < cutoffMs) {
            file.delete()
            null
          } else {
            file to JSONObject(file.readText(Charsets.UTF_8))
          }
        } catch (_: Exception) {
          file.delete()
          null
        }
      }
  }

  private fun applyMetricMetadataSideEffect(event: JSONObject) {
    val eventName = event.optString("event_name")
    if (eventName != "Active" && eventName != "Applied") return

    val packageHash = event.optString("target_package_hash")
    if (!storage.isSafePackageHash(packageHash)) return

    val metadata = storage.packageMetadata(packageHash) ?: return
    if (codemagicPatchStampMetricReport(event, metadata, CodemagicPatchUtil::currentIsoTimestamp)) {
      storage.writeJson("packages/$packageHash/update.json", metadata)
    }
  }

  private fun manifestContext(
    deploymentKey: String,
    binaryVersion: String?,
    runningPackageHash: String?,
    embeddedPackageHash: String?,
  ): WritableMap =
      Arguments.createMap().apply {
        putString("deploymentKey", deploymentKey)
        if (binaryVersion == null) putNull("binaryVersion") else putString("binaryVersion", binaryVersion)
        val buildTime = CodemagicPatchBuildRecord.buildTime(reactContext)
        if (buildTime == null) putNull("buildTime") else putDouble("buildTime", buildTime.toDouble())
        putString("runningPackageHash", runningPackageHash)
        putString("embeddedPackageHash", embeddedPackageHash)
        putString("deviceId", getDeviceId())
        putBoolean("publicKeyConfigured", config("CodemagicPatchPublicKey").isNotBlank())
      }

  private fun deploymentKey(): String {
    val key = config("CodemagicPatchDeploymentKey")
    if (key.isBlank() && blankDeploymentKeyWarned.compareAndSet(false, true)) {
      Log.w(
        TAG,
        "CodemagicPatchDeploymentKey string resource is missing or blank; OTA updates cannot " +
          "work in this build. If this is a release build with shrinkResources, check that the " +
          "SDK's keep rule (res/raw/codemagic_patch_keep.xml) took effect: CodemagicPatchDeploymentKey " +
          "must still be in the APK's resource table (aapt2 dump resources)."
      )
    }
    return key
  }

  private fun config(key: String): String {
    val e2e = e2eLaunchArg(e2eKeyFor(key))
    if (!e2e.isNullOrBlank()) return e2e
    if (key == "CodemagicPatchBinaryVersion") return binaryVersionOrNull() ?: ""
    val id = reactContext.resources.getIdentifier(key, "string", reactContext.packageName)
    return if (id == 0) "" else reactContext.getString(id)
  }

  private fun binaryVersionOrNull(): String? =
      e2eConfig("CodemagicPatchBinaryVersion")
          ?: CodemagicPatch.packageManagerBinaryVersion(reactContext)

  private fun embeddedPairOrNull(): CodemagicPatchEmbeddedPair? =
      CodemagicPatchBuildRecord.embeddedPair(reactContext)

  private fun nativeBootPackageHash(binaryVersion: String? = binaryVersionOrNull()): String? {
    val version = binaryVersion ?: return null
    return CodemagicPatch.currentLaunchPackageHash()
      ?.takeIf { isPackageBootEligible(it, version) }
  }

  private fun emitDownloadProgress(
      packageHash: String,
      artifactType: String,
      totalBytes: Long,
      receivedBytes: Long
  ) {
    val event = Arguments.createMap()
    event.putString("packageHash", packageHash)
    event.putString("artifactType", artifactType)
    event.putDouble("totalBytes", totalBytes.coerceAtLeast(0).toDouble())
    event.putDouble("receivedBytes", receivedBytes.coerceAtLeast(0).toDouble())
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("CodemagicPatchDownloadProgress", event)
  }

  private fun isPackageBootEligible(packageHash: String, binaryVersion: String): Boolean {
    if (!storage.metadataMatchesBinary(packageHash, binaryVersion)) return false
    return File(storage.packageContentsDir(packageHash), "index.android.bundle").isFile
  }

  private fun e2eKeyFor(key: String): String =
      when (key) {
        "CodemagicPatchDeploymentKey" -> "CODEMAGIC_PATCH_E2E_DEPLOYMENT_KEY"
        "CodemagicPatchDownloadBaseUrl" -> "CODEMAGIC_PATCH_E2E_DOWNLOAD_BASE_URL"
        "CodemagicPatchApiUrl" -> "CODEMAGIC_PATCH_E2E_API_BASE_URL"
        "CodemagicPatchBinaryVersion" -> "CODEMAGIC_PATCH_E2E_BINARY_VERSION"
        else -> key
      }

  private fun e2eConfig(key: String): String? =
      e2eLaunchArg(e2eKeyFor(key))?.takeIf { it.isNotBlank() }

  private fun getDeviceId(): String {
    val override = e2eLaunchArg("CODEMAGIC_PATCH_E2E_DEVICE_ID_OVERRIDE")
    if (!override.isNullOrBlank()) return override
    return storage.getDeviceId()
  }

  private fun e2eLaunchArg(key: String): String? {
    if (!e2eOverridesEnabled()) return null
    return reactContext.currentActivity?.intent?.extras?.getString(key)
  }

  private fun e2eOverridesEnabled(): Boolean {
    return try {
      val packageManager = reactContext.packageManager
      val appInfo =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.getApplicationInfo(
                reactContext.packageName,
                PackageManager.ApplicationInfoFlags.of(PackageManager.GET_META_DATA.toLong()))
          } else {
            @Suppress("DEPRECATION")
            packageManager.getApplicationInfo(reactContext.packageName, PackageManager.GET_META_DATA)
          }
      val debuggable = appInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
      debuggable &&
          appInfo.metaData?.getBoolean("io.codemagic.patch.E2E_OVERRIDES_ENABLED", false) == true
    } catch (_: Exception) {
      false
    }
  }

  private fun resetDefaultReactHostSingleton(): Boolean {
    return try {
      val defaultReactHost = Class.forName("com.facebook.react.defaults.DefaultReactHost")
      val field = defaultReactHost.getDeclaredField("reactHost")
      field.isAccessible = true
      field.set(null, null)
      true
    } catch (_: Throwable) {
      false
    }
  }

  /** [answer] is set only for a request made with [HttpOptions.digest]. */
  private data class HttpBody(
    val status: Int,
    val body: String?,
    val answer: CodemagicPatchManifestAnswer? = null,
  )

  /** [accept403] answers a 403 like a 404 instead of throwing; [digest] hashes a 2xx body's bytes before decoding. */
  private data class HttpOptions(val accept403: Boolean = false, val digest: Boolean = false)

  // 200..299 -> body, 404 -> null, else throws.
  private fun readHttpBody(response: Response, options: HttpOptions): HttpBody {
    val status = response.code
    return when {
      status == 404 || (status == 403 && options.accept403) ->
          HttpBody(status, null, CodemagicPatchManifestAnswer.of(status, null).takeIf { options.digest })
      status in 200..299 && options.digest -> {
        val bytes = response.body?.bytes() ?: ByteArray(0)
        // Decoded the way ResponseBody.string() decodes, from the bytes already read.
        val text = bytes.toResponseBody(response.body?.contentType()).string()
        HttpBody(status, text, CodemagicPatchManifestAnswer.of(status, bytes))
      }
      status in 200..299 -> HttpBody(status, response.body?.string())
      else -> error("HTTP $status")
    }
  }

  // Synchronous GET on the pooled client.
  private fun getWithStatus(url: String, options: HttpOptions = HttpOptions()): HttpBody {
    val request = Request.Builder().url(url).get().build()
    CodemagicPatchExecutors.httpClient.newCall(request).execute().use { response ->
      return readHttpBody(response, options)
    }
  }

  // Async GET on a dispatcher thread, returning a joinable result for the concurrent
  // meta + candidate fetch. Same status mapping as getWithStatus; a status it throws on
  // completes the result exceptionally.
  private fun getAsync(url: String, options: HttpOptions = HttpOptions()): AsyncResult<HttpBody> {
    val result = AsyncResult<HttpBody>()
    val request = Request.Builder().url(url).get().build()
    CodemagicPatchExecutors.httpClient.newCall(request).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        result.completeExceptionally(e)
      }

      override fun onResponse(call: Call, response: Response) {
        response.use {
          try {
            result.complete(readHttpBody(it, options))
          } catch (e: Throwable) {
            result.completeExceptionally(e)
          }
        }
      }
    })
    return result
  }
}

private fun JSONObject.toWritableMap(): WritableMap =
    Arguments.createMap().also { map ->
      keys().forEach { key ->
        when (val value = get(key)) {
          JSONObject.NULL -> map.putNull(key)
          is Boolean -> map.putBoolean(key, value)
          is Int -> map.putInt(key, value)
          is Number -> map.putDouble(key, value.toDouble())
          else -> map.putString(key, value.toString())
        }
      }
    }

private fun CodemagicPatchFailedInstall.toFailedInstallMap(): WritableMap =
    Arguments.createMap().apply {
      putString("packageHash", packageHash)
      putString("reason", reason)
      putString("failedAt", failedAt)
    }
