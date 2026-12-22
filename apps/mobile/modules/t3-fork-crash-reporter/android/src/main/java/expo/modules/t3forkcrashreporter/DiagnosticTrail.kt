package expo.modules.t3forkcrashreporter

import android.app.Activity
import android.app.Application
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.FragmentManager
import com.facebook.react.ReactHost
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.lang.reflect.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

internal class DiagnosticTrail(
  private val application: Application,
  @Volatile var identity: ProcessIdentity
) : Application.ActivityLifecycleCallbacks, ComponentCallbacks2 {
  private val store = CrashStore(application)
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadScheduledExecutor()
  private val events = ArrayDeque<JSONObject>()
  private var pendingSave: ScheduledFuture<*>? = null
  private var stallCheck: ScheduledFuture<*>? = null
  private val softTimes = ArrayDeque<Long>()
  private val softReportTimes = ArrayDeque<Long>()
  private var lastBlank: Long? = null
  private var lastHostException: Long? = null
  private var host = WeakReference<ReactHost>(null)
  private var instanceCount = 0
  private var route: String? = null
  private var heartbeat: Long? = null
  private var stalled = false
  private var trimLevel: Int? = null

  // Views and fragments are read on the main thread. Fatal callbacks on other threads use the last sample.
  private var activity = WeakReference<Activity>(null)
  private var activityState = "created"
  private var lastViewSample = 0L
  private var resumedAt = 0L
  private var viewState = JSONObject()
  private var blankSurface = false
  private var foreground = false
  private var focused = false
  private val focusListener = ViewTreeObserver.OnWindowFocusChangeListener {
    runCatching { activity.get()?.let(::sample) }
  }
  private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener {
    runCatching {
      if (SystemClock.uptimeMillis() - lastViewSample >= 500L) activity.get()?.let(::sample)
    }
  }
  private val blankCheck = Runnable {
    runCatching {
      val current = activity.get() ?: return@runCatching
      sample(current)
      synchronized(this) {
        val now = SystemClock.uptimeMillis()
        if (foreground && focused && heartbeat != null && blankSurface &&
          lastBlank?.let { now - it < MINUTE } != true && store.isEnabled()
        ) {
          lastBlank = now
          event("blank_screen")
          val diagnostics = snapshot()
          worker.execute { runCatching { report("blank_screen", false, diagnostics = diagnostics) } }
        }
      }
    }
  }

  fun install() {
    runCatching { application.registerActivityLifecycleCallbacks(this) }
    runCatching { application.registerComponentCallbacks(this) }
    runCatching {
      val logger = Class.forName("com.facebook.react.bridge.ReactSoftExceptionLogger")
      val listener = Class.forName(logger.name + "\$ReactSoftExceptionListener")
      val proxy = Proxy.newProxyInstance(listener.classLoader, arrayOf(listener)) { self, method, args ->
        runCatching {
          when (method.name) {
            "equals" -> self === args?.getOrNull(0)
            "hashCode" -> System.identityHashCode(self)
            "toString" -> "T3ForkSoftExceptionListener"
            "logSoftException" -> {
              softException(args?.getOrNull(0) as? String, args?.getOrNull(1) as? Throwable)
              null
            }
            else -> null
          }
        }.getOrDefault(null)
      }
      logger.getMethod("addListener", listener).invoke(null, proxy)
    }
  }

  @Synchronized
  fun event(name: String, data: JSONObject? = null) {
    if (!store.isEnabled()) return
    if (events.size == 40) events.removeFirst()
    events.addLast(JSONObject().apply {
      put("at", System.currentTimeMillis())
      put("uptimeMs", SystemClock.uptimeMillis())
      put("event", name)
      put("data", data)
    })
    queueSave()
  }

  @Synchronized
  private fun queueSave(immediate: Boolean = false) {
    if (!store.isEnabled()) return
    if (pendingSave != null && !immediate) return
    pendingSave?.cancel(false)
    pendingSave = worker.schedule({
      runCatching {
        val diagnostics = synchronized(this) {
          pendingSave = null
          snapshot()
        }
        store.writeSession(identity, diagnostics)
      }
    }, if (immediate) 0L else 1_000L, TimeUnit.MILLISECONDS)
  }

  @Synchronized
  fun snapshot() = JSONObject().apply {
    put("at", System.currentTimeMillis())
    put("uptimeMs", SystemClock.uptimeMillis())
    put("breadcrumbs", JSONArray(events.toList()))
    put("snapshot", JSONObject().apply {
      put("activity", viewState.optJSONObject("activity"))
      put("fragment", viewState.optJSONObject("fragment"))
      put("fragmentCount", viewState.optInt("fragmentCount"))
      put("visibleFragmentCount", viewState.optInt("visibleFragmentCount"))
      put("content", viewState.optJSONObject("content"))
      put("reactHostState", runCatching { host.get()?.lifecycleState?.name }.getOrNull())
      put("reactInstanceCreateCount", instanceCount)
      put("lastRouteName", route)
      put("hasJsUiMounted", heartbeat != null)
      put("lastJsHeartbeatUptimeMs", heartbeat)
      put("lastTrimLevel", trimLevel)
      put(
        "disableViewPreallocationAndroid",
        runCatching { ReactNativeFeatureFlags.disableViewPreallocationAndroid() }.getOrNull(),
      )
    })
  }

  @Synchronized
  fun heartbeat(name: String?) {
    if (!store.isEnabled()) return
    route = routeName(name)
    heartbeat = SystemClock.uptimeMillis()
    stalled = false
    queueSave()
  }

  @Synchronized
  fun jsBreadcrumb(name: String, json: String?) {
    if (!store.isEnabled()) return
    val data = json?.takeIf { it.length <= 1024 }?.let(::JSONObject)
    when (name) {
      "nav.route" -> {
        route = routeName(data?.optString("route"))
        event(name, JSONObject().put("route", route ?: JSONObject.NULL))
      }
      "app_state" -> {
        val state = data?.optString("state")
        if (state in setOf("active", "background", "inactive", "unknown", "extension")) {
          event(name, JSONObject().put("state", state))
        }
      }
      "welcome_signout.visible", "welcome_signout.hidden" -> event(name)
    }
  }

  @Synchronized
  fun resetRecordingState() {
    events.clear()
    route = null
    heartbeat = null
    stalled = false
  }

  @Synchronized
  fun hostCreated(reactHost: ReactHost) {
    host = WeakReference(reactHost)
    event("react_host.created")
    reactHost.addBeforeDestroyListener { runCatching { beforeDestroy() } }
  }

  @Synchronized
  fun instanceReady() {
    instanceCount++
    event("react_instance.ready")
  }

  fun hostException(error: Exception) {
    runCatching { sampleIfMain() }
    val diagnostics = synchronized(this) {
      if (!store.isEnabled()) return
      event("react_host.exception")
      snapshot()
    }
    store.writeSession(identity, diagnostics)
    if (report("react_host_exception", true, error, diagnostics)) {
      synchronized(this) { lastHostException = SystemClock.uptimeMillis() }
    }
  }

  private fun beforeDestroy() {
    runCatching { sampleIfMain() }
    val (diagnostics, foregroundTeardown) = synchronized(this) {
      if (!store.isEnabled()) return
      event("react_host.before_destroy")
      val recentException = lastHostException?.let { SystemClock.uptimeMillis() - it < 5_000L } == true
      (snapshot() to (foreground && !recentException)).also {
        heartbeat = null
        stalled = false
      }
    }
    store.writeSession(identity, diagnostics)
    if (foregroundTeardown) report("react_host_destroy", true, diagnostics = diagnostics)
  }

  @Synchronized
  private fun softException(category: String?, error: Throwable?) {
    runCatching { Log.e(category ?: "ReactSoftException", "Unhandled SoftException", error) }
    if (error == null || !store.isEnabled()) return
    val now = SystemClock.uptimeMillis()
    if (withinRate(softTimes, now, 5)) {
      event("soft_exception", JSONObject().apply {
        // RN's verbose categories append the exception message after a pipe.
        put("category", category?.substringBefore('|')?.takeIf(categoryPattern::matches)?.let { CrashStore.redact(it) })
        put("exception", className(error))
      })
    }
    if (foreground && withinRate(softReportTimes, now, 3)) {
      val diagnostics = snapshot()
      worker.execute { runCatching { report("soft_exception", false, error, diagnostics) } }
    }
  }

  private fun report(kind: String, fatal: Boolean, error: Throwable? = null, diagnostics: JSONObject): Boolean =
    store.recordDiagnosticReport(identity, kind, fatal, error, diagnostics)

  private fun checkStall() {
    val diagnostics = synchronized(this) {
      val last = heartbeat ?: return
      if (!foreground || !focused || stalled || !store.isEnabled() ||
        SystemClock.uptimeMillis() - maxOf(last, resumedAt) < 25_000L
      ) return
      stalled = true
      event("js_stall")
      snapshot()
    }
    report("js_stall", false, diagnostics = diagnostics)
  }

  fun sampleIfMain() {
    if (Looper.myLooper() == Looper.getMainLooper()) activity.get()?.let(::sample)
  }

  private fun sample(current: Activity) {
    lastViewSample = SystemClock.uptimeMillis()
    val decor = current.window.peekDecorView()
    val content = decor?.findViewById<ViewGroup>(android.R.id.content)
    val fragments = (current as? FragmentActivity)?.supportFragmentManager?.let(::fragments).orEmpty()
    val visibleFragments = fragments.filter {
      it.isResumed && it.isVisible && it.view?.let(::visibleView) == true
    }
    val top = visibleFragments.lastOrNull() ?: fragments.lastOrNull()
    val visibleChildren = content?.let { parent ->
      (0 until parent.childCount).count { visibleView(parent.getChildAt(it)) }
    } ?: 0
    val windowFocused = decor?.hasWindowFocus() == true
    synchronized(this) {
      focused = windowFocused
      blankSurface = visibleChildren == 0 || visibleFragments.isEmpty()
      viewState = JSONObject().apply {
        put("activity", JSONObject().apply {
          put("name", className(current))
          put("state", activityState)
          put("hasWindowFocus", windowFocused)
          put("changingConfigurations", current.isChangingConfigurations)
          put("finishing", current.isFinishing)
        })
        put("fragment", top?.let {
          JSONObject().apply {
            put("name", className(it))
            put("added", it.isAdded)
            put("visible", it.isVisible)
            put("hasView", it.view != null)
            put("viewAttached", it.view?.isAttachedToWindow == true)
          }
        })
        put("fragmentCount", fragments.size)
        put("visibleFragmentCount", visibleFragments.size)
        put("content", JSONObject().apply {
          put("childCount", content?.childCount ?: 0)
          put("visibleChildCount", visibleChildren)
          put("hasVisibleSubtree", visibleChildren > 0)
          put("width", content?.width ?: 0)
          put("height", content?.height ?: 0)
        })
      }
    }
  }

  private fun fragments(manager: FragmentManager): List<Fragment> =
    manager.fragments.flatMap { fragment ->
      listOf(fragment) + if (fragment.isAdded) fragments(fragment.childFragmentManager) else emptyList()
    }

  private fun updateActivity(current: Activity, state: String) {
    activity = WeakReference(current)
    activityState = state
    synchronized(this) {
      foreground = state == "resumed"
      if (foreground) resumedAt = SystemClock.uptimeMillis()
    }
    runCatching { sample(current) }
    event("activity.$state", JSONObject().put("name", className(current)))
  }

  private fun stopChecks(current: Activity) {
    synchronized(this) {
      foreground = false
      stallCheck?.cancel(false)
      stallCheck = null
    }
    main.removeCallbacks(blankCheck)
    current.window.peekDecorView()?.viewTreeObserver?.takeIf { it.isAlive }?.apply {
      removeOnWindowFocusChangeListener(focusListener)
      removeOnGlobalLayoutListener(layoutListener)
    }
  }

  private val fragmentCallbacks = object : FragmentManager.FragmentLifecycleCallbacks() {
    override fun onFragmentViewCreated(fm: FragmentManager, f: Fragment, v: View, savedInstanceState: Bundle?) {
      runCatching { fragmentEvent(f, "view_created") }
    }

    override fun onFragmentResumed(fm: FragmentManager, f: Fragment) {
      runCatching { fragmentEvent(f, "resumed") }
    }

    override fun onFragmentViewDestroyed(fm: FragmentManager, f: Fragment) {
      runCatching { fragmentEvent(f, "view_destroyed") }
    }

    override fun onFragmentDetached(fm: FragmentManager, f: Fragment) {
      runCatching { fragmentEvent(f, "detached") }
    }
  }

  private fun fragmentEvent(fragment: Fragment, state: String) {
    event("fragment.$state", JSONObject().put("name", className(fragment)))
    val current = activity.get() ?: return
    if (fragment.activity != null && fragment.activity !== current) return
    runCatching { sample(current) }
    if (state == "view_created") main.removeCallbacks(blankCheck)
    if (state == "view_destroyed" || state == "detached") {
      if (!synchronized(this) { foreground && heartbeat != null && store.isEnabled() }) return
      main.removeCallbacks(blankCheck)
      main.postDelayed(blankCheck, 1_500L)
    }
  }

  override fun onActivityCreated(current: Activity, savedInstanceState: Bundle?) {
    runCatching {
      (current as? FragmentActivity)?.supportFragmentManager?.registerFragmentLifecycleCallbacks(fragmentCallbacks, true)
      if (activityState != "resumed") updateActivity(current, "created")
    }
  }

  override fun onActivityStarted(current: Activity) {
    runCatching { if (activityState != "resumed") updateActivity(current, "started") }
  }

  override fun onActivityResumed(current: Activity) {
    runCatching {
      activity.get()?.let(::stopChecks)
      updateActivity(current, "resumed")
      current.window.decorView.viewTreeObserver.apply {
        addOnWindowFocusChangeListener(focusListener)
        addOnGlobalLayoutListener(layoutListener)
      }
      synchronized(this) {
        stallCheck = worker.scheduleWithFixedDelay({ runCatching { checkStall() } }, 10, 10, TimeUnit.SECONDS)
      }
    }
  }

  override fun onActivityPaused(current: Activity) {
    runCatching {
      if (activity.get() !== current) return
      stopChecks(current)
      updateActivity(current, "paused")
      queueSave(immediate = true)
    }
  }

  override fun onActivityStopped(current: Activity) {
    runCatching { if (activity.get() === current) updateActivity(current, "stopped") }
  }

  override fun onActivityDestroyed(current: Activity) {
    runCatching {
      (current as? FragmentActivity)?.supportFragmentManager?.unregisterFragmentLifecycleCallbacks(fragmentCallbacks)
      if (activity.get() !== current) return
      stopChecks(current)
      updateActivity(current, "destroyed")
      activity.clear()
      queueSave(immediate = true)
    }
  }

  override fun onActivitySaveInstanceState(current: Activity, outState: Bundle) = Unit

  override fun onTrimMemory(level: Int) {
    runCatching {
      synchronized(this) {
        trimLevel = level
        event("memory.trim", JSONObject().put("level", level))
        queueSave(immediate = true)
      }
    }
  }

  @Deprecated("Deprecated in Android ComponentCallbacks2")
  override fun onLowMemory() = Unit
  override fun onConfigurationChanged(newConfig: Configuration) = Unit

  companion object {
    private const val MINUTE = 60_000L
    private val routePattern = Regex("[A-Za-z][A-Za-z0-9_]*( > [A-Za-z][A-Za-z0-9_]*)*")
    private val categoryPattern = Regex("[A-Za-z][A-Za-z0-9_.:]{0,95}")
    private fun routeName(value: String?) =
      value?.takeIf { it.length <= 240 && routePattern.matches(it) }?.let { CrashStore.redact(it) }

    private fun className(value: Any) = CrashStore.redact(value.javaClass.simpleName.take(96))

    private fun visibleView(view: View) =
      view.isShown && view.isAttachedToWindow && view.width > 0 && view.height > 0 && view.alpha > 0

    private fun withinRate(times: ArrayDeque<Long>, now: Long, limit: Int): Boolean {
      while (times.firstOrNull()?.let { now - it >= MINUTE } == true) times.removeFirst()
      if (times.size >= limit) return false
      times.addLast(now)
      return true
    }
  }
}
