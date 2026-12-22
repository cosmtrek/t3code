package expo.modules.t3forkcrashreporter

import android.app.Application
import android.content.Context
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3ForkCrashReporterModule : Module() {
  private fun context(): Context? =
    appContext.reactContext ?: appContext.currentActivity?.applicationContext

  private fun store(): CrashStore? = runCatching {
    val context = context() ?: return@runCatching null
    val application = context.applicationContext as? Application ?: return@runCatching null
    diagnosticsFor(application)?.let { CrashStore(context) }
  }.getOrNull()

  override fun definition() = ModuleDefinition {
    Name("T3ForkCrashReporter")

    Function("recordBreadcrumb") { event: String, dataJson: String? ->
      runCatching { currentDiagnostics()?.jsBreadcrumb(event, dataJson) }
      Unit
    }
    Function("recordHeartbeat") { routeName: String? ->
      runCatching { currentDiagnostics()?.heartbeat(routeName) }
      Unit
    }
    AsyncFunction("getPreviousSessionAsync") Coroutine { ->
      withContext(Dispatchers.IO) { store()?.readPreviousSession() }
    }
    Function("writeCrashSync") { json: String ->
      store()?.writeJsCrash(json) ?: false
    }
    AsyncFunction("writeCrashAsync") Coroutine { json: String ->
      withContext(Dispatchers.IO) { store()?.writeAsyncJsCrash(json) ?: false }
    }
    AsyncFunction("prepareExitScanAsync") Coroutine { ->
      withContext(Dispatchers.IO) { store()?.prepareExitScan() ?: false }
    }
    AsyncFunction("collectHistoricalExitInfosAsync") Coroutine { ->
      withContext(Dispatchers.IO) { store()?.collectExits() ?: 0 }
    }
    AsyncFunction("listCrashReportsAsync") Coroutine { ->
      withContext(Dispatchers.IO) { store()?.listReports().orEmpty() }
    }
    AsyncFunction("deleteCrashReportAsync") Coroutine { fileName: String ->
      withContext(Dispatchers.IO) { store()?.deleteReport(fileName) ?: false }
    }
    AsyncFunction("clearCrashReportsAsync") Coroutine { ->
      withContext(Dispatchers.IO) { checkNotNull(store()).clearReports() }
    }
    AsyncFunction("isRecordingEnabledAsync") Coroutine { ->
      withContext(Dispatchers.IO) { store()?.isEnabled() ?: false }
    }
    AsyncFunction("setRecordingEnabledAsync") Coroutine { enabled: Boolean ->
      withContext(Dispatchers.IO) {
        val changed = store()?.setEnabled(enabled) ?: false
        if (changed && !enabled) currentDiagnostics()?.resetRecordingState()
        changed
      }
    }
  }
}
