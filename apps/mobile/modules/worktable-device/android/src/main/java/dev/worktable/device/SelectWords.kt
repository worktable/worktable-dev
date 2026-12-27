package dev.worktable.device

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.SystemClock
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.text.style.ReplacementSpan
import android.view.ActionMode
import android.view.HapticFeedbackConstants
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.Magnifier
import android.widget.ScrollView
import android.widget.TextView
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.text.BreakIterator
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max

/**
 * Holds a thread's messages and lets someone select the words in one, as a web
 * page does. React Native draws every paragraph, list item and cell as its own
 * text, and Android selects inside one text at a time, so this keeps the
 * selection itself: hold on a word, then drag either handle as far as the
 * message goes.
 *
 * A message is a view whose native id is `words:` and its own id. What can be
 * selected in it are the texts inside whose native id is `words`.
 */
class SelectWords(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /** A place between two letters: which text, and how far into it. */
  private data class Spot(val block: Int, val at: Int) : Comparable<Spot> {
    override fun compareTo(other: Spot) = compareValuesBy(this, other, Spot::block, Spot::at)
  }

  private class Block(val view: TextView) {
    var text: CharSequence = view.text
    /** A text can be drawn again as it was. Anything else isn't what was selected. */
    fun same(): Boolean {
      val now = view.text
      if (now === text) return true
      if (now.toString() != text.toString()) return false
      text = now
      return true
    }
  }

  /** `id` and `text`: what is selected now, or neither once nothing is. */
  private val onWords by EventDispatcher()
  /** `comment` or `more`, about what is selected. */
  private val onChoice by EventDispatcher()

  var tint = 0
  /** Something is being written about the selection. It stays until that is done. */
  var kept = false
    set(value) {
      if (field == value) return
      field = value
      if (value) hideMenu() else clear()
      if (value) showBy = SystemClock.uptimeMillis() + 1500
    }

  private val dp = resources.displayMetrics.density
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val shape = Path()
  private val matrix = Matrix()
  private val inverse = Matrix()
  private val startHandle = handle(android.R.attr.textSelectHandleLeft)
  private val endHandle = handle(android.R.attr.textSelectHandleRight)

  private var message: String? = null
  private var blocks: List<Block> = emptyList()
  private var start: Spot? = null
  private var finish: Spot? = null

  private fun handle(attribute: Int): Drawable? {
    val styled = context.obtainStyledAttributes(intArrayOf(attribute))
    return styled.getDrawable(0)?.mutate().also { styled.recycle() }
  }

  // Where things are. The list is upside down and moves, so nothing is remembered.

  private fun id(view: View) = view.getTag(com.facebook.react.R.id.view_tag_native_id) as? String

  /** Takes a point in `view` to where it is in this one. False if it isn't in here now. */
  private fun place(view: View, out: Matrix): Boolean {
    out.reset()
    var at = view
    while (at !== this) {
      val parent = at.parent as? ViewGroup ?: return false
      out.postConcat(at.matrix)
      out.postTranslate((at.left - parent.scrollX).toFloat(), (at.top - parent.scrollY).toFloat())
      at = parent
    }
    return true
  }

  /** What of `view` its scrolling parents leave in sight. */
  private fun window(view: View): RectF {
    val seen = RectF(0f, hiddenByKeyboard(), width.toFloat(), height.toFloat())
    val map = Matrix()
    var parent = view.parent
    while (parent is View && parent !== this) {
      if ((parent is ScrollView || parent is HorizontalScrollView) && place(parent, map)) {
        val box = RectF(0f, 0f, parent.width.toFloat(), parent.height.toFloat())
        map.mapRect(box)
        if (!seen.intersect(box)) seen.setEmpty()
      }
      parent = parent.parent
    }
    return seen
  }

  /** The selectable text under a point. */
  private fun textAt(group: ViewGroup, x: Float, y: Float): TextView? {
    for (i in group.childCount - 1 downTo 0) {
      val child = group.getChildAt(i)
      if (child.visibility != VISIBLE) continue
      val point = floatArrayOf(x + group.scrollX - child.left, y + group.scrollY - child.top)
      if (!child.matrix.isIdentity) {
        child.matrix.invert(inverse)
        inverse.mapPoints(point)
      }
      if (point[0] < 0 || point[1] < 0 || point[0] > child.width || point[1] > child.height) continue
      if (child is TextView && id(child) == "words") return child
      if (child is ViewGroup) textAt(child, point[0], point[1])?.let { return it }
    }
    return null
  }

  private fun texts(view: View, found: MutableList<Block> = mutableListOf()): List<Block> {
    if (view is TextView && id(view) == "words") found.add(Block(view))
    else if (view is ViewGroup) for (i in 0 until view.childCount) texts(view.getChildAt(i), found)
    return found
  }

  private fun find(view: View, wanted: String): View? {
    if (id(view) == wanted) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i), wanted)?.let { return it }
    return null
  }

  /** The place nearest a point in the selected message, or the letter there. */
  private fun spotAt(x: Float, y: Float, letter: Boolean = false): Spot? {
    var best: Spot? = null
    var nearest = Float.MAX_VALUE
    val map = Matrix()
    val box = RectF()
    blocks.forEachIndexed { index, block ->
      if (!place(block.view, map)) return@forEachIndexed
      box.set(0f, 0f, block.view.width.toFloat(), block.view.height.toFloat())
      map.mapRect(box)
      val down = max(0f, max(box.top - y, y - box.bottom))
      val across = max(0f, max(box.left - x, x - box.right))
      // Beside a line is nearer than above it, so only a row's cells compare sideways.
      val distance = down * 1000 + across
      if (distance >= nearest) return@forEachIndexed
      nearest = distance
      val point = floatArrayOf(x, y)
      map.invert(inverse)
      inverse.mapPoints(point)
      best = Spot(index, offset(block.view, point[0], point[1], letter))
    }
    return best
  }

  private fun offset(view: TextView, x: Float, y: Float, letter: Boolean): Int {
    val layout = view.layout ?: return 0
    val down = y - view.totalPaddingTop
    if (down < 0) return 0
    if (down > layout.height) return view.text.length
    val line = layout.getLineForVertical(down.toInt())
    val across = x - view.totalPaddingLeft
    val at = layout.getOffsetForHorizontal(line, across)
    // Between letters it is nearer the next one. The finger may still be on this one.
    return if (letter && at > layout.getLineStart(line) && across < layout.getPrimaryHorizontal(at)) at - 1 else at
  }

  /** The foot of the line where the selection starts or ends, and how tall that line is. */
  private fun foot(spot: Spot, ends: Boolean): Pair<PointF, Float>? {
    val view = blocks.getOrNull(spot.block)?.view ?: return null
    val layout = view.layout ?: return null
    if (!place(view, matrix)) return null
    val at = spot.at.coerceIn(0, view.text.length)
    var line = layout.getLineForOffset(at)
    var x = layout.getPrimaryHorizontal(at)
    // A selection that ends where a line wraps ends on that line, not under it.
    if (ends && line > 0 && at == layout.getLineStart(line)) {
      line -= 1
      x = layout.getLineRight(line)
    }
    val point = floatArrayOf(x + view.totalPaddingLeft, layout.getLineBottom(line).toFloat() + view.totalPaddingTop)
    matrix.mapPoints(point)
    return PointF(point[0], point[1]) to (layout.getLineBottom(line) - layout.getLineTop(line)).toFloat()
  }

  private fun seen(spot: Spot, point: PointF): Boolean {
    val box = window(blocks[spot.block].view)
    return !box.isEmpty && point.x >= box.left - dp && point.x <= box.right + dp &&
      point.y >= box.top - dp && point.y <= box.bottom + dp
  }

  // What is selected.

  private fun choose(a: Spot, b: Spot) {
    start = minOf(a, b)
    finish = maxOf(a, b)
    invalidate()
  }

  private fun chooseIn(body: View, id: String) {
    message = id
    blocks = texts(body)
  }

  /** The word at a place, or what stands there if it isn't one. */
  private fun wordAt(spot: Spot): Pair<Spot, Spot>? {
    val text = blocks.getOrNull(spot.block)?.text?.toString()?.ifBlank { null } ?: return null
    var at = spot.at.coerceIn(0, text.length - 1)
    while (at > 0 && blank(text[at])) at--
    while (at < text.length - 1 && blank(text[at])) at++
    val words = BreakIterator.getWordInstance().apply { setText(text) }
    val end = words.following(at).let { if (it == BreakIterator.DONE) text.length else it }
    val start = words.previous().let { if (it == BreakIterator.DONE) 0 else it }
    return Spot(spot.block, start) to Spot(spot.block, end)
  }

  private fun blank(letter: Char) = letter.isWhitespace() || letter == '\u202f'

  /** Holding a word selects it. Off the words, the hold is about the message. */
  private fun hold(): Boolean {
    val view = textAt(this, downX, downY) ?: return false
    val layout = view.layout ?: return false
    if (!place(view, matrix)) return false
    matrix.invert(inverse)
    val point = floatArrayOf(downX, downY)
    inverse.mapPoints(point)
    val line = layout.getLineForVertical((point[1] - view.totalPaddingTop).toInt())
    if (point[0] - view.totalPaddingLeft > layout.getLineRight(line) + 24 * dp) return false
    var body: View? = view
    while (body != null && body !== this && id(body)?.startsWith("words:") != true) body = body.parent as? View
    if (body == null || body === this) return false
    chooseIn(body, id(body)!!.removePrefix("words:"))
    val word = spotAt(downX, downY, true)?.let(::wordAt) ?: return false.also { drop() }
    firstWord = word
    choose(word.first, word.second)
    return true
  }

  /** From the message's menu, which can't say which words. */
  fun select(id: String) {
    val body = find(this, "words:$id") ?: return
    chooseIn(body, id)
    all()
  }

  private fun all() {
    if (blocks.isEmpty()) return drop()
    choose(Spot(0, 0), Spot(blocks.lastIndex, blocks.last().text.length))
    watch()
    tell()
    showMenu()
  }

  fun clear() {
    if (message == null) return
    drop()
    onWords(mapOf("id" to "", "text" to ""))
  }

  private fun drop() {
    message = null
    blocks = emptyList()
    start = null
    finish = null
    firstWord = null
    hideMenu()
    unwatch()
    invalidate()
  }

  private fun tell() = onWords(mapOf("id" to (message ?: ""), "text" to said()))

  /** The words selected, with a line between texts as between paragraphs. */
  private fun said(): String {
    val a = start ?: return ""
    val b = finish ?: return ""
    val out = StringBuilder()
    var above: Float? = null
    for (index in a.block..b.block) {
      val block = blocks[index]
      val part = plain(block.text, if (index == a.block) a.at else 0, if (index == b.block) b.at else block.text.length)
      val top = if (place(block.view, matrix)) floatArrayOf(0f, 0f).also(matrix::mapPoints)[1] else null
      if (part.isEmpty()) continue
      // A table's cells share a row.
      if (out.isNotEmpty()) out.append(if (top != null && above != null && abs(top - above) < 1) "\t" else "\n\n")
      out.append(part)
      above = top
    }
    return out.toString()
  }

  /** Without what is only there to be looked at: a Doc's icon, and the room around code. */
  private fun plain(text: CharSequence, start: Int, end: Int): String {
    if (text !is Spanned) return text.subSequence(start, end).trim().toString()
    val skip = mutableSetOf<Int>()
    for (span in text.getSpans(start, end, ReplacementSpan::class.java))
      skip.addAll(text.getSpanStart(span) until text.getSpanEnd(span))
    for (span in text.getSpans(start, end, BackgroundColorSpan::class.java)) {
      skip.addAll(listOf(text.getSpanStart(span), text.getSpanEnd(span) - 1).filter { it >= 0 && text[it] == '\u202f' })
    }
    return (start until end).filter { it !in skip }.map { text[it] }.joinToString("").trim()
  }

  // Touch.

  private enum class Drag { START, FINISH, WORDS }
  private var drag: Drag? = null
  /** The other end of what is being dragged. */
  private var anchor: Spot? = null
  private var firstWord: Pair<Spot, Spot>? = null
  private var downX = 0f
  private var downY = 0f
  private var x = 0f
  private var y = 0f
  /** From the finger to the words it moves, which it would otherwise cover. */
  private var liftX = 0f
  private var liftY = 0f
  private var moved = false
  private var last: MotionEvent? = null
  private var glass: Magnifier? = null

  // Sooner than React Native's own hold, which opens the message's menu.
  private val held = Runnable {
    val event = last ?: return@Runnable
    if (!hold()) return@Runnable
    performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    hideMenu()
    take(event)
    val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
    super.dispatchTouchEvent(cancel)
    cancel.recycle()
    liftX = 0f
    liftY = 0f
    drag = Drag.WORDS
    watch()
  }

  /** The touch is this view's from here on: no tap, no scroll, no swipe. */
  private fun take(event: MotionEvent) {
    NativeGestureUtil.notifyNativeGestureStarted(this, event)
    parent?.requestDisallowInterceptTouchEvent(true)
  }

  private fun handleAt(x: Float, y: Float): Drag? {
    val a = start ?: return null
    val b = finish ?: return null
    var best: Drag? = null
    var nearest = 30 * dp
    for ((which, spot) in listOf(Drag.START to a, Drag.FINISH to b)) {
      val (point, line) = foot(spot, which == Drag.FINISH) ?: continue
      if (!seen(spot, point)) continue
      val side = (if (which == Drag.START) startHandle else endHandle)?.intrinsicWidth ?: 0
      val away = hypot(point.x + (if (which == Drag.START) -side else side) / 4f - x, point.y + side / 2f - y)
      if (away >= nearest) continue
      nearest = away
      best = which
      liftX = point.x - x
      liftY = point.y - line / 2 - y
    }
    return best
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        last?.recycle()
        last = MotionEvent.obtain(event)
        downX = event.x
        downY = event.y
        showBy = 0
        moved = false
        drag = handleAt(event.x, event.y)
        if (drag != null) {
          anchor = if (drag == Drag.START) finish else start
          x = event.x
          y = event.y
          hideMenu()
          take(event)
          return true
        }
        // A tap puts the selection away, and does nothing else.
        if (message != null) NativeGestureUtil.notifyNativeGestureStarted(this, event)
        postDelayed(held, 400)
      }
      MotionEvent.ACTION_POINTER_DOWN -> removeCallbacks(held)
      MotionEvent.ACTION_MOVE -> {
        if (hypot(event.x - downX, event.y - downY) > slop) {
          moved = true
          removeCallbacks(held)
        }
        if (drag != null) {
          x = event.x
          y = event.y
          if (moved) {
            pull()
            removeCallbacks(creep)
            postOnAnimation(creep)
          }
          return true
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        removeCallbacks(held)
        removeCallbacks(creep)
        if (Build.VERSION.SDK_INT >= 29) glass?.dismiss()
        val dragged = drag != null
        drag = null
        if (dragged || message != null) NativeGestureUtil.notifyNativeGestureEnded(this, event)
        if (dragged) {
          tell()
          showMenu()
          return true
        }
        if (message != null && !kept && !moved && event.actionMasked == MotionEvent.ACTION_UP) clear()
      }
    }
    if (drag != null) return true
    return super.dispatchTouchEvent(event)
  }

  /** Moves the end being dragged to the finger. */
  private fun pull() {
    val spot = spotAt(x + liftX, y + liftY, drag == Drag.WORDS) ?: return
    val before = (start to finish)
    if (drag == Drag.WORDS) {
      // Before the finger is lifted it takes whole words, from the first one held.
      val first = firstWord ?: return
      val word = wordAt(spot) ?: return
      choose(minOf(first.first, word.first), maxOf(first.second, word.second))
    } else {
      val fixed = anchor ?: return
      if (spot != fixed) choose(spot, fixed)
    }
    if (before != (start to finish) && Build.VERSION.SDK_INT >= 27) performHapticFeedback(HapticFeedbackConstants.TEXT_HANDLE_MOVE)
    if (Build.VERSION.SDK_INT < 29) return
    val end = when (drag) {
      Drag.WORDS -> spot >= (firstWord?.second ?: spot)
      else -> spot > (anchor ?: spot)
    }
    val (point, line) = foot(spot, end) ?: return
    val lens = glass ?: Magnifier.Builder(this).build().also { glass = it }
    lens.show(point.x, point.y - line / 2)
  }

  /** Near the top or bottom, the thread moves along under the finger. */
  private val creep = object : Runnable {
    override fun run() {
      if (drag == null) return
      val edge = 56 * dp
      val head = hiddenByKeyboard()
      val past = if (y < head + edge) y - head - edge else if (y > height - edge) y - height + edge else return
      // Not past the end of the message, which is as far as it can go.
      val (end, line) = foot(if (past < 0) Spot(0, 0) else Spot(blocks.lastIndex, blocks.last().text.length), past > 0) ?: return
      if (if (past < 0) end.y - line > head + 8 * dp else end.y < height - 32 * dp) return
      if (scroll((past / edge).coerceIn(-1.5f, 1.5f) * 9 * dp)) pull()
      postOnAnimation(this)
    }
  }

  private fun scroll(down: Float): Boolean {
    var list = blocks.firstOrNull()?.view?.parent
    while (list != null && list !is ScrollView) list = if (list === this) null else list.parent
    if (list !is ScrollView || !place(list, matrix)) return false
    val turned = FloatArray(9).also(matrix::getValues)[Matrix.MSCALE_Y] < 0
    val before = list.scrollY
    list.scrollBy(0, (if (turned) -down else down).toInt())
    return list.scrollY != before
  }

  // Android's own bar over a selection.

  private var mode: ActionMode? = null

  private val menu = object : ActionMode.Callback2() {
    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
      listOf("Comment", "Copy", "More", "Select All").forEachIndexed { index, name ->
        menu.add(Menu.NONE, index, index, name).setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
      }
      return true
    }
    override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
      when (item.itemId) {
        0 -> onChoice(mapOf("choice" to "comment", "id" to (message ?: ""), "text" to said()))
        1 -> {
          val board = context.getSystemService(ClipboardManager::class.java)
          board?.setPrimaryClip(ClipData.newPlainText(null, said()))
          clear()
        }
        2 -> {
          onChoice(mapOf("choice" to "more", "id" to (message ?: ""), "text" to said()))
          clear()
        }
        3 -> all()
      }
      return true
    }
    override fun onDestroyActionMode(ended: ActionMode) {
      if (mode !== ended) return
      mode = null
      if (!kept) clear()
    }
    override fun onGetContentRect(mode: ActionMode, view: View, out: Rect) = bounds().roundOut(out)
  }

  /** The part of the selection in sight, with room for its handles. */
  private fun bounds(): RectF {
    val a = start?.let { foot(it, false) }
    val b = finish?.let { foot(it, true) }
    val top = a?.let { it.first.y - it.second } ?: 0f
    val bottom = b?.let { it.first.y + (endHandle?.intrinsicHeight ?: 0) } ?: height.toFloat()
    val one = a != null && b != null && abs(a.first.y - b.first.y) < 1
    val box = RectF(if (one) a!!.first.x else 0f, top, if (one) b!!.first.x else width.toFloat(), bottom)
    if (box.right <= box.left) box.right = box.left + 1
    // Out of sight, it is nowhere, and the bar hides until it is back.
    if (!box.intersect(0f, hiddenByKeyboard(), width.toFloat(), height.toFloat())) box.set(-2f, -2f, -1f, -1f)
    return box
  }

  private fun showMenu() {
    if (kept || message == null) return
    mode?.let {
      it.invalidateContentRect()
      return
    }
    mode = startActionMode(menu, ActionMode.TYPE_FLOATING)
  }

  private fun hideMenu() {
    val shown = mode ?: return
    mode = null
    shown.finish()
  }

  // Drawn over the messages, and again whenever they move under it.

  private var drawn: List<Any?> = emptyList()
  private var watching: ViewTreeObserver? = null
  private val moves = ViewTreeObserver.OnPreDrawListener {
    if (message != null) {
      if (blocks.any { !it.same() }) clear()
      else {
        show()
        val now = listOf(start?.let { foot(it, false)?.first }, finish?.let { foot(it, true)?.first }, hiddenByKeyboard())
        if (now != drawn) {
          drawn = now
          invalidate()
          mode?.invalidateContentRect()
        }
      }
    }
    true
  }

  /** Writing somewhere else puts the selection away. */
  private val focus = ViewTreeObserver.OnGlobalFocusChangeListener { _, now ->
    if (!kept && now is EditText) clear()
  }

  private fun watch() {
    if (watching?.isAlive == true) return
    watching = viewTreeObserver.also {
      it.addOnPreDrawListener(moves)
      it.addOnGlobalFocusChangeListener(focus)
    }
  }

  private fun unwatch() {
    watching?.takeIf { it.isAlive }?.let {
      it.removeOnPreDrawListener(moves)
      it.removeOnGlobalFocusChangeListener(focus)
    }
    watching = null
  }

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    val a = start ?: return
    val b = finish ?: return
    fill.color = tint and 0xffffff or (0x4d shl 24)
    for (index in a.block..b.block) {
      val block = blocks.getOrNull(index) ?: continue
      val layout = block.view.layout ?: continue
      if (!place(block.view, matrix)) continue
      val length = block.view.text.length
      layout.getSelectionPath(
        (if (index == a.block) a.at else 0).coerceAtMost(length),
        (if (index == b.block) b.at else length).coerceAtMost(length), shape)
      canvas.save()
      canvas.clipRect(window(block.view))
      canvas.concat(matrix)
      canvas.translate(block.view.totalPaddingLeft.toFloat(), block.view.totalPaddingTop.toFloat())
      canvas.drawPath(shape, fill)
      canvas.restore()
    }
    for ((spot, image) in listOf(a to startHandle, b to endHandle)) {
      val point = foot(spot, spot === b)?.first ?: continue
      if (image == null || !seen(spot, point)) continue
      val left = point.x - image.intrinsicWidth * (if (spot === b) 0.25f else 0.75f)
      image.setTint(tint)
      image.setBounds(left.toInt(), point.y.toInt(), left.toInt() + image.intrinsicWidth, point.y.toInt() + image.intrinsicHeight)
      image.draw(canvas)
    }
  }

  private var showBy = 0L
  private var covered = 0f

  /** Keeps what a comment is about in sight as the keyboard opens for it, however late that is. */
  private fun show() {
    val now = SystemClock.uptimeMillis()
    val opening = hiddenByKeyboard() > covered
    covered = hiddenByKeyboard()
    if (opening && kept) showBy = now + 500
    if (showBy < now) return
    val end = finish?.let { foot(it, true) } ?: return
    val top = end.first.y - end.second - 12 * dp - hiddenByKeyboard()
    val bottom = end.first.y + 28 * dp
    if (top < 0) scroll(top) else if (bottom > height) scroll(bottom - height)
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    removeCallbacks(held)
    removeCallbacks(creep)
    clear()
  }
}
