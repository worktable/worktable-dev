package dev.worktable.device

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * This phone's line to Google's push service, straight through Play services
 * and never through another app. Used from ThreadAlerts' worker only.
 */
internal object PushLine {
  sealed interface Line
  class Opened(val phone: JSONObject) : Line
  /** Without Google Play services there is no line to open. */
  object Unavailable : Line
  object Failed : Line

  val http: OkHttpClient = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .connectTimeout(8, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()
  @Volatile private var waiting: CompletableFuture<Line>? = null

  /** The status and, from a Worktable that can send, its public key. */
  fun ask(request: Request): Pair<Int, String?> = http.newCall(request).execute().use {
    if (it.isSuccessful) keepSession(it)
    val key = if (it.isSuccessful) JSONObject(it.peekBody(4096).string()).getString("publicKey") else null
    it.code to key
  }

  fun json(body: JSONObject): RequestBody = body.toString().toRequestBody("application/json".toMediaType())

  fun open(c: Context, key: String): Line {
    val line = CompletableFuture<Line>()
    waiting = line
    try {
      UnifiedPush.saveDistributor(c, c.packageName)
      UnifiedPush.register(c, vapid = key)
      return line.get(20, TimeUnit.SECONDS)
    } catch (_: Exception) {
      return Failed
    } finally {
      waiting = null
    }
  }

  fun close(c: Context) = UnifiedPush.unregister(c)

  /** Google's answer, or news nobody asked for, such as a new address. */
  fun heard(c: Context, line: Line) {
    val asked = waiting
    if (asked != null) asked.complete(line)
    else if (line is Opened) CheckAlerts.soon(c)
  }
}

class ThreadPush : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    val keys = endpoint.pubKeySet ?: return PushLine.heard(this, PushLine.Failed)
    PushLine.heard(this, PushLine.Opened(JSONObject()
      .put("endpoint", endpoint.url).put("p256dh", keys.pubKey).put("auth", keys.auth)))
  }

  override fun onMessage(message: PushMessage, instance: String) {
    if (!message.decrypted) return
    val push = runCatching { JSONObject(String(message.content)) }.getOrNull() ?: return
    ThreadAlerts.arrived(this, push)
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) =
    PushLine.heard(this, if (reason == FailedReason.ACTION_REQUIRED) PushLine.Unavailable else PushLine.Failed)

  override fun onUnregistered(instance: String) {}
}

/** Checks the line while the app is closed: once a day, and after an update. */
class CheckAlerts : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    ThreadAlerts.checkInBackground(applicationContext) { again -> jobFinished(params, again) }
    return true
  }
  override fun onStopJob(params: JobParameters) = true

  companion object {
    private const val DAILY = 7_411_901
    private const val SOON = 7_411_902

    private fun schedule(c: Context, id: Int, how: JobInfo.Builder.() -> Unit) {
      c.getSystemService(JobScheduler::class.java).schedule(
        JobInfo.Builder(id, ComponentName(c, CheckAlerts::class.java))
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).apply(how).build())
    }

    fun daily(c: Context) {
      if (c.getSystemService(JobScheduler::class.java).getPendingJob(DAILY) == null)
        schedule(c, DAILY) { setPeriodic(TimeUnit.DAYS.toMillis(1)).setPersisted(true) }
    }
    fun soon(c: Context) = schedule(c, SOON) { setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL) }
    fun cancel(c: Context) {
      val jobs = c.getSystemService(JobScheduler::class.java)
      jobs.cancel(DAILY)
      jobs.cancel(SOON)
    }
  }
}

/** Someone who had notifications on keeps them after an update, unopened. */
class AppUpdated : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    ThreadAlerts.leaveOldConnection(context)
    CheckAlerts.soon(context)
  }
}
