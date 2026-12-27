package dev.worktable.device

import android.content.Context
import android.view.MotionEvent
import android.view.ViewConfiguration
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs

/**
 * Holds something that scrolls sideways inside tabs that swipe. A quick swipe
 * would otherwise go to the tabs. At its end, and for a swipe up or down, the
 * page gets the touch back.
 */
class SidewaysArea(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private var x = 0f
  private var y = 0f

  private fun scrolls(direction: Int) = getChildAt(0)?.canScrollHorizontally(direction) == true

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        x = event.x
        y = event.y
        if (scrolls(1) || scrolls(-1)) parent.requestDisallowInterceptTouchEvent(true)
      }
      MotionEvent.ACTION_MOVE -> {
        val across = event.x - x
        val along = event.y - y
        if (abs(across) > slop || abs(along) > slop) {
          val ours = abs(across) > abs(along) && scrolls(if (across < 0) 1 else -1)
          if (!ours) parent.requestDisallowInterceptTouchEvent(false)
        }
      }
    }
    return super.onInterceptTouchEvent(event)
  }
}
