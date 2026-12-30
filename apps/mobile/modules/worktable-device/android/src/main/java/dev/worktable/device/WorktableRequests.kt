package dev.worktable.device

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.IOException
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

internal fun worktableRequest(origin: String, path: String): Request.Builder {
  val root = URI(origin)
  require(root.scheme == "https" && root.host != null && root.rawUserInfo == null &&
    root.rawPath.isEmpty() && root.rawQuery == null && root.rawFragment == null)
  val url = origin + path
  return Request.Builder().url(url).header("Origin", origin).apply {
    CookieManager.getInstance().getCookie(url)?.let { header("Cookie", it) }
  }
}

/**
 * Keep the sign-in the server sent back. A session still in use is renewed on
 * an ordinary read, so this is not only for signing in.
 */
internal fun keepSession(response: Response) {
  val cookies = response.headers("Set-Cookie")
  if (cookies.isEmpty()) return
  val jar = CookieManager.getInstance()
  for (cookie in cookies) jar.setCookie(response.request.url.toString(), cookie)
  jar.flush()
}

private const val JSON_LIMIT = 16L * 1024 * 1024
private const val FILE_LIMIT = 64L * 1024 * 1024
private const val ERROR_LIMIT = 64L * 1024

// Requests the app may make. Session cookies stay in native code, so what
// JavaScript can ask for is spelled out here instead of being any URL.
internal object Routes {
  private const val SPACE = "spaces/[a-zA-Z0-9_-]+"
  private const val THREADS = "(?:$SPACE/)?threads"
  private const val THREAD = "$THREADS/thr_[a-zA-Z0-9_-]+"
  private const val MESSAGE = "$THREAD/messages/msg_[a-zA-Z0-9_-]+"
  private const val ATTACHMENT = "att_[a-f0-9]{32}"
  private const val COLLECTION = "$SPACE/records/[a-zA-Z0-9_-]+"
  private const val DOC = "$SPACE/docs/[a-zA-Z0-9_%.~!*'()-]+(?:/[a-zA-Z0-9_%.~!*'()-]+)*"
  private val attachment = Regex("$THREAD/files/$ATTACHMENT")
  private val document = Regex("$SPACE/documents/file")
  private val allowed = mapOf(
    "GET" to "workspace|spaces|home|pending(?:/history)?|search|recent|activity(?:/agents)?|library/proposals/ptc_[a-zA-Z0-9_-]+|$SPACE(?:/(?:documents(?:/(?:reference|uses))?|records|visitor-comments))?|$DOC|$THREADS(?:/participants)?|$THREAD(?:/shared)?|$MESSAGE",
    "POST" to "spaces|$THREADS|$THREAD/messages|$MESSAGE/(?:answer|reactions|retry|withdraw)|$THREAD/files/$ATTACHMENT/save|pending/done|library/proposals|agent-connections/agt_[a-zA-Z0-9_-]+/approve|$SPACE/visitor-comments/vc_[a-zA-Z0-9_-]+/(?:done|replies)|$SPACE/(?:docs|archive|restore|widgets|records|documents(?:/(?:reference|lifetime|(?:move|archive|restore|delete)(?:-folder)?))?|annotations/[a-zA-Z0-9_-]+/replies)|$DOC/title|$COLLECTION/query",
    "PUT" to "$THREAD/(?:place|lifetime)|$MESSAGE/assignment|home/pins|profile/navigation|$SPACE(?:/(?:pins|doc-order))?",
    "PATCH" to "$THREAD|shares/links/lnk_[a-zA-Z0-9_-]+",
    "DELETE" to "$THREADS/uploads/$ATTACHMENT|$SPACE|agent-connections/agt_[a-zA-Z0-9_-]+",
  ).mapValues { Regex(it.value) }
  private val uploads = Regex("$THREADS/uploads|$SPACE/documents/file")

  private val climbs = Regex("\\.\\.|\\\\|%2e|%2f|%5c", RegexOption.IGNORE_CASE)

  // Trying a refused address again can't help, so it says which it is.
  private fun allow(route: String, pattern: Regex?) {
    val path = route.substringBefore('?')
    if (pattern?.matches(path) != true || climbs.containsMatchIn(path))
      throw CodedException("ERR_ROUTE", "The app doesn't make this request", null)
  }
  fun call(method: String, route: String) = allow(route, allowed[method])
  fun upload(route: String) = allow(route, uploads)
  /** Whether the address always names the same bytes, as an attachment's does. */
  fun download(route: String): Boolean {
    val kept = attachment.matches(route.substringBefore('?'))
    allow(route, if (kept) attachment else document)
    return kept
  }
}

