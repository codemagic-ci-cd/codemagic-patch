package io.codemagic.patch

import android.app.Activity
import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.Application
import android.content.Context
import android.os.Bundle
import java.util.concurrent.atomic.AtomicBoolean

/**
 * A headless launch cannot call notifyAppReady. Charging it could roll back a package the
 * user has never seen.
 */
internal object CodemagicPatchLaunchVisibility {
  /**
   * True when the process is in the foreground or visible.
   *
   * When the platform cannot answer, the launch is treated as visible: charging
   * it is what the SDK always did, so an unknown never weakens rollback. The
   * same holds for the few processes with no UI that still report these
   * importances, such as one bound by the app on screen or one holding an
   * overlay window.
   */
  fun isUserFacing(): Boolean {
    val process = RunningAppProcessInfo()
    try {
      ActivityManager.getMyMemoryState(process)
    } catch (_: RuntimeException) {
      return true
    }
    return process.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
        process.importance == RunningAppProcessInfo.IMPORTANCE_VISIBLE
  }

  /**
   * Charge before first render when possible. Start and resume also cover activities created
   * before registration.
   */
  fun runOnNextActivity(context: Context, action: () -> Unit): Boolean {
    val application = context.applicationContext as? Application ?: return false
    val ran = AtomicBoolean(false)
    application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
      private fun runOnce() {
        if (!ran.compareAndSet(false, true)) return
        application.unregisterActivityLifecycleCallbacks(this)
        action()
      }

      override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = runOnce()
      override fun onActivityStarted(activity: Activity) = runOnce()
      override fun onActivityResumed(activity: Activity) = runOnce()
      override fun onActivityPaused(activity: Activity) {}
      override fun onActivityStopped(activity: Activity) {}
      override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
      override fun onActivityDestroyed(activity: Activity) {}
    })
    return true
  }
}
