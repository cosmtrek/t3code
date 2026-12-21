package expo.modules.t3forkcrashreporter

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Process
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

internal data class ProcessIdentity(
  val pid: Int,
  val startedAt: Long,
  val variant: String,
  val version: String? = null,
  val build: String? = null
)

internal class CrashStore(private val context: Context) {
  private val root = File(context.noBackupFilesDir, "fork-crashes")
  private val meta = File(root, "meta")
  private val preference = File(meta, "recording")
  private val seenFile = File(meta, "seen-exits.json")

  private fun recordingState(): String? = if (preference.exists()) preference.readText() else null

  fun isEnabled(): Boolean = runCatching { recordingState() != "disabled" }.getOrDefault(false)

  fun prepareExitScan(): Boolean = synchronized(maintenance) {
    if (isEnabled()) return@synchronized true
    maintainReports()
    processHistory()
    false
  }

  fun setEnabled(enabled: Boolean): Boolean = synchronized(maintenance) {
    if (enabled == isEnabled()) return@synchronized true
    writeAtomically(preference, if (enabled) System.currentTimeMillis().toString() else "disabled")
  }

  fun recordProcess(identity: ProcessIdentity) {
    writeAtomically(File(meta, "proc-${identity.pid}.json"), JSONObject().apply {
      put("pid", identity.pid)
      put("versionName", identity.version ?: JSONObject.NULL)
      put("versionCode", identity.build)
      put("startedAt", identity.startedAt)
      put("variant", identity.variant)
    }.toString())
  }

  fun recordJvmCrash(identity: ProcessIdentity, error: Throwable) {
    if (!isEnabled()) return
    val now = System.currentTimeMillis()
    val id = UUID.randomUUID().toString()
    val app = appDetails(identity.version, identity.build).put("variant", identity.variant)
    val details = JSONObject().apply {
      put("message", redact(error.message.orEmpty()))
      put("stack", redact(error.stackTraceToString()))
    }
    val report = envelope(id, "jvm", now, true, app)
      .put("sessionId", "${identity.pid}-${identity.startedAt}")
      .put("error", details)
    bounded(report, details, "stack", "message")?.let { writeReport(now, id, it) }
  }

  fun writeJsCrash(json: String): Boolean =
    isEnabled() && writeReport(System.currentTimeMillis(), UUID.randomUUID().toString(), json)

  fun writeAsyncJsCrash(json: String): Boolean = synchronized(maintenance) {
    if (!writeJsCrash(json)) return@synchronized false
    maintainReports()
    true
  }

  private fun writeReport(at: Long, id: String, content: String): Boolean =
    content.length <= MAX_BYTES && content.toByteArray(Charsets.UTF_8).size <= MAX_BYTES &&
      writeAtomically(File(root, "crash-$at-$id.json"), content)

  fun collectExits(): Int = synchronized(maintenance) {
    val state = runCatching { recordingState() }.getOrElse { return@synchronized 0 }
    maintainReports()
    val processes = processHistory()
    if (state == "disabled" || Build.VERSION.SDK_INT < 30) return@synchronized 0
    val enabledAfter = state?.toLongOrNull() ?: 0
    importExits(processes, enabledAfter).also { maintainReports() }
  }

  private fun processHistory(): Map<Int, JSONObject> {
    cleanTemporaryWrites(meta, System.currentTimeMillis())
    val entries = meta.listFiles().orEmpty().mapNotNull { file ->
      if (!processFile.matches(file.name)) return@mapNotNull null
      val data = runCatching { JSONObject(file.readText()) }.getOrNull() ?: return@mapNotNull null
      file to data
    }.sortedByDescending { (_, data) -> data.optLong("startedAt") }
    val currentPid = Process.myPid()
    val current = entries.filter { (_, data) -> data.optInt("pid") == currentPid }
    val others = entries.filter { (_, data) -> data.optInt("pid") != currentPid }
    others.drop(15).forEach { (file, _) -> file.delete() }
    return (current + others.take(15)).associate { (_, data) -> data.optInt("pid") to data }
  }

