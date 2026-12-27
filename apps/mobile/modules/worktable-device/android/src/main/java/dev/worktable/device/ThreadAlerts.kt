package dev.worktable.device

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * Notifications about threads. The person's own Worktable decides what is for
 * them and sends it through Google, encrypted for this phone (ThreadPush), so
 * the app needs no connection of its own while it's closed.
 */
internal object ThreadAlerts {
  private const val MESSAGES = "thread-messages"
  private const val MESSAGE = 1
  private const val TEST = 902
  private const val EXPIRED = 903
  // The address and sign-in notifications are on for, as 0.7.2 also kept them.
  private const val ORIGIN = "origin"
  private const val SCOPE = "scope"
  /** How the last check ended: on, old, unavailable or paused. */
  private const val STATE = "state"
  private const val CHECKED = "checked"
  /** The server key this phone is registered with Google for. */
  private const val KEY = "key"
  /** With a thread after it: how far the news of it goes, and when that was sent. */
  private const val HEARD = "heard:"
  /** The Worktable stops trying to deliver a push after this long. */
  private val KEPT = TimeUnit.DAYS.toMillis(3)

  private val worker = Executors.newSingleThreadExecutor()
  @Volatile private var inFront = false
  /** Whether this run of the app has checked in with the Worktable yet. */
  @Volatile private var checked = false

