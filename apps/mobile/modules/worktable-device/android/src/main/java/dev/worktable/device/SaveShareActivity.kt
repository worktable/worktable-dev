package dev.worktable.device

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Typeface
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.ColorDrawable
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.*
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.util.UUID
import kotlin.concurrent.thread

/** The originating app can go away as soon as we finish. Take our own copy first. */
class SaveShareActivity : Activity() {
  private val id = UUID.randomUUID().toString()
  private val root by lazy { File(filesDir, "notes-v1") }
  private val staging by lazy { File(root, ".$id") }
  private lateinit var save: Button
  private lateinit var editor: EditText
  private lateinit var status: TextView
  private lateinit var preview: ImageView
  @Volatile private var saving = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val shortcut = intent.action == "android.intent.action.CREATE_NOTE"
    if (!shortcut && intent.action != Intent.ACTION_SEND) { finish(); return }
    val photo = !shortcut && intent.type?.startsWith("image/") == true
    val sharedText = if (shortcut) "" else intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
    if (!shortcut && !photo && (intent.type != "text/plain" || sharedText.isBlank())) { finish(); return }
    fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()
    val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val ink = Color.parseColor(if (dark) "#e4e6ea" else "#1b2533")
    val muted = Color.parseColor(if (dark) "#acb2bc" else "#596472")
    val accent = Color.parseColor(if (dark) "#87b9ff" else "#065ada")
    val face = Typeface.createFromAsset(assets, "GeneralSans-Medium.otf")
    val strong = Typeface.createFromAsset(assets, "GeneralSans-Semibold.otf")
    fun surface(hex: String, radius: Int) = GradientDrawable().apply {
      setColor(Color.parseColor(hex))
      cornerRadius = dp(radius).toFloat()
    }
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    val layout = LinearLayout(this).apply {
      background = surface(if (dark) "#1c1f23" else "#ffffff", 20)
      orientation = LinearLayout.VERTICAL
      setPadding(dp(20), dp(18), dp(20), dp(12))
    }
    // The share sheet works even when the user's domain isn't in the APK.
    val link = if (photo || shortcut) null else sharedLink(sharedText)
    layout.addView(TextView(this).apply {
      setText(if (link != null) "Worktable link" else "Private note")
      textSize = 19f
      typeface = strong
      setTextColor(ink)
    })
    status = TextView(this).apply {
      setText("On this phone")
      setTextColor(muted)
      typeface = face
      setPadding(0, dp(4), 0, dp(14))
    }
    if (link == null) layout.addView(status)
    else {
      status.setText(link.host)
      layout.addView(status)
      layout.addView(TextView(this).apply {
        setText(link.toString())
        setTextColor(ink)
        typeface = face
        textSize = 15f
        maxLines = 3
        ellipsize = android.text.TextUtils.TruncateAt.END
      })
    }
    preview = ImageView(this).apply { visibility = View.GONE }
    layout.addView(preview, -1, dp(134))
    editor = EditText(this).apply {
      id = android.R.id.edit
      hint = "Add a note…"
      background = surface(if (dark) "#292d33" else "#f1f3f6", 12)
      setTextColor(ink)
      setHintTextColor(muted)
      typeface = face
      textSize = 16f
      letterSpacing = 0.018f
      setPadding(dp(12), dp(12), dp(12), dp(12))
      maxLines = 6
      minLines = 2
      gravity = Gravity.TOP
      setText(sharedText)
    }
    if (link == null) layout.addView(editor)
    val actions = LinearLayout(this).apply { gravity = Gravity.END; setPadding(0, dp(12), 0, 0) }
    actions.addView(Button(this).apply {
      if (link == null) setText(android.R.string.cancel) else setText("Save as note")
      isAllCaps = false
      background = ColorDrawable(Color.TRANSPARENT)
      stateListAnimator = null
      typeface = face
      setTextColor(accent)
      setOnClickListener { if (!saving) {
        if (link == null) finish() else commit(false)
      } }
    })
    save = Button(this).apply {
      setText(if (link == null) "Save" else "Open")
      isAllCaps = false
      typeface = strong
      setTextColor(Color.WHITE)
      background = surface("#065deb", 24)
      stateListAnimator = null
      minHeight = dp(44)
      setPadding(dp(20), 0, dp(20), 0)
      isEnabled = !photo
      setOnClickListener {
        if (link == null) commit(photo)
        else {
          val open = packageManager.getLaunchIntentForPackage(packageName) ?: return@setOnClickListener
          startActivity(open.setAction(Intent.ACTION_VIEW).setData(link))
          finish()
        }
      }
    }
    actions.addView(save)
    layout.addView(actions)
    setContentView(ScrollView(this).apply { addView(layout) })
    window.decorView.setBackgroundColor(Color.TRANSPARENT)
    window.setLayout((resources.displayMetrics.widthPixels - dp(32)).coerceAtMost(dp(440)), -2)
    if (shortcut) {
      editor.requestFocus()
      window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
    }
    if (photo) preparePhoto()
  }

  private fun sharedLink(text: String): Uri? = runCatching {
    val origin = File(filesDir, "origin-v1").readText()
    val raw = text.trim()
    val link = URI(raw)
    if (link.scheme != "https" || link.host == null || link.rawUserInfo != null) return null
    val direct = raw.startsWith("$origin/") && link.rawPath.matches(
      Regex("/(?:spaces/.+|threads(?:/.*)?|library(?:/.*)?|recent|activity)?"))
    if (direct || raw.startsWith("https://app.worktable.cloud/linked/open/")) Uri.parse(raw) else null
  }.getOrNull()

  @Suppress("DEPRECATION")
  private fun preparePhoto() {
    status.text = "Copying photo…"
    val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
    thread {
      val bitmap = runCatching {
        require(uri != null && uri.scheme == "content")
        require(packageManager.resolveContentProvider(uri.authority ?: "", 0)?.packageName != packageName)
        require(staging.mkdirs())
        val image = File(staging, "photo")
        contentResolver.openInputStream(uri)!!.use { input ->
          FileOutputStream(image).use { output ->
            val buffer = ByteArray(64 * 1024)
            var size = 0
            while (true) {
              val n = input.read(buffer)
              if (n == -1) break
              size += n
              require(size <= 32 * 1024 * 1024)
              output.write(buffer, 0, n)
            }
            output.fd.sync()
          }
        }
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(image.path, options)
        require(options.outWidth > 0 && options.outHeight > 0)
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > 768) {
          options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
        }
        options.inJustDecodeBounds = false
        BitmapFactory.decodeFile(image.path, options)
      }.getOrNull()
      runOnUiThread {
        if (isDestroyed || isFinishing) { staging.deleteRecursively(); return@runOnUiThread }
        if (bitmap == null) {
          status.text = "Choose a readable photo up to 32 MB."
        } else {
          preview.setImageBitmap(bitmap)
          preview.visibility = View.VISIBLE
          save.isEnabled = true
          status.text = "On this phone"
        }
      }
    }
  }

  private fun commit(photo: Boolean) {
    val text = editor.text.toString().trim()
    if (!photo && text.isEmpty()) { editor.error = "Write a note"; return }
    if (saving) return
    saving = true
    save.isEnabled = false
    val data = JSONObject().put("id", id).put("body", text)
      .put("at", System.currentTimeMillis()).put("photo", photo)
    thread {
      val saved = runCatching {
        staging.mkdirs()
        FileOutputStream(File(staging, "note.json")).use {
          it.write(data.toString().toByteArray())
          it.fd.sync()
        }
        check(staging.renameTo(File(root, id)))
      }.isSuccess
      runOnUiThread {
        saving = false
        if (saved) {
          Toast.makeText(applicationContext, "Note saved on this phone", Toast.LENGTH_SHORT).show()
          finish()
        } else if (!isDestroyed) {
          status.text = "Couldn’t save. Check free space and try again."
          save.isEnabled = true
        }
      }
    }
  }

  override fun onDestroy() {
    if (!saving) staging.deleteRecursively()
    super.onDestroy()
  }
}
