package dev.worktable.device

import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject

// Only this cursor is persisted. No message text, sender names or thread titles.
internal data class ThreadCursor(
  val sequence: Int, val message: String, val reviews: Int, val failure: String
) {
  fun encode() = "$sequence|$message|$reviews|$failure"

  companion object {
    fun decode(value: String): ThreadCursor? {
      val fields = value.split('|')
      if (fields.size != 4) return null
      return ThreadCursor(fields[0].toIntOrNull() ?: return null, fields[1],
        fields[2].toIntOrNull() ?: return null, fields[3])
    }
  }
}

/** What arrived for the person signed in here. Shown once and never stored. */
internal data class Incoming(
  val message: String, val what: String, val author: String = "", val excerpt: String = ""
)

/** What `/api/pending` says waits on them, by thread. */
internal class Waiting(val asks: Map<String, Pair<String, Incoming>>, val failed: Set<String>)

internal data class ThreadSignal(
  val path: String,
  val id: String,
  val cursor: ThreadCursor,
  /** Whether the person signed in here is in the thread. */
  val mine: Boolean,
  /** They wrote its last message, so a failure there is of something they asked. */
  val own: Boolean = false,
  val incoming: Incoming? = null,
  val thread: String = "",
  /** When the thread last changed, by the server's clock. */
  val at: String = "",
) {
  /** `what` alone is what a locked phone shows. */
  data class Alert(val what: String, val target: String, val title: String = "", val text: String = "")

  fun notification(previous: ThreadCursor?): Alert? {
    val old = previous ?: ThreadCursor(0, "", 0, "")
    return when {
      cursor.reviews > old.reviews -> Alert("Guest review requested", path, thread, "Guest review requested")
      !mine -> null
      own && cursor.failure.isNotEmpty() && cursor.failure != old.failure ->
        Alert("Agent didn’t finish", "$path?message=${Uri.encode(cursor.failure)}", thread, "Didn’t finish")
      incoming == null || cursor.sequence <= old.sequence -> null
      else -> Alert(incoming.what, "$path?message=${Uri.encode(incoming.message)}", incoming.author, incoming.excerpt)
    }
  }

  /** With a question or a failure that came while this phone wasn't connected. */
  fun with(waiting: Waiting, since: String): ThreadSignal {
    val ask = waiting.asks[id]?.takeIf { it.first > since }?.second
    return copy(own = own || id in waiting.failed, incoming = ask ?: incoming)
  }

  companion object {
    private const val MESSAGE = "New thread message"
    private const val REPLY = "New reply"
    private const val QUESTION = "Question waiting"

    fun path(location: JSONObject, id: String): String {
      val space = location.optString("spaceId")
      val base = if (space.isEmpty()) "/threads/worktable/" else "/spaces/${Uri.encode(space)}/threads/"
      return base + Uri.encode(id)
    }

    private fun items(array: JSONArray?) = List(array?.length() ?: 0) { array!!.getJSONObject(it) }
    private fun strings(array: JSONArray?) = List(array?.length() ?: 0) { array!!.getString(it) }

    private fun name(members: List<JSONObject>, id: String) =
      members.find { it.optString("id") == id }?.optString("name").orEmpty()

    /** One line without the marks Markdown is written with. */
    internal fun plain(body: String) = body.take(600)
      .replace(Regex("(?m)^(?:```.*|>.*|\\s*[-*+] \\[[ xX]\\]|\\s*[-*+#]+ )"), "")
      .replace(Regex("!?\\[([^\\]]*)\\]\\([^)]*\\)"), "$1")
      .replace(Regex("[*`~]{1,3}"), "")
      .replace(Regex("\\s+"), " ").trim().take(240)

    /**
     * How threads stand after this phone was away. List reads do not mark
     * messages read. Used once at opt-in and on reconnect.
     */
    fun snapshot(json: JSONObject, viewer: String): List<ThreadSignal> =
      items(json.getJSONArray("threads")).map { row ->
        val last = row.getJSONObject("lastMessage")
        val message = last.getString("id")
        val members = items(row.optJSONArray("members"))
        val latest = row.optJSONObject("activity")?.takeIf { it.optString("messageId") == message }
        val failure = if (latest?.optString("state") == "failed") message else ""
        // An older server doesn't say who wrote the last message. With one
        // other member it was theirs, unless an agent was given it.
        val told = last.has("toMemberIds")
        val author = last.optString("authorMemberId")
        val to = strings(last.optJSONArray("toMemberIds"))
        val own = if (told) author == viewer else members.size == 2 && latest != null
        val forViewer = !own && if (told) to.isEmpty() || viewer in to else members.size == 2
        ThreadSignal(path(row.getJSONObject("location"), row.getString("id")), row.getString("id"),
          ThreadCursor(row.getInt("messageCount"), message, row.optInt("guestReviews"), failure),
          mine = members.any { it.optString("id") == viewer }, own = own,
          incoming = if (!forViewer) null else Incoming(message, MESSAGE,
            if (told) name(members, author)
            else members.find { it.optString("id") != viewer }?.optString("name").orEmpty(),
            plain(last.optString("excerpt"))),
          thread = row.optString("title"), at = row.optString("updatedAt"))
      }

    fun waiting(json: JSONObject): Waiting {
      val threads = items(json.optJSONArray("items")).filter { it.optString("threadId").isNotEmpty() }
      return Waiting(
        threads.filter { it.optString("kind") == "threadRequest" && it.has("messageId") }.associate {
          it.getString("threadId") to (it.optString("at") to Incoming(it.getString("messageId"), QUESTION,
            it.optJSONObject("from")?.optString("name").orEmpty(), plain(it.optString("excerpt"))))
        },
        threads.filter { it.optString("kind") == "deliveryFailed" }.mapTo(mutableSetOf()) { it.getString("threadId") })
    }

    /**
     * A change as it happens. Of the messages after `since`, the newest one
     * for this person counts, unless they have written after it.
     */
    fun update(event: JSONObject, viewer: String, since: Int): ThreadSignal? {
      val data = event.optJSONObject("data") ?: return null
      val messages = items(data.optJSONArray("messages"))
      val last = messages.lastOrNull() ?: return null
      val members = items(data.optJSONArray("members"))
      val people = items(data.optJSONArray("identities")).associate { it.optString("id") to it.optString("memberId") }
      val named = name(members, viewer).takeIf { it.isNotEmpty() }
      val own = { message: JSONObject -> !message.has("guestDelivery") && message.optString("authorMemberId") == viewer }
      val arrived = messages.asReversed().takeWhile { it.getInt("sequence") > since && !own(it) }
        .firstNotNullOfOrNull { message ->
          kind(message, messages, people, viewer, named)?.let { what ->
            Incoming(message.getString("id"), what,
              message.optJSONObject("guestDelivery")?.optString("name") ?: name(members, message.optString("authorMemberId")),
              plain(message.optString("body")))
          }
        }
      return ThreadSignal(path(event.getJSONObject("location"), event.getString("threadId")), event.getString("threadId"),
        ThreadCursor(last.getInt("sequence"), last.getString("id"), 0, ""),
        mine = members.any { it.optString("id") == viewer }, own = own(last), incoming = arrived,
        thread = data.optString("title"), at = data.optString("updatedAt"))
    }

    /**
     * What a message is to this person, or nothing when it's between others:
     * it asks, names or answers them, or it's to everyone in the thread.
     */
    private fun kind(
      message: JSONObject, messages: List<JSONObject>, people: Map<String, String>, viewer: String, named: String?
    ): String? {
      if (message.has("guestDelivery")) return MESSAGE
      val id = message.getString("id")
      val author = message.optString("authorMemberId")
      val request = message.optJSONObject("responseRequest")
      val asked = people[request?.optString("identityId")]
      if (asked == viewer && request?.optString("status") == "open") return QUESTION
      val replied = message.optString("inReplyTo")
      val answers = message.optJSONObject("answers")
      val answersTo = people[answers?.optString("identityId")]
      // One that asks someone else is for them, not a reply, unless it names
      // the message it answers. The Inbox goes by the same rule.
      val aside = asked != null && asked != answersTo && replied != answers?.optString("messageId")
      val answered = messages.filter {
        it.getString("id") == replied || it.optJSONObject("responseRequest")?.optString("respondedBy") == id
      }.map { it.optString("authorMemberId") } + answersTo.takeUnless { aside }
      if (viewer in answered) return REPLY
      if (named != null && Regex("(?<![\\w@])@${Regex.escape(named)}(?!\\w)", RegexOption.IGNORE_CASE).containsMatchIn(message.optString("body"))) return MESSAGE
      val to = strings(message.optJSONArray("notifyIdentityIds")).map { people[it] } + asked
      return if (viewer in to || (to + answered).all { it == null || it == author }) MESSAGE else null
    }
  }
}