internal class WorktableRequests {
  val client = OkHttpClient.Builder()
    .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
    .connectTimeout(8, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS)
    // Screens read several things at once. All of them go to one host.
    .dispatcher(Dispatcher().apply { maxRequestsPerHost = 8 }).build()
  // A photo on a slow connection can take minutes. Idle time still ends it.
  private val transfers = client.newBuilder()
    .writeTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()

  private fun send(client: OkHttpClient, request: Request, promise: Promise, read: (Response) -> Any?) {
    client.newCall(request).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) =
        promise.reject("ERR_NETWORK", "Couldn't reach the Worktable", e)
      override fun onResponse(call: Call, response: Response) {
        try {
          promise.resolve(response.use(read))
        } catch (e: Exception) {
          promise.reject("ERR_RESPONSE", "Couldn't read the response", e)
        }
      }
    })
  }

  private fun json(response: Response): Map<String, Any> {
    val source = response.body?.source()
    val text = if (source != null && response.header("Content-Type")?.substringBefore(';') == "application/json") {
      val limit = if (response.isSuccessful) JSON_LIMIT else ERROR_LIMIT
      val whole = !source.request(limit + 1)
      require(whole || !response.isSuccessful)
      if (whole) source.readUtf8() else ""
    } else ""
    return mapOf("status" to response.code, "data" to text)
  }

  fun login(origin: String, payload: String, promise: Promise) {
    val body = payload.toRequestBody("application/json".toMediaType())
    send(client, worktableRequest(origin, "/auth/login").post(body).build(), promise) { response ->
      if (response.isSuccessful) keepSession(response)
      json(response)
    }
  }

  fun call(origin: String, route: String, method: String, payload: String, epoch: String, promise: Promise) {
    Routes.call(method, route)
    val body = if (method == "GET" || method == "DELETE") null
      else payload.toRequestBody("application/json".toMediaType())
    val request = worktableRequest(origin, "/api/$route").method(method, body)
    if (epoch.isNotEmpty()) request.header("X-Worktable-Content-Epoch", epoch)
    send(client, request.build(), promise) { response ->
      if (response.isSuccessful) keepSession(response)
      json(response)
    }
  }

  /** Send one of the app's own files without copying it through JavaScript. */
  fun upload(context: Context, origin: String, route: String, uri: String, epoch: String, promise: Promise) {
    Routes.upload(route)
    val file = File(requireNotNull(Uri.parse(uri).path)).canonicalFile
    if (listOf(context.cacheDir, context.filesDir).none { file.startsWith(it.canonicalFile) } ||
      !file.isFile || file.length() > FILE_LIMIT)
      throw CodedException("ERR_FILE", "This file can't be sent", null)
    val request = worktableRequest(origin, "/api/$route")
      .put(file.asRequestBody("application/octet-stream".toMediaType()))
    if (epoch.isNotEmpty()) request.header("X-Worktable-Content-Epoch", epoch)
    send(transfers, request.build(), promise, ::json)
  }

  /** Read a file into the app's cache, once for an attachment. */
  fun download(context: Context, origin: String, route: String, name: String, promise: Promise) {
    val kept = Routes.download(route)
    val key = MessageDigest.getInstance("SHA-256").digest("$origin/$route".toByteArray())
      .take(16).joinToString("") { "%02x".format(it) }
    val clean = name.replace(Regex("[^\\p{L}\\p{N}._ -]"), "_").trimStart('.', ' ').takeLast(120)
    val folder = File(context.cacheDir, "thread-files/$key")
    val target = File(folder, clean.ifBlank { "File" })
    if (kept && target.isFile) {
      promise.resolve(mapOf("status" to 200, "uri" to Uri.fromFile(target).toString()))
      return
    }
    send(transfers, worktableRequest(origin, "/api/$route").build(), promise) { response ->
      if (!response.isSuccessful) return@send mapOf("status" to response.code, "uri" to "")
      folder.mkdirs()
      val part = File.createTempFile("part", null, folder)
      try {
        var size = 0L
        part.outputStream().use { output ->
          val input = response.body!!.byteStream()
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            size += count
            require(size <= FILE_LIMIT)
            output.write(buffer, 0, count)
          }
        }
        check(part.renameTo(target))
      } finally {
        part.delete()
      }
      mapOf("status" to 200, "uri" to Uri.fromFile(target).toString())
    }
  }
}