  @android.annotation.TargetApi(30)
  private fun importExits(processes: Map<Int, JSONObject>, enabledAfter: Long): Int {
    val manager = context.getSystemService(ActivityManager::class.java) ?: return 0
    val exits = runCatching {
      manager.getHistoricalProcessExitReasons(context.packageName, 0, 0)
    }.getOrElse { return 0 }
    val saved = runCatching { readSeenExits() }.getOrElse { return 0 }
    val clearedThrough = saved.optLong("clearedThrough")
    var prunedThrough = saved.optString("prunedThrough")
    val seen = runCatching {
      val stored = saved.optJSONArray("ids") ?: JSONArray()
      (0 until stored.length()).map { stored.getString(it) }
        .filter { exitIdPattern.matches(it) }.takeLast(64).toMutableSet()
    }.getOrDefault(linkedSetOf())
    @Suppress("DEPRECATION")
    val collectorVersion = context.packageManager.getPackageInfo(context.packageName, 0).versionName
    var imported = 0
    val mainExits = exits.filter { it.processName == context.packageName }
      .sortedWith(compareBy<ApplicationExitInfo> { it.timestamp }.thenBy(::exitId))
    val expiry = System.currentTimeMillis() - MAX_AGE_MS
    for (info in mainExits) {
      if (info.timestamp <= clearedThrough || info.timestamp < maxOf(expiry, enabledAfter)) continue
      val reasonName = exitReasonName(info.reason) ?: continue
      val id = exitId(info)
      if (id in seen || orderingKey(id) <= prunedThrough) continue
      val process = processes[info.pid]?.takeIf { metadata ->
        val startedAt = metadata.optLong("startedAt")
        mainExits.firstOrNull { it.pid == info.pid && it.timestamp >= startedAt } == info
      }
      val app = appDetails(
        process?.takeUnless { it.isNull("versionName") }?.optString("versionName"),
        process?.optString("versionCode")
      )
      if (process == null) app.put("collectedByAppVersion", collectorVersion ?: JSONObject.NULL)
      else app.put("variant", process.optString("variant"))
      val details = JSONObject().apply {
        put("pid", info.pid)
        put("description", redact(info.description.orEmpty()))
        put("reason", info.reason)
        put("reasonName", reasonName)
        put("status", info.status)
        put("importance", info.importance)
        put("pssKb", info.pss)
        put("rssKb", info.rss)
      }
      if (info.reason == ApplicationExitInfo.REASON_CRASH_NATIVE && Build.VERSION.SDK_INT >= 31) {
        details.put("traceFormat", "protobuf_omitted")
      } else {
        runCatching {
          info.traceInputStream?.use { stream ->
            val trace = readTrace(stream)
            if (trace == null) {
              details.put("traceFormat", "binary_omitted")
            } else {
              details.put("trace", redact(trace))
              details.put("traceFormat", "text")
            }
          }
        }
      }
      val report = envelope(id, "android_exit", info.timestamp, true, app).put("exitInfo", details)
      val json = bounded(report, details, "trace", "description") ?: break
      val file = File(root, "crash-${info.timestamp}-$id.json")
      if (!file.isFile) {
        if (!writeReport(info.timestamp, id, json)) break
        imported++
      }
      val ordered = (seen + id).sortedBy(::orderingKey)
      val nextSeen = ordered.takeLast(64)
      val dropped = ordered.dropLast(nextSeen.size).lastOrNull()
      if (dropped != null) prunedThrough = maxOf(prunedThrough, orderingKey(dropped))
      saved.put("ids", JSONArray(nextSeen)).put("prunedThrough", prunedThrough)
      if (!writeAtomically(seenFile, saved.toString())) break
      seen.clear()
      seen.addAll(nextSeen)
    }
    return imported
  }

  @android.annotation.TargetApi(30)
  private fun exitId(info: ApplicationExitInfo): String =
    "${info.pid}_${info.timestamp}_${info.reason}_${info.status}"

  private fun orderingKey(id: String): String = id.split('_', limit = 3)[1].padStart(19, '0') + "_" + id

  fun listReports(): List<Map<String, String>> = synchronized(maintenance) {
    maintainReports()
    reports().sortedByDescending(::timestamp).mapNotNull { file ->
      runCatching {
        if (file.length() > MAX_BYTES) return@runCatching null
        val json = file.readText()
        JSONObject(json)
        mapOf("fileName" to file.name, "json" to json)
      }.getOrNull() ?: run {
        file.delete()
        null
      }
    }
  }

  fun deleteReport(name: String): Boolean = synchronized(maintenance) {
    reportFile.matches(name) && File(root, name).let { it.isFile && it.delete() }
  }

  private fun readSeenExits(): JSONObject =
    if (seenFile.exists()) JSONObject(seenFile.readText()) else JSONObject()

  fun clearReports(): Int = synchronized(maintenance) {
    val saved = readSeenExits()
    saved.put("clearedThrough", maxOf(saved.optLong("clearedThrough"), System.currentTimeMillis()))
    check(writeAtomically(seenFile, saved.toString())) { "Could not save the crash history cutoff" }
    val files = reports()
    val removed = files.count { it.delete() || !it.exists() }
    check(removed == files.size) { "Could not delete every crash report" }
    removed
  }

  private fun reports(): List<File> =
    root.listFiles().orEmpty().filter { it.isFile && reportFile.matches(it.name) }

  private fun maintainReports() {
    val now = System.currentTimeMillis()
    cleanTemporaryWrites(root, now)
    val remaining = reports().filter { file ->
      now - timestamp(file) <= MAX_AGE_MS || !file.delete()
    }
    remaining.sortedByDescending(::timestamp).drop(20).forEach { it.delete() }
  }

  private fun cleanTemporaryWrites(dir: File, now: Long) {
    dir.listFiles().orEmpty().filter { file ->
      file.isFile && file.name.startsWith(".write-") && file.name.endsWith(".tmp") &&
        now - file.lastModified() > 5 * 60_000L
    }.forEach { it.delete() }
  }

  private fun timestamp(file: File): Long = file.name.substringAfter('-').substringBefore('-').toLongOrNull() ?: 0