  private fun prefs(c: Context) = c.getSharedPreferences("thread-alerts-v1", Context.MODE_PRIVATE)
  private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)

  private fun allowed(m: NotificationManager) = m.areNotificationsEnabled() &&
    m.getNotificationChannel(MESSAGES)?.importance != NotificationManager.IMPORTANCE_NONE

  fun visible(value: Boolean) { inFront = value }

  /** After an update from 0.7.2 or earlier, which held a connection of its own. */
  fun leaveOldConnection(c: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    manager(c).deleteNotificationChannel("thread-connection")
    val p = prefs(c)
    val old = p.all.keys.filter { it.startsWith("/") || it == "ready" || it == "at" }
    if (old.isNotEmpty()) p.edit().apply { old.forEach(::remove) }.apply()
  }

  /** Turned off, signed out for good, or another Worktable's now. */
  fun disable(c: Context) {
    val p = prefs(c)
    val origin = p.getString(ORIGIN, null)
    // Made now, while the sign-in it carries is still there.
    val goodbye = origin?.let { runCatching { worktableRequest(it, "/api/push/phone").delete().build() }.getOrNull() }
    p.edit().clear().apply()
    if (origin != null) {
      CheckAlerts.cancel(c)
      worker.execute {
        PushLine.close(c)
        // If this doesn't get through, Google tells the Worktable next time.
        goodbye?.let { runCatching { PushLine.http.newCall(it).execute().close() } }
      }
    }
    val m = manager(c)
    for (item in m.activeNotifications) {
      if (item.id == TEST || item.id == MESSAGE && item.tag != null) m.cancel(item.tag, item.id)
    }
  }

  /** What the app asks for, answered with how things stand. */
  fun command(c: Context, origin: String, scope: String, action: String, done: (Result<String>) -> Unit) {
    val answer = { value: String -> done(Result.success(value)) }
    if (action == "off") {
      disable(c)
      return answer("off")
    }
    val p = prefs(c)
    // Signed out for now. The choice stays for when someone signs in again.
    if (action == "pause") {
      if (p.contains(ORIGIN)) pause(c)
      return answer("off")
    }
    require(Build.VERSION.SDK_INT >= 26)
    leaveOldConnection(c)
    val m = manager(c)
    val configured = p.getString(ORIGIN, null) == origin && p.getString(SCOPE, null) == scope
    if (!configured && action == "restore" && p.contains(ORIGIN)) disable(c)
    if (action == "settings") openSettings(c, m)
    if (!allowed(m)) {
      if (configured) disable(c)
      return answer("blocked")
    }
    if (action == "on") {
      worktableRequest(origin, "/api/push")
      require(JSONObject(scope).getString("id").isNotEmpty())
      m.createNotificationChannel(NotificationChannel(MESSAGES, "Thread updates", NotificationManager.IMPORTANCE_HIGH))
      p.edit().putString(ORIGIN, origin).putString(SCOPE, scope).remove(STATE).apply()
    } else if (!configured) return answer("off")
    val state = p.getString(STATE, null)
    when (action) {
      "test" -> test(c, m)
      "restore" -> {
        m.cancel(EXPIRED)
        val age = System.currentTimeMillis() - p.getLong(CHECKED, 0)
        val due = TimeUnit.MINUTES.toMillis(if (state == "on") 12 * 60 else 10)
        if (!checked || state == "paused" || age !in 0..due) worker.execute { check(c) }
        return answer(state ?: "off")
      }
    }
    if (state == "on" && action != "on") return answer("on")
    worker.execute {
      check(c)
      val now = p.getString(STATE, null)
      if (now != null) answer(if (now == "paused") "off" else now)
      else {
        // Nothing was reached, so nothing was turned on.
        if (action == "on") disable(c)
        done(Result.failure(IllegalStateException("Couldn't reach the Worktable")))
      }
    }
  }

  private fun openSettings(c: Context, m: NotificationManager) {
    val channel = m.areNotificationsEnabled() && m.getNotificationChannel(MESSAGES) != null
    c.startActivity(Intent(if (channel) Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS else Settings.ACTION_APP_NOTIFICATION_SETTINGS)
      .putExtra(Settings.EXTRA_APP_PACKAGE, c.packageName)
      .putExtra(Settings.EXTRA_CHANNEL_ID, MESSAGES).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  private fun test(c: Context, m: NotificationManager) {
    val open = PendingIntent.getActivity(c, TEST, c.packageManager.getLaunchIntentForPackage(c.packageName)!!,
      PendingIntent.FLAG_IMMUTABLE)
    m.notify(TEST, Notification.Builder(c, MESSAGES).setSmallIcon(R.drawable.thread_alert)
      .setContentTitle("Test notification").setContentText("Worktable can show alerts on this phone.")
      .setContentIntent(open).setAutoCancel(true).setTimeoutAfter(30000).build())
  }

  private fun pause(c: Context) {
    prefs(c).edit().putString(STATE, "paused").remove(KEY).apply()
    CheckAlerts.cancel(c)
    worker.execute { PushLine.close(c) }
  }

  /** Run a check from a job. Answers whether it is worth trying again soon. */
  fun checkInBackground(c: Context, done: (Boolean) -> Unit) = worker.execute { done(!check(c)) }

  /**
   * Make sure the Worktable can reach this phone: it has a key, Google has
   * this phone under that key, and the Worktable has the address Google gave.
   * Safe to repeat. Answers whether the Worktable and Google were reached.
   */
  private fun check(c: Context): Boolean {
    val p = prefs(c)
    val origin = p.getString(ORIGIN, null) ?: return true
    val scope = p.getString(SCOPE, null)
    fun current() = p.getString(ORIGIN, null) == origin && p.getString(SCOPE, null) == scope
    fun ended(state: String?): Boolean {
      if (current() && state != null) p.edit().putString(STATE, state).putLong(CHECKED, System.currentTimeMillis()).apply()
      return true
    }
    if (!allowed(manager(c))) return true
    try {
      var (code, key) = PushLine.ask(worktableRequest(origin, "/api/push").get().build())
      // A key can change between the question and the answer, once.
      repeat(2) {
        when {
          code == 404 -> {
            // It may be updated before the app is next opened.
            if (current()) CheckAlerts.daily(c)
            return ended("old")
          }
          code == 401 || code in 300..399 -> {
            if (current()) expired(c)
            return true
          }
          key == null -> return false
        }
        if (!current()) return true
        if (p.getString(KEY, null).let { it != null && it != key }) PushLine.close(c)
        p.edit().putString(KEY, key).apply()
        val phone = when (val line = PushLine.open(c, key!!)) {
          is PushLine.Opened -> line.phone
          is PushLine.Unavailable -> return ended("unavailable")
          is PushLine.Failed -> return false
        }
        if (!current()) return true
        val (saved, now) = PushLine.ask(worktableRequest(origin, "/api/push/phone").put(PushLine.json(phone)).build())
        if (saved == 200 && now == key) {
          checked = true
          CheckAlerts.daily(c)
          return ended("on")
        }
        code = saved
        key = now
      }
      return false
    } catch (_: Exception) {
      return false
    }
  }

  // A sign-in lasts a week unless it's used. Say so once instead of going quiet.
  private fun expired(c: Context) {
    val was = prefs(c).getString(STATE, null)
    pause(c)
    if (was == "paused" || inFront) return
    manager(c).notify(EXPIRED, Notification.Builder(c, MESSAGES).setSmallIcon(R.drawable.thread_alert)
      .setContentTitle("Sign in to Worktable").setContentText("Thread notifications are paused until you do.")
      .setContentIntent(launch(c, prefs(c).getString(ORIGIN, "") + "/threads", "")).setAutoCancel(true).build())
  }

  private fun launch(c: Context, url: String, title: String): PendingIntent {
    val intent = c.packageManager.getLaunchIntentForPackage(c.packageName)!!
    intent.action = Intent.ACTION_VIEW
    intent.data = Uri.parse("dev.worktable.mobile.trial://open/" + Uri.encode(url) + "#" + Uri.encode(title))
    return PendingIntent.getActivity(c, 0, intent, PendingIntent.FLAG_IMMUTABLE)
  }

  private fun heard(saved: String?): Pair<Long, Long> =
    saved?.split(' ')?.let { it[0].toLong() to it[1].toLong() } ?: (0L to 0L)

  /** What the Worktable sent. Shown once and never stored. */
  fun arrived(c: Context, push: JSONObject) {
    val p = prefs(c)
    val origin = p.getString(ORIGIN, null) ?: return
    if (Build.VERSION.SDK_INT < 26 || p.getString(STATE, null) == "paused") return
    val m = manager(c)
    val thread = push.optString("thread").takeIf { it.startsWith("/") } ?: return
    val at = push.optLong("at")
    // Google can bring them out of order, also after one was read or dismissed.
    // Reading as far as one message says nothing of a newer one.
    val sequence = push.optLong("sequence")
    val (heard, heardAt) = heard(p.getString(HEARD + thread, null))
    if (sequence < heard || sequence == heard && at < heardAt) return
    p.edit().apply {
      for ((key, value) in p.all) if (key.startsWith(HEARD) && heard(value as? String).second < at - KEPT) remove(key)
    }.putString(HEARD + thread, "$sequence $at").apply()
    val kind = push.optString("kind")
    // Read somewhere else, so there is nothing left to say here.
    if (kind == "read") {
      m.cancel(thread, MESSAGE)
      return
    }
    if (inFront || !allowed(m)) return
    val name = push.optString("title")
    val (what, title, text) = when (kind) {
      "failed" -> Triple("Agent didn’t finish", name, "Didn’t finish")
      "review" -> Triple("Guest review requested", name, "Guest review requested")
      else -> Triple(when (kind) {
        "reply" -> "New reply"
        "question" -> "Question waiting"
        else -> "New thread message"
      }, push.optString("author"), push.optString("excerpt"))
    }
    val open = launch(c, origin + (push.optString("target").takeIf { it.startsWith(thread) } ?: thread), name)
    fun built(title: String, text: String) = Notification.Builder(c, MESSAGES)
      .setContentTitle(title).setSmallIcon(R.drawable.thread_alert).setCategory(Notification.CATEGORY_MESSAGE)
      .setContentIntent(open).setAutoCancel(true).apply {
        if (text.isNotEmpty()) setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
      }
    // Names and words show only once the phone is unlocked.
    val message = if (title.isEmpty() || text.isEmpty()) built(what, "")
      else built(title, text).setSubText(name.takeIf { it != title })
    m.notify(thread, MESSAGE, message.setWhen(at).setShowWhen(true).setVisibility(Notification.VISIBILITY_PRIVATE)
      .setPublicVersion(built(what, "").build()).build())
  }
}
