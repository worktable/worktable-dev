package dev.worktable.device

import android.content.ClipData
import android.content.Context
import android.graphics.Canvas
import android.net.Uri
import android.provider.OpenableColumns
import android.view.View
import android.webkit.MimeTypeMap
import android.widget.EditText
import androidx.core.graphics.withSave
import androidx.core.view.ViewCompat
import androidx.core.widget.doAfterTextChanged
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Around something people write in, so they can also paste a picture there,
 * drop one, or send one from the keyboard. Words go on into the text, where
 * the names and Docs someone put in stand out.
 */
class PasteArea(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onFiles by EventDispatcher()

  /** What stands out, as it is written, and the mark behind each. */
  var words: List<String> = emptyList()
    set(value) { field = value; invalidate() }
  var marks: List<Mark> = emptyList()
    set(value) { field = value; invalidate() }
  private val painter = MarkPainter()

  override fun dispatchDraw(canvas: Canvas) {
    if (words.isNotEmpty()) for (i in 0 until childCount) (getChildAt(i) as? EditText)?.let { view ->
      canvas.withSave {
        // A long message scrolls inside its box.
        clipRect(view.left, view.top, view.right, view.bottom)
        for ((word, mark) in words.zip(marks)) {
          var at = view.text.indexOf(word)
          while (at >= 0) {
            painter.draw(this, view, at, at + word.length, mark)
            at = view.text.indexOf(word, at + word.length)
          }
        }
      }
    }
    super.dispatchDraw(canvas)
  }

  // React Native lays out what is inside.
  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    if (child !is EditText) return
    // What is drawn here follows the text as it is typed and scrolled.
    child.doAfterTextChanged { if (words.isNotEmpty()) invalidate() }
    child.viewTreeObserver.addOnScrollChangedListener { if (words.isNotEmpty()) invalidate() }
    ViewCompat.setOnReceiveContentListener(child, arrayOf("image/*", "video/*")) { _, content ->
      // Copied text can come with a link to itself. That is still text.
      val parts = content.partition { it.uri?.scheme == "content" && it.text == null }
      parts.first?.let { take(it.clip) }
      parts.second
    }
  }

  private fun take(clip: ClipData) {
    val app = context.applicationContext
    // Only this clip may be read, and only for now, so it is copied at once.
    worker.execute {
      val kept = (0 until clip.itemCount).mapNotNull { index -> runCatching { copy(app, clip.getItemAt(index).uri) }.getOrNull() }
      post { onFiles(mapOf("files" to kept, "missed" to clip.itemCount - kept.size)) }
    }
  }

  private companion object {
    val worker = Executors.newSingleThreadExecutor()

    fun copy(c: Context, uri: Uri): Map<String, Any> {
      val type = c.contentResolver.getType(uri).orEmpty()
      val given = c.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
      }
      val image = type.startsWith("image/")
      // Apps name what they copy after nothing but a number.
      val known = File(given.orEmpty()).name.takeUnless { it.substringBeforeLast('.').all(Char::isDigit) }
      var name = known ?: if (image) "Picture" else "File"
      if (!name.contains('.')) MimeTypeMap.getSingleton().getExtensionFromMimeType(type)?.let { name += ".$it" }
      val file = File(c.cacheDir, "pasted/${UUID.randomUUID()}/$name")
      file.parentFile!!.mkdirs()
      requireNotNull(c.contentResolver.openInputStream(uri)).use { from -> file.outputStream().use(from::copyTo) }
      return mapOf("uri" to Uri.fromFile(file).toString(), "name" to name, "image" to image)
    }
  }
}
