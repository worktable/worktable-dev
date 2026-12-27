package dev.worktable.device

import android.content.Context
import android.graphics.Typeface
import android.text.Selection
import android.text.Spannable
import android.view.MotionEvent
import java.text.BreakIterator
import android.util.TypedValue
import android.widget.TextView
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.ceil

// A real read-only selection lets Android provide its range handles and Copy,
// without offering Cut, Paste or a keyboard on somebody else's message.
class QuotePassage(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onPassage by EventDispatcher()
  private val onPassageSize by EventDispatcher()
  private var measuredLines = 0
  val passage: TextView = object : TextView(context) {
    override fun onSelectionChanged(start: Int, end: Int) {
      super.onSelectionChanged(start, end)
      if (start >= 0 && end >= 0 && end != start) {
        onPassage(mapOf("start" to minOf(start,end), "end" to maxOf(start,end)))
      }
    }

    // Tapping a word also picks it. A long press keeps Android’s native
    // selection handles. Never intercept the list's vertical scroll.
    override fun onTouchEvent(event: MotionEvent): Boolean {
      val handled = super.onTouchEvent(event)
      if (event.actionMasked == MotionEvent.ACTION_UP && selectionStart == selectionEnd) {
        val body = text as? Spannable ?: return handled
        val pos = getOffsetForPosition(event.x, event.y)
        if (pos in body.indices && !body[pos].isWhitespace()) {
          val words = BreakIterator.getWordInstance().apply { setText(body.toString()) }
          val start = words.preceding(pos + 1)
          val end = words.following(pos)
          if (start >= 0 && end > start) Selection.setSelection(body, start, end)
        }
      }
      return handled
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
      super.onLayout(changed, l, t, r, b)
      val lines = layout?.height ?: return
      if (width > 0 && lines > 0 && measuredLines != lines) {
        measuredLines = lines
        onPassageSize(mapOf("height" to ceil(lines / resources.displayMetrics.density).toInt()))
      }
    }
  }.apply {
    setTextIsSelectable(true)
    isClickable = true
    isLongClickable = true
    isFocusableInTouchMode = true
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    typeface = ReactFontManager.getInstance().getTypeface("GeneralMedium", Typeface.NORMAL, context.assets)
    includeFontPadding = false
    setLineSpacing(0f, 1.28f)
  }
  init { addView(passage, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)) }
}