  private fun appDetails(version: String?, build: String?) = JSONObject().apply {
    put("version", version ?: JSONObject.NULL)
    put("buildNumber", build ?: JSONObject.NULL)
    put("platform", "android")
    put("osVersion", Build.VERSION.RELEASE)
    put("deviceModel", Build.MODEL)
  }

  companion object {
    private const val MAX_AGE_MS = 14 * 24 * 60 * 60_000L
    private const val MAX_BYTES = 48 * 1024
    private const val MAX_TRACE = 24 * 1024
    private val maintenance = Any()
    private val reportFile = Regex("^crash-[0-9]+-[a-zA-Z0-9_-]+\\.json$")
    private val exitIdPattern = Regex("^[0-9]+_[0-9]+_[0-9]+_-?[0-9]+$")
    private val processFile = Regex("^proc-[0-9]+\\.json$")
    private val jsonCredentials = Regex(
      """(?i)("(?:authorization|(?:set-)?cookie|wsTicket|dpop|[a-z0-9_]*(?:token|key|secret))"\s*:\s*)"(?:[^"\\]|\\[\s\S])*+(?:"|\\?$)"""
    )
    private val headers = Regex("""(?im)\b(authorization|(?:set-)?cookie)\s*[:=][^\r\n]*""")
    private val dpopHeader = Regex("""(?im)\b(dpop)\s*:[^\r\n]*""")
    private val bearer = Regex("""(?i)\bBearer\s+[^\s"',;]+""")
    private val queryParameters = Regex("""(?i)([?&](?:wsTicket|dpop|[a-z0-9_]*token|[a-z0-9_]*key|[a-z0-9_]*secret)=)[^\s&#"']+""")
    private val parameters = Regex("""(?i)\b(wsTicket|dpop|[a-z0-9_]*token|[a-z0-9_]*key|[a-z0-9_]*secret)=([^\s&#"',;]+)""")

    private fun redact(text: String): String {
      val fieldsRedacted = jsonCredentials.replace(text) { it.groupValues[1] + "\"[REDACTED]\"" }
      val headersRedacted = dpopHeader.replace(
        headers.replace(fieldsRedacted) { it.groupValues[1] + ": [REDACTED]" }
      ) { it.groupValues[1] + ": [REDACTED]" }
      val queryRedacted = queryParameters.replace(
        bearer.replace(headersRedacted, "Bearer [REDACTED]")
      ) { it.groupValues[1] + "[REDACTED]" }
      return parameters.replace(queryRedacted) { it.groupValues[1] + "=[REDACTED]" }
    }

    private fun writeAtomically(file: File, content: String): Boolean = runCatching {
      val directory = file.parentFile ?: return@runCatching false
      directory.mkdirs()
      val temp = File.createTempFile(".write-", ".tmp", directory)
      try {
        temp.writeText(content, Charsets.UTF_8)
        temp.renameTo(file)
      } finally {
        temp.delete()
      }
    }.getOrDefault(false)

    private fun envelope(id: String, kind: String, at: Long, fatal: Boolean, app: JSONObject) =
      JSONObject().apply {
        put("reportId", id)
        put("kind", kind)
        put("fatal", fatal)
        put("occurredAt", SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
          timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date(at)))
        put("sessionId", JSONObject.NULL)
        put("app", app)
      }

    private fun bounded(report: JSONObject, details: JSONObject, vararg fields: String): String? {
      fun fitting(): String? = report.toString().takeIf { it.toByteArray(Charsets.UTF_8).size <= MAX_BYTES }
      fitting()?.let { return it }
      for (field in fields) {
        val original = details.optString(field)
        details.remove(field)
        var best = fitting() ?: continue
        var min = 1
        var max = original.length
        while (min <= max) {
          val index = (min + max) / 2
          val end = if (original[index - 1].isHighSurrogate()) index - 1 else index
          details.put(field, original.take(end) + "…")
          val candidate = fitting()
          if (candidate == null) {
            max = index - 1
          } else {
            best = candidate
            min = index + 1
          }
        }
        return best
      }
      return null
    }

    private fun readTrace(stream: InputStream): String? {
      val data = ByteArray(MAX_TRACE + 1)
      var size = 0
      while (size < data.size) {
        val count = stream.read(data, size, data.size - size)
        if (count <= 0) break
        size += count
      }
      val decoder = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
      val input = ByteBuffer.wrap(data, 0, minOf(size, MAX_TRACE))
      val output = java.nio.CharBuffer.allocate(input.remaining())
      val result = decoder.decode(input, output, size <= MAX_TRACE)
      if (result.isError) return null
      output.flip()
      return output.toString().takeUnless { text ->
        text.any { it.isISOControl() && it !in "\r\n\t\u000c" }
      }
    }

    @android.annotation.TargetApi(30)
    private fun exitReasonName(reason: Int): String? = when (reason) {
      ApplicationExitInfo.REASON_CRASH -> "CRASH"
      ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
      ApplicationExitInfo.REASON_ANR -> "ANR"
      ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
      ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
      ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
      ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
      else -> null
    }
  }
}
