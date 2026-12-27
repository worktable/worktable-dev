package dev.worktable.device

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.security.MessageDigest

private const val MAX_SIDE = 4096

private fun <T> read(uri: String, use: (PdfRenderer) -> T): T {
  val file = File(requireNotNull(Uri.parse(uri).path))
  return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
    PdfRenderer(descriptor).use(use)
  }
}

/** Each page's width for a height of one. */
internal fun pdfPages(uri: String): List<Double> = read(uri) { pdf ->
  (0 until pdf.pageCount).map { index ->
    pdf.openPage(index).use { it.width.toDouble() / it.height }
  }
}

/** Draws a page as a picture and says where it is. */
internal fun pdfPage(context: Context, uri: String, index: Int, width: Int): String {
  val source = File(requireNotNull(Uri.parse(uri).path))
  val key = MessageDigest.getInstance("SHA-256")
    .digest("${source.path}:${source.lastModified()}:${source.length()}".toByteArray())
    .take(16).joinToString("") { "%02x".format(it) }
  val folder = File(context.cacheDir, "thread-files/pages/$key").apply { mkdirs() }
  val target = File(folder, "$index-$width.png")
  if (!target.isFile) read(uri) { pdf ->
    pdf.openPage(index).use { page ->
      val scale = minOf(width.toDouble() / page.width, MAX_SIDE.toDouble() / page.height)
      val bitmap = Bitmap.createBitmap(
        (page.width * scale).toInt().coerceAtLeast(1), (page.height * scale).toInt().coerceAtLeast(1),
        Bitmap.Config.ARGB_8888)
      try {
        bitmap.eraseColor(Color.WHITE)
        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        val part = File.createTempFile("part", null, folder)
        part.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        check(part.renameTo(target))
      } finally {
        bitmap.recycle()
      }
    }
  }
  return Uri.fromFile(target).toString()
}
