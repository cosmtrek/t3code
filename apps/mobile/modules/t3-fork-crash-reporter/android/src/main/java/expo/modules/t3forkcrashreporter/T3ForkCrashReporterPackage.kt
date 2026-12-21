package expo.modules.t3forkcrashreporter

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Process
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class T3ForkCrashReporterPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context?): List<ApplicationLifecycleListener> =
    listOf(T3ForkCrashReporterLifecycleListener())
}

class T3ForkCrashReporterLifecycleListener : ApplicationLifecycleListener {
  override fun onCreate(application: Application) {
    val startedAt = System.currentTimeMillis()
    val pid = Process.myPid()
    val variant = variant(application) ?: return
    if (!installed.compareAndSet(false, true)) return

    val startupIdentity = ProcessIdentity(pid, startedAt, variant)
    val resolvedIdentity = AtomicReference<ProcessIdentity>()
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    val writing = AtomicBoolean(false)
    Thread.setDefaultUncaughtExceptionHandler { crashingThread, error ->
      try {
        if (writing.compareAndSet(false, true)) {
          try {
            val identity = resolvedIdentity.get() ?: startupIdentity.takeIf {
              processName(application, pid) == application.packageName
            }
            if (identity != null) CrashStore(application).recordJvmCrash(identity, error)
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

    thread(name = "t3-fork-crash-metadata") {
      val name = runCatching { processName(application, pid) }.getOrNull()
      if (name != application.packageName) return@thread
      runCatching {
        @Suppress("DEPRECATION")
        val info = application.packageManager.getPackageInfo(application.packageName, 0)
        @Suppress("DEPRECATION")
        val build = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        val identity = startupIdentity.copy(version = info.versionName, build = build.toString())
        resolvedIdentity.set(identity)
        CrashStore(application).recordProcess(identity)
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

  companion object {
    private const val VARIANT_KEY = "expo.modules.t3forkcrashreporter.VARIANT"
    private val installed = AtomicBoolean(false)
  }
}
