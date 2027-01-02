package dev.worktable.device

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max
import kotlin.math.min

/**
 * Makes room for the keyboard on every page. The app draws behind the system
 * bars, so Android no longer does. A page whose field is in a [KeyboardRoom]
 * moves with the keyboard. Any other gets shorter by it.
 */
class Keyboard private constructor(private val content: View) :
  WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
  private var ime = 0
  private var moving = false
  private var elsewhere = false
  private var room: KeyboardRoom? = null

  /** The room with the cursor in it. Closing a keyboard can take the cursor first. */
  private fun find(): KeyboardRoom? {
    val field = content.findFocus() ?: return room?.takeIf { it.isAttachedToWindow }
    var at: View? = field
    while (at != null && at !is KeyboardRoom) at = at.parent as? View
    return at as? KeyboardRoom
  }

  private fun height(insets: WindowInsetsCompat) = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom

  /** The keyboard is this tall, or will be once it stops moving. */
  private fun apply(tall: Int) {
    // One that comes up over a sheet is the sheet's to make room for, until it's gone.
    elsewhere = if (tall == ime) elsewhere else tall > ime && !content.hasWindowFocus()
    if (elsewhere) return
    ime = tall
    val now = find()
    if (room !== now) {
      room?.follow(0)
      room = now
    }
    val rest = if (now == null) tall else 0
    if (content.paddingBottom != rest) content.setPadding(0, 0, 0, rest)
    if (!moving) now?.follow(tall)
  }

  override fun onPrepare(animation: WindowInsetsAnimationCompat) {
    if (animation.typeMask and WindowInsetsCompat.Type.ime() == 0) return
    moving = true
    settleIn(1000)
  }

  /** Android can drop a move it said was coming, and then never says it ended. */
  private fun settleIn(ms: Long) {
    content.removeCallbacks(settle)
    content.postDelayed(settle, ms)
  }

  private val settle = Runnable {
    moving = false
    room?.follow(ime)
  }

  override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>): WindowInsetsCompat {
    if (moving && !elsewhere) room?.follow(height(insets), false)
    if (moving) settleIn(1000)
    return insets
  }

  override fun onEnd(animation: WindowInsetsAnimationCompat) {
    if (animation.typeMask and WindowInsetsCompat.Type.ime() == 0) return
    content.removeCallbacks(settle)
    settle.run()
  }

  companion object {
    fun follow(content: View) {
      val keyboard = Keyboard(content)
      ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets ->
        keyboard.apply(keyboard.height(insets))
        insets
      }
      ViewCompat.setWindowInsetsAnimationCallback(content, keyboard)
      // The cursor can move to another page, or back from a sheet, with the keyboard up.
      val again = { ViewCompat.getRootWindowInsets(content)?.let { keyboard.apply(keyboard.height(it)) } }
      content.viewTreeObserver.addOnGlobalFocusChangeListener { _, now -> if (now != null) again() }
      content.viewTreeObserver.addOnWindowFocusChangeListener { focused -> if (focused) again() }
    }
  }
}

/**
 * What scrolls, and over its end the bar someone writes in. As the keyboard
 * opens, both move up with it instead of being laid out again, so nothing jumps.
 * What that takes out of sight at the top can still be scrolled to.
 */
class KeyboardRoom(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /** How far each has moved, once the keyboard is still. React Native finds touches by it. */
  private val onMove by EventDispatcher()
  private val margin = 16 * resources.displayMetrics.density
  private var tall = 0
  private var still = true
  private var told = 0f to 0f
  private var free = 0f

  /** How much of the top of what scrolls is out of sight. */
  var hidden = 0f
    private set

  init {
    // What scrolls goes on past the end of this, behind the phone's own bar.
    clipChildren = false
  }

  // React Native lays both out. The view under this one would stack them its own way.
  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit

  fun follow(tall: Int, still: Boolean = true) {
    if (this.tall == 0 && tall > 0) viewTreeObserver.addOnPreDrawListener(moves)
    if (tall == 0 && this.tall > 0) viewTreeObserver.removeOnPreDrawListener(moves)
    this.tall = tall
    this.still = still
    place()
  }

  // A message can arrive and the bar can grow while the keyboard is open.
  private val moves = ViewTreeObserver.OnPreDrawListener {
    place()
    true
  }

  private fun place() {
    val at = IntArray(2).also(::getLocationInWindow)
    val covered = max(0, tall - (rootView.height - at[1] - height)).toFloat()
    val list = getChildAt(0) ?: return
    val scroll = scroller(list)
    hidden = if (scroll == null) 0f else max(0f, covered - free(scroll))
    list.translationY = -hidden
    getChildAt(1)?.translationY = -covered
    scroll?.let(::reach)
    if (!still || told == hidden to covered) return
    told = hidden to covered
    val density = resources.displayMetrics.density
    onMove(mapOf("list" to hidden / density, "bar" to covered / density))
  }

  /** The thread: a list that is upside down, so that it starts at its end. */
  private fun scroller(view: View): ScrollView? {
    if (view is ScrollView) return view.takeIf { it.scaleY < 0 }
    if (view is ViewGroup) for (i in 0 until view.childCount) scroller(view.getChildAt(i))?.let { return it }
    return null
  }

  /** A short thread leaves room under its last message, which the keyboard can have. */
  private fun free(scroll: ScrollView): Float {
    val content = scroll.getChildAt(0) as? ViewGroup ?: return 0f
    // Rows out of sight aren't among the children, so this can only be read at the end.
    if (content.height > scroll.height) free = 0f
    else if (scroll.scrollY == 0) {
      var first = content.height
      for (i in 0 until content.childCount) content.getChildAt(i).let { if (it.height > 0) first = min(first, it.top) }
      free = max(0f, first - margin - behind())
    }
    return free
  }

  /** How much of what scrolls is behind the bar, wherever both have moved. */
  private fun behind(): Int {
    val list = getChildAt(0) ?: return 0
    val bar = getChildAt(1) ?: return 0
    return max(0, list.bottom - bar.top)
  }

  /** Lets the list scroll as much further as has gone out of sight. */
  private fun reach(scroll: ScrollView) {
    val more = hidden.toInt()
    if (scroll.paddingBottom != more) scroll.setPadding(0, 0, 0, more)
    val most = max(0, (scroll.getChildAt(0)?.height ?: 0) - scroll.height + more)
    if (scroll.scrollY > most) scroll.scrollTo(scroll.scrollX, most)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(moves)
    tall = 0
    super.onDetachedFromWindow()
  }
}

/** How much of a view's top the keyboard has pushed out of sight. */
internal fun View.hiddenByKeyboard(): Float {
  var at = parent
  while (at != null && at !is KeyboardRoom) at = at.parent
  return (at as? KeyboardRoom)?.hidden ?: 0f
}
