package expo.modules.t3forkcrashreporter

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3ForkCrashReporterModule : Module() {
  private fun store(): CrashStore? = appContext.reactContext?.let(::CrashStore)

  override fun definition() = ModuleDefinition {
    Name("T3ForkCrashReporter")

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
      withContext(Dispatchers.IO) { store()?.setEnabled(enabled) ?: false }
    }
  }
}
