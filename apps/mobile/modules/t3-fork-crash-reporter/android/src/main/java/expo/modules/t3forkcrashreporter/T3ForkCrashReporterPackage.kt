package expo.modules.t3forkcrashreporter

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Process
import com.facebook.react.ReactHost
import com.facebook.react.bridge.ReactContext
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactNativeHostHandler
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class T3ForkCrashReporterPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context?): List<ApplicationLifecycleListener> =
    listOf(T3ForkCrashReporterLifecycleListener())

  override fun createReactNativeHostHandlers(context: Context?): List<ReactNativeHostHandler> {
    val application = runCatching { context?.applicationContext as? Application }.getOrNull()
      ?: return emptyList()
    val trail = diagnosticsFor(application) ?: return emptyList()
    return listOf(object : ReactNativeHostHandler {
      override fun onWillCreateReactInstance(useDeveloperSupport: Boolean) {
        runCatching { trail.event("react_instance.will_create") }
      }

      override fun onDidCreateReactHost(context: Context, reactNativeHost: ReactHost) {
        runCatching { trail.hostCreated(reactNativeHost) }
      }

      override fun onDidCreateReactInstance(useDeveloperSupport: Boolean, reactContext: ReactContext?) {
        runCatching { trail.instanceReady() }
      }

      override fun onReactInstanceException(useDeveloperSupport: Boolean, exception: Exception) {
        runCatching { trail.hostException(exception) }
      }
    })
  }
}

private val activeTrail = AtomicReference<DiagnosticTrail>()

internal fun diagnosticsFor(application: Application): DiagnosticTrail? = runCatching {
  val buildVariant = variant(application) ?: return@runCatching null
  val pid = Process.myPid()
  if (processName(application, pid) != application.packageName) return@runCatching null
  activeTrail.get() ?: DiagnosticTrail(
    application, ProcessIdentity(pid, System.currentTimeMillis(), buildVariant)
  ).let { candidate ->
    if (activeTrail.compareAndSet(null, candidate)) candidate else activeTrail.get()
  }
}.getOrNull()

internal fun currentDiagnostics(): DiagnosticTrail? = activeTrail.get()

class T3ForkCrashReporterLifecycleListener : ApplicationLifecycleListener {
  override fun onCreate(application: Application) {
    runCatching { install(application) }
  }

  private fun install(application: Application) {
    val trail = diagnosticsFor(application) ?: return
    if (!installed.compareAndSet(false, true)) return
    val startupIdentity = trail.identity
    val store = CrashStore(application)
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    val writing = AtomicBoolean(false)
    Thread.setDefaultUncaughtExceptionHandler { crashingThread, error ->
      try {
        if (writing.compareAndSet(false, true)) {
          try {
            store.recordJvmCrash(trail.identity, error)
          } finally {
            writing.set(false)
          }
        }
      } catch (_: Throwable) {
        // Even a reporter failure must leave Android's crash handling intact.
      } finally {
        previous?.uncaughtException(crashingThread, error)
      }
    }

    trail.install()
    thread(name = "t3-fork-crash-metadata") {
      runCatching {
        @Suppress("DEPRECATION")
        val info = application.packageManager.getPackageInfo(application.packageName, 0)
        @Suppress("DEPRECATION")
        val build = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        val identity = startupIdentity.copy(version = info.versionName, build = build.toString())
        trail.identity = identity
        store.recordProcess(identity)
      }
      runCatching {
        val workManager = Class.forName("androidx.work.WorkManager")
        val instance = workManager.getMethod("getInstance", Context::class.java)
          .invoke(null, application)
        workManager.getMethod("cancelUniqueWork", String::class.java)
          .invoke(instance, "eas-observe-dispatch")
      }
    }
  }

  companion object {
    private val installed = AtomicBoolean(false)
  }
}

private const val VARIANT_KEY = "expo.modules.t3forkcrashreporter.VARIANT"

private fun variant(application: Application): String? {
  application.applicationInfo.metaData?.getString(VARIANT_KEY)?.let { return it }
  // ApplicationInfo may lack metadata without a PackageManager round trip.
  val id = application.resources.getIdentifier(
    "t3_fork_crash_reporter_variant", "string", application.packageName
  )
  return if (id == 0) null else application.resources.getString(id)
}

private fun processName(application: Application, pid: Int): String? {
  if (Build.VERSION.SDK_INT >= 28) return Application.getProcessName()
  val manager = application.getSystemService(ActivityManager::class.java) ?: return null
  return manager.runningAppProcesses?.firstOrNull { it.pid == pid }?.processName
}
