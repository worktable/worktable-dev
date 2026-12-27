package dev.worktable.device

import android.app.*
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import okhttp3.*
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

// Direct connection for the Android trial. The foreground app already owns
// a thread socket. The service takes over only while that app is away.
class ThreadAlerts : Service() {
  companion object {
    private const val CONTROL = "thread-connection"
    private const val MESSAGES = "thread-messages"
    private const val ONGOING = 901
    private const val TEST = 902
    private const val EXPIRED = 903
    private const val STOP = "dev.worktable.device.STOP_ALERTS"
    private const val ORIGIN = "origin"
    private const val SCOPE = "scope"
    private const val READY = "ready"
    private const val AT = "at"
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var instance: ThreadAlerts? = null
    private var away = true
    private fun prefs(c: Context) = c.getSharedPreferences("thread-alerts-v1", MODE_PRIVATE)

    private fun allowed(m: NotificationManager) = m.areNotificationsEnabled() &&
      m.getNotificationChannel(MESSAGES)?.importance != NotificationManager.IMPORTANCE_NONE

    fun disable(c: Context) {
      prefs(c).edit().clear().apply()
      c.stopService(Intent(c, ThreadAlerts::class.java))
      val m = c.getSystemService(NotificationManager::class.java)
      for (item in m.activeNotifications) {
        if (item.id == TEST || item.id == 1 && item.tag != null) m.cancel(item.tag, item.id)
      }
    }

    // After a restart or an update Android has stopped the service.
    fun resume(c: Context) {
      if (Build.VERSION.SDK_INT < 26 || instance != null || !prefs(c).contains(ORIGIN)) return
      if (!allowed(c.getSystemService(NotificationManager::class.java))) return
      runCatching { c.startForegroundService(Intent(c, ThreadAlerts::class.java)) }
    }

    // Invoked from a resumed activity, never from a background job.
    fun command(c: Context, origin: String, scope: String, action: String): String {
      if (action == "off") {
        disable(c)
        return "off"
      }
      // Signed out for now. The choice stays for when someone signs in again.
      if (action == "pause") {
        c.stopService(Intent(c, ThreadAlerts::class.java))
        return "off"
      }
      require(Build.VERSION.SDK_INT >= 26)
      val m = c.getSystemService(NotificationManager::class.java)
      val p = prefs(c)
      val configured = p.getString(ORIGIN, null) == origin && p.getString(SCOPE, null) == scope
      if (!configured && action == "restore" && p.contains(ORIGIN)) disable(c)
      if (action == "settings") {
        val channel = m.areNotificationsEnabled() && m.getNotificationChannel(MESSAGES) != null
        val intent = Intent(if (channel) Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS else Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, c.packageName)
          .putExtra(Settings.EXTRA_CHANNEL_ID, MESSAGES).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        c.startActivity(intent)
      }
      if (!allowed(m)) {
        if (configured) disable(c)
        return "blocked"
      }
      if (action == "on" || action == "restore" && configured && instance == null) {
        worktableRequest(origin, "/api/threads")
        require(JSONObject(scope).getString("id").isNotEmpty())
        m.cancel(EXPIRED)
        if (!configured) p.edit().clear().putString(ORIGIN, origin).putString(SCOPE, scope).apply()
        try {
          c.startForegroundService(Intent(c, ThreadAlerts::class.java))
        } catch (e: Exception) {
          if (!configured) disable(c)
          throw e
        }
        return "on"
      }
      if (action == "test" && configured) {
        val open = PendingIntent.getActivity(c, TEST, c.packageManager.getLaunchIntentForPackage(c.packageName)!!,
          PendingIntent.FLAG_IMMUTABLE)
        m.notify(TEST, Notification.Builder(c, MESSAGES).setSmallIcon(R.drawable.thread_alert)
          .setContentTitle("Test notification").setContentText("Worktable can show alerts on this phone.")
          .setContentIntent(open).setAutoCancel(true).setTimeoutAfter(30000).build())
      }
      return if (configured) "on" else "off"
    }

    fun background(value: Boolean) {
      main.post {
        if (away != value) {
          away = value
          instance?.changeVisibility()
        }
      }
    }

    // Advance the same cursor for foreground events. A reply arriving between
    // the two sockets will then be detected by the next list snapshot.
    fun foregroundEvent(origin: String, text: String) {
      val service = instance ?: return
      if (origin != service.origin) return
      val event = runCatching { JSONObject(text) }.getOrNull() ?: return
      when (event.optString("type")) {
        "thread_update" -> service.update(event, null)
        "thread_places" -> service.read(event)
      }
    }
  }

