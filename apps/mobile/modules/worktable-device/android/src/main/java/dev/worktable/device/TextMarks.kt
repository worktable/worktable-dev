package dev.worktable.device

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.widget.TextView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** How one kind of mark looks, in dp. `above` and `below` are from the baseline. */
class Mark(val fill: Int, val radius: Float, val above: Float, val below: Float, val reach: Float)

/**
 * Draws the rounded fill behind inline code, names and Docs in the text it
 * holds, which Android otherwise fills as a plain rectangle. The text says
 * where with a background no one can see: its alpha is the mark's number.
 */
class TextMarks(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var marks: List<Mark> = emptyList()
    set(value) { field = value; invalidate() }
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val shape = Path()
  private val box = RectF()

  override fun dispatchDraw(canvas: Canvas) {
    for (i in 0 until childCount) (getChildAt(i) as? TextView)?.let { draw(canvas, it) }
    super.dispatchDraw(canvas)
  }

  private fun draw(canvas: Canvas, view: TextView) {
    val text = view.text as? Spanned ?: return
    val layout = view.layout ?: return
    val dp = resources.displayMetrics.density
    val scale = dp * resources.configuration.fontScale
    val left = view.left + view.totalPaddingLeft
    val top = view.top + view.totalPaddingTop
    for (span in text.getSpans(0, text.length, BackgroundColorSpan::class.java)) {
      val mark = marks.getOrNull(Color.alpha(span.backgroundColor) - 1) ?: continue
      val start = text.getSpanStart(span)
      val end = text.getSpanEnd(span)
      if (end <= start) continue
      val first = layout.getLineForOffset(start)
      val last = layout.getLineForOffset(end - 1)
      paint.color = mark.fill
      for (line in first..last) {
        // What wraps is cut at the line's end, as a browser cuts it.
        val from = if (line == first) layout.getPrimaryHorizontal(start) - mark.reach * dp else layout.getLineLeft(line)
        val to = if (line == last && end < layout.getLineEnd(line)) layout.getPrimaryHorizontal(end) else layout.getLineRight(line)
        val baseline = layout.getLineBaseline(line)
        box.set(left + from, top + baseline - mark.above * scale,
          left + to + (if (line == last) mark.reach * dp else 0f), top + baseline + mark.below * scale)
        val r = mark.radius * dp
        val a = if (line == first) r else 0f
        val b = if (line == last) r else 0f
        shape.rewind()
        shape.addRoundRect(box, floatArrayOf(a, a, b, b, b, b, a, a), Path.Direction.CW)
        canvas.drawPath(shape, paint)
      }
    }
  }
}
