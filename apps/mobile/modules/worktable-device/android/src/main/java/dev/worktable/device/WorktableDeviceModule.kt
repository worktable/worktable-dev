package dev.worktable.device

import android.app.UiModeManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import okhttp3.*

// The embedded editor never has a bridge to this module. Session cookies stay native.
class WorktableDeviceModule : Module() {
  private val requests = WorktableRequests()
  private val client get() = requests.client
  private val events = requests.client.newBuilder().pingInterval(30, TimeUnit.SECONDS).build()
  private var network: ConnectivityManager.NetworkCallback? = null
  @Volatile private var socket: WebSocket? = null

  override fun definition() = ModuleDefinition {
    Name("WorktableDevice")
    Events("change", "network")
    // Android says when a connection returns, which beats waiting out a retry.
    OnCreate {
      val manager = appContext.reactContext?.getSystemService(ConnectivityManager::class.java) ?: return@OnCreate
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = sendEvent("network", mapOf("online" to true))
        override fun onLost(network: Network) = sendEvent("network", mapOf("online" to false))
      }
      runCatching { manager.registerDefaultNetworkCallback(callback) }.onSuccess { network = callback }
    }
    View(SelectWords::class) {
      Events("onWords", "onChoice")
      Prop("tint") { view: SelectWords, color: Int -> view.tint = color }
      Prop("kept") { view: SelectWords, kept: Boolean -> view.kept = kept }
      AsyncFunction("select") { view: SelectWords, id: String -> view.select(id) }
      AsyncFunction("clear") { view: SelectWords -> view.clear() }
    }
    View(SidewaysArea::class) {}
    View(PasteArea::class) {
      Events("onFiles")
      Prop("words") { view: PasteArea, words: List<String> -> view.words = words }
      Prop("marks") { view: PasteArea, marks: List<List<Double>> -> view.marks = marks.map(::markOf) }
    }
    View(KeyboardRoom::class) { Events("onMove") }
    View(TextMarks::class) {
      Prop("marks") { view: TextMarks, marks: List<List<Double>> ->
        view.marks = marks.map(::markOf)
      }
      Prop("text") { view: TextMarks, _: String -> view.invalidate() }
    }
    OnActivityEntersBackground { ThreadAlerts.visible(false) }
    OnActivityEntersForeground { ThreadAlerts.visible(true) }
    AsyncFunction("alerts") { origin: String, scope: String, action: String, promise: Promise ->
      ThreadAlerts.command(requireNotNull(appContext.reactContext).applicationContext, origin, scope, action) { answer ->
        answer.fold(promise::resolve) { promise.reject("ERR_ALERTS", "Couldn't change notifications", it) }
      }
    }
    AsyncFunction("linkHosts") {
      linkHosts(requireNotNull(appContext.reactContext))
    }
    AsyncFunction("linkSettings") {
      linkSettings(requireNotNull(appContext.currentActivity))
    }
    AsyncFunction("openBrowser") { url: String ->
      openBrowser(requireNotNull(appContext.currentActivity), url)
    }
    // The whole screen for a page. A swipe from an edge shows the bars for a moment.
    AsyncFunction("fullScreen") { on: Boolean ->
      val window = requireNotNull(appContext.currentActivity).window
      WindowCompat.getInsetsController(window, window.decorView).run {
        systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        val bars = WindowInsetsCompat.Type.systemBars()
        if (on) hide(bars) else show(bars)
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("print") { name: String ->
      print(requireNotNull(appContext.currentActivity), name)
    }.runOnQueue(Queues.MAIN)
    // Android 12 keeps this itself, so even its launch screen is in the chosen look.
    AsyncFunction("startIn") { look: String ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        appContext.reactContext?.getSystemService(UiModeManager::class.java)?.setApplicationNightMode(
          when (look) {
            "light" -> UiModeManager.MODE_NIGHT_NO
            "dark" -> UiModeManager.MODE_NIGHT_YES
            else -> UiModeManager.MODE_NIGHT_AUTO
          })
      }
    }
    AsyncFunction("openFile") { uri: String ->
      openFile(requireNotNull(appContext.currentActivity), uri)
    }
    AsyncFunction("saveFile") { uri: String, name: String ->
      check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
      saveFile(requireNotNull(appContext.reactContext), uri, name)
    }
    AsyncFunction("pdfPages") { uri: String -> pdfPages(uri) }
    AsyncFunction("pdfPage") { uri: String, index: Int, width: Int ->
      pdfPage(requireNotNull(appContext.reactContext), uri, index, width)
    }
    // Only consult the saved server, never an address from a tapped URL.
    // The operator response includes account details. Return just the binding.
    AsyncFunction("linkedDestination") { origin: String ->
      val req = worktableRequest(origin, "/api/linked").build()
      client.newCall(req).execute().use { response ->
        val source = response.body?.source()
        if (!response.isSuccessful || source == null ||
            source.request(512L * 1024 + 1)) return@use ""
        val link = JSONObject(source.readUtf8())
        if (link.optString("cloudOrigin") == "https://app.worktable.cloud" &&
            link.optBoolean("enabled")) link.optString("destinationId") else ""
      }
    }

    AsyncFunction("call") { origin: String, route: String, method: String, payload: String, epoch: String, promise: Promise ->
      if (method == "POST" && route == "login") requests.login(origin, payload, promise)
      else requests.call(origin, route, method, payload, epoch, promise)
    }
    AsyncFunction("upload") { origin: String, route: String, uri: String, epoch: String, promise: Promise ->
      requests.upload(requireNotNull(appContext.reactContext), origin, route, uri, epoch, promise)
    }
    AsyncFunction("download") { origin: String, route: String, name: String, promise: Promise ->
      requests.download(requireNotNull(appContext.reactContext), origin, route, name, promise)
    }

    AsyncFunction("listen") { origin: String, id: String, member: String ->
      socket?.cancel()
      socket = if (origin.isEmpty()) null else events.newWebSocket(
        worktableRequest(origin, "/ws?scope=threads" +
          if (member.isEmpty()) "" else "&memberId=" + Uri.encode(member)).build(), object : WebSocketListener() {
          private fun emit(data: String) = sendEvent("change", mapOf("id" to id, "data" to data))
          override fun onMessage(webSocket: WebSocket, text: String) = emit(text)
          override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { emit("") }
          override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            emit("")
          }
        })
    }
    OnDestroy {
      socket?.cancel()
      network?.let { callback ->
        runCatching {
          appContext.reactContext?.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
        }
      }
    }
    AsyncFunction("forget") { promise: Promise ->
      socket?.cancel()
      appContext.reactContext?.let { ThreadAlerts.disable(it.applicationContext) }
      Handler(Looper.getMainLooper()).post {
        WebStorage.getInstance().deleteAllData()
        val cookies = CookieManager.getInstance()
        cookies.removeAllCookies {
          cookies.flush()
          promise.resolve(null)
        }
      }
    }
  }
}