  private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .pingInterval(30, TimeUnit.SECONDS).build()
  private val manager by lazy { getSystemService(NotificationManager::class.java) }
  private val store by lazy { prefs(this) }
  @Volatile private var origin = ""
  private var scope = ""
  @Volatile private var viewer = ""
  private var socket: WebSocket? = null
  private var attempt = 0
  private var generation = 0
  private var loading = false
  private var changed = false
  private var ready = false
  // The newest change seen, so a question from before it isn't news.
  @Volatile private var since = ""
  private val seen = mutableMapOf<String, ThreadCursor>()
  private val reconnect = Runnable { connect() }

  override fun onBind(intent: Intent?) = null
  override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
    if (intent?.action == STOP || Build.VERSION.SDK_INT < 26 || !store.contains(ORIGIN) || !allowed(manager)) {
      disable(this)
      stopSelf()
      return START_NOT_STICKY
    }
    origin = store.getString(ORIGIN, null)!!
    scope = store.getString(SCOPE, null)!!
    viewer = JSONObject(scope).optString("viewer")
    manager.createNotificationChannel(NotificationChannel(CONTROL, "Live connection", NotificationManager.IMPORTANCE_LOW))
    manager.createNotificationChannel(NotificationChannel(MESSAGES, "Thread updates", NotificationManager.IMPORTANCE_HIGH))
    startForeground(ONGOING, status(if (away) "Connecting…" else "Thread notifications on"))
    instance = this
    ready = store.getBoolean(READY, false)
    since = store.getString(AT, null).orEmpty()
    seen.clear()
    for ((key, value) in store.all) {
      if (key.startsWith("/") && value is String) ThreadCursor.decode(value)?.let { seen[key] = it }
    }
    changeVisibility()
    return START_STICKY
  }

  private fun status(title: String): Notification {
    val stop = PendingIntent.getService(this, 0, Intent(this, ThreadAlerts::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
    return Notification.Builder(this, CONTROL).setSmallIcon(R.drawable.thread_alert)
      .setContentTitle(title).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
      .setContentIntent(launch("/threads"))
      .addAction(Notification.Action.Builder(null, "Stop", stop).build()).build()
  }

  private fun launch(path: String, title: String = ""): PendingIntent {
    val intent = packageManager.getLaunchIntentForPackage(packageName)!!
    intent.action = Intent.ACTION_VIEW
    intent.data = Uri.parse("dev.worktable.mobile.trial://open/" + Uri.encode(origin + path) + "#" + Uri.encode(title))
    return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
  }

  private fun current() = instance === this && store.getString(SCOPE, null) == scope &&
    store.getString(ORIGIN, null) == origin

  private fun reset() {
    generation++
    main.removeCallbacks(reconnect)
    socket?.cancel()
    socket = null
    client.dispatcher.cancelAll()
    loading = false
    changed = false
  }

  private fun changeVisibility() {
    reset()
    if (!current()) return
    if (!allowed(manager)) { disable(this); return }
    if (away) connect()
    else {
      manager.notify(ONGOING, status("Thread notifications on"))
      if (!ready) sync()
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // A swipe dismisses the UI. The notification's Stop action opts out.
    background(true)
  }

  private fun connect() {
    if (!away || socket != null || !current()) return
    if (!allowed(manager)) { disable(this); return }
    socket = client.newWebSocket(worktableRequest(origin, "/ws?scope=threads").build(), object : WebSocketListener() {
      override fun onMessage(ws: WebSocket, text: String) {
        val event = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (event.optString("type")) {
          "thread_update" -> {
            if (event.has("data")) update(event, ws)
            else if (!event.has("threadId")) main.post { if (ws === socket) sync() }
          }
          "thread_activity" -> {
            if (event.optJSONObject("data")?.optString("state") == "failed")
              main.post { if (ws === socket) sync() }
          }
          "thread_places" -> read(event)
          "thread_guests_changed", "thread_deleted" -> main.post { if (ws === socket) sync() }
          "subscribed" -> main.post {
            if (ws !== socket) return@post
            if (attempt > 0) manager.notify(ONGOING, status("Thread notifications on"))
            sync()
          }
          "team_access", "error" -> main.post { if (ws === socket) disable(this@ThreadAlerts) }
        }
      }
      override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
        main.post { if (ws === socket) disconnected(response?.code) }
      }
      override fun onClosing(ws: WebSocket, code: Int, reason: String) {
        ws.close(1000, null)
        main.post { if (ws === socket) disconnected(null) }
      }
    })
  }

  private fun disconnected(code: Int?) {
    reset()
    if (!current()) return
    if (code == 401 || code in 300..399) expired()
    else if (code == 403) disable(this)
    else if (away) {
      manager.notify(ONGOING, status("Reconnecting…"))
      main.postDelayed(reconnect, minOf(30000L, 1000L shl minOf(attempt++, 5)))
    }
  }

  // A session lasts a week. Say so once instead of going quiet.
  private fun expired() {
    manager.notify(EXPIRED, Notification.Builder(this, MESSAGES).setSmallIcon(R.drawable.thread_alert)
      .setContentTitle("Sign in to Worktable").setContentText("Thread notifications are paused until you do.")
      .setContentIntent(launch("/threads")).setAutoCancel(true).build())
    stopSelf()
  }

  // Read somewhere else, so there is nothing left to say here.
  private fun read(event: JSONObject) {
    val places = event.optJSONArray("data") ?: return
    val place = (0 until places.length()).map { places.getJSONObject(it) }.find { it.optString("memberId") == viewer } ?: return
    val path = ThreadSignal.path(event.optJSONObject("location") ?: return, event.optString("threadId"))
    main.post {
      if (!current()) return@post
      val at = seen[path]
      // What failed is their own message, which they had read all along.
      if (at != null && at.failure.isEmpty() && place.optInt("sequence") >= at.sequence) manager.cancel(path, 1)
    }
  }

  private fun update(event: JSONObject, ws: WebSocket?) {
    main.post {
      if (!current() || (ws != null && ws !== socket)) return@post
      val location = event.optJSONObject("location") ?: return@post
      val since = seen[ThreadSignal.path(location, event.optString("threadId"))]?.sequence ?: 0
      val signal = runCatching { ThreadSignal.update(event, viewer, since) }.getOrNull() ?: return@post
      val old = seen[signal.path]
      if (old != null && old.sequence >= signal.cursor.sequence) return@post
      accept(signal.copy(cursor = signal.cursor.copy(reviews = old?.reviews ?: 0)), ws != null)
    }
  }

  private fun accept(signal: ThreadSignal, notify: Boolean, editor: android.content.SharedPreferences.Editor? = null) {
    val previous = seen[signal.path]
    if (previous == signal.cursor || previous != null && previous.sequence > signal.cursor.sequence) return
    seen[signal.path] = signal.cursor
    val write = (editor ?: store.edit()).putString(signal.path, signal.cursor.encode())
    if (signal.at > since) {
      since = signal.at
      write.putString(AT, since)
    }
    if (editor == null) write.apply()
    val alert = signal.notification(previous) ?: return
    if (!notify || !away || !allowed(manager)) return
    fun built(title: String, text: String) = Notification.Builder(this, MESSAGES)
      .setContentTitle(title).setSmallIcon(R.drawable.thread_alert).setCategory(Notification.CATEGORY_MESSAGE)
      .setContentIntent(launch(alert.target, signal.thread)).setAutoCancel(true).apply {
        if (text.isNotEmpty()) setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
      }
    // Names and words show only once the phone is unlocked.
    val message = if (alert.title.isEmpty() || alert.text.isEmpty()) built(alert.what, "")
      else built(alert.title, alert.text).setSubText(signal.thread.takeIf { it != alert.title })
    manager.notify(signal.path, 1, message.setVisibility(Notification.VISIBILITY_PRIVATE)
      .setPublicVersion(built(alert.what, "").build()).build())
  }

  private fun waiting() = runCatching {
    client.newCall(worktableRequest(origin, "/api/pending").build()).execute().use {
      if (it.isSuccessful) ThreadSignal.waiting(JSONObject(it.body!!.string())) else null
    }
  }.getOrNull()

  private fun sync() {
    if (loading) { changed = true; return }
    val version = generation
    val before = seen.toMap()
    val known = ready
    val asked = since
    loading = true
    changed = false
    client.newCall(worktableRequest(origin, "/api/threads").build()).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) { complete(null, null) }
      override fun onResponse(call: Call, response: Response) {
        response.use {
          val items = runCatching {
            if (!it.isSuccessful) return@runCatching null
            keepSession(it)
            val bytes = it.body!!.source()
            require(!bytes.request(8L * 1024 * 1024 + 1))
            val signals = ThreadSignal.snapshot(JSONObject(bytes.readUtf8()), viewer)
            // Only a thread that moved on can hold something new.
            if (!known || signals.none { it.mine && it.cursor != before[it.path] }) signals
            else waiting()?.let { waiting -> signals.map { it.with(waiting, asked) } } ?: signals
          }.getOrNull()
          complete(items, it.code)
        }
      }
      private fun complete(items: List<ThreadSignal>?, statusCode: Int?) {
        main.post {
          if (!current() || generation != version) return@post
          loading = false
          if (items == null) { disconnected(statusCode); return@post }
          val edit = store.edit()
          val paths = items.mapTo(mutableSetOf()) { it.path }
          for (path in before.keys - paths) {
            if (seen[path] != before[path]) continue
            seen.remove(path)
            edit.remove(path)
            manager.cancel(path, 1)
          }
          for (item in items) accept(item, ready, edit)
          attempt = 0
          ready = true
          edit.putBoolean(READY, true).apply()
          if (away) manager.notify(ONGOING, status("Thread notifications on"))
          if (changed) sync()
        }
      }
    })
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    reset()
    super.onDestroy()
  }
}

class ResumeAlerts : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED)
      ThreadAlerts.resume(context)
  }
}
