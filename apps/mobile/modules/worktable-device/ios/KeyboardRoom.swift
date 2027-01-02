import ExpoModulesCore
import UIKit

/// What scrolls, and over its end the bar someone writes in. Both move with the
/// keyboard, also while a finger drags it down, instead of being laid out again.
/// What that takes out of sight at the top can still be scrolled to. Android's
/// `KeyboardRoom` works the same way.
final class KeyboardRoom: ExpoView {
  /// How far each has moved, once the keyboard is still. React Native measures by it.
  let onMove = EventDispatcher()
  private let margin: CGFloat = 16
  private var edge: KeyboardEdge?
  private var ticks: CADisplayLink?
  private var settling: DispatchWorkItem?
  /// Whether the keyboard came up for a field in here, and not for a sheet over it.
  private var ours = false
  private var gone: CGFloat = 0
  /// Whether the keyboard was up already, so that a finger can be what moves it.
  private var up = false
  private var told: (list: CGFloat, bar: CGFloat) = (0, 0)

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // The cursor can come back here from a sheet with the keyboard still up.
    for name in [UITextField.textDidBeginEditingNotification, UITextView.textDidBeginEditingNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(wrote), name: name, object: nil)
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    edge?.removeFromSuperview()
    edge = nil
    // A window has a keyboard guide too, but it never moves.
    guard let page = window?.rootViewController?.view else { return leave() }
    let edge = KeyboardEdge()
    edge.moved = { [weak self] in self?.follow() }
    edge.stand(in: page)
    self.edge = edge
  }

  /// A page out of the window goes back to how React Native laid it out.
  private func leave() {
    settling?.cancel()
    ticks?.invalidate()
    ticks = nil
    ours = false
    gone = 0
    up = false
    for view in subviews.prefix(2) { view.transform = .identity }
    tell(0, 0)
  }

  @objc private func wrote(_ note: Notification) {
    guard let field = note.object as? UIView, field.isDescendant(of: self) else { return }
    follow()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if ours { place() }
  }

  /// How much of this the keyboard covers.
  private var covered: CGFloat {
    guard let edge, let page = edge.superview, bounds.height > 0 else { return 0 }
    return max(0, convert(bounds, to: page).maxY - edge.frame.maxY)
  }

  /// Runs inside the keyboard's own animation, so what moves here moves with it.
  private func follow() {
    let tall = covered
    if tall > 0, !ours { ours = holdsCursor(self) }
    guard ours else { return }
    place()
    if tall == 0 { ours = false }
    if ticks == nil {
      let link = CADisplayLink(target: Ticks { [weak self] in self?.tick() }, selector: #selector(Ticks.tick))
      link.add(to: .main, forMode: .common)
      ticks = link
    }
    settling?.cancel()
    let settle = DispatchWorkItem { [weak self] in self?.settle() }
    settling = settle
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: settle)
  }

  private func settle() {
    settling = nil
    place()
    if !ours {
      ticks?.invalidate()
      ticks = nil
    }
  }

  // A message can arrive and the bar can grow while the keyboard is open.
  private func tick() { place() }

  private func place() {
    guard let list = subviews.first else { return }
    let covered = ours ? self.covered : 0
    let scroll = scroller(list)
    let now = scroll.map { max(0, covered - free(in: $0)) } ?? 0
    let back = up ? gone - now : 0
    up = covered > 0
    gone = now
    move(list, now)
    if subviews.count > 1 { move(subviews[1], covered) }
    if let scroll { reach(scroll, back) }
    if settling == nil { tell(now, covered) }
  }

  private func move(_ view: UIView, _ up: CGFloat) {
    if abs(view.transform.ty + up) > 0.1 { view.transform = CGAffineTransform(translationX: 0, y: -up) }
  }

  private func tell(_ list: CGFloat, _ bar: CGFloat) {
    guard abs(told.list - list) > 0.1 || abs(told.bar - bar) > 0.1 else { return }
    told = (list, bar)
    onMove(["list": list, "bar": bar])
  }

  /// The thread: a list that is upside down, so that it starts at its end.
  private func scroller(_ view: UIView) -> UIScrollView? {
    if let scroll = view as? UIScrollView {
      return (scroll.superview?.layer.transform.m22 ?? 1) < 0 ? scroll : nil
    }
    for child in view.subviews {
      if let found = scroller(child) { return found }
    }
    return nil
  }

  /// A short thread leaves room under its last message, which the keyboard can have.
  private func free(in scroll: UIScrollView) -> CGFloat {
    if scroll.contentSize.height > scroll.bounds.height + 1 { return 0 }
    // iOS puts views of its own in there too, and takes them out again.
    let rows = scroll.subviews.compactMap { $0.subviews.first?.subviews }.max { $0.count < $1.count }
    let first = rows?.filter { $0.frame.height > 0 }.map(\.frame.minY).min()
    return max(0, (first ?? scroll.contentSize.height) - margin - behind)
  }

  /// How much of what scrolls is behind the bar, wherever both have moved.
  private var behind: CGFloat {
    guard subviews.count > 1 else { return 0 }
    let list = subviews[0], bar = subviews[1]
    return max(0, list.center.y + list.bounds.height / 2 - (bar.center.y - bar.bounds.height / 2))
  }

  /// Lets the list scroll as much further as has gone out of sight.
  private func reach(_ scroll: UIScrollView, _ back: CGFloat) {
    // Less room at the end can move the list by itself, so this is asked first.
    let y = scroll.contentOffset.y
    if abs(scroll.contentInset.bottom - gone) > 0.1 { scroll.contentInset.bottom = gone }
    if scroll.isTracking {
      // The finger that drags the keyboard also scrolls, and the list has moved
      // with the keyboard already. Its words stay under the finger, unless the
      // thread ends before that.
      if back != 0 { scroll.contentOffset.y = max(min(y, 0), y - back) }
      return
    }
    let most = max(0, scroll.contentSize.height - scroll.bounds.height + gone)
    if !scroll.isDecelerating, scroll.contentOffset.y > most + 0.5 { scroll.contentOffset.y = most }
  }

  private func holdsCursor(_ view: UIView) -> Bool {
    view.isFirstResponder || view.subviews.contains(where: holdsCursor)
  }
}

/// Ends where the keyboard starts, and says so each time that changes.
private final class KeyboardEdge: UIView {
  var moved: () -> Void = {}

  func stand(in page: UIView) {
    isUserInteractionEnabled = false
    translatesAutoresizingMaskIntoConstraints = false
    page.insertSubview(self, at: 0)
    NSLayoutConstraint.activate([
      topAnchor.constraint(equalTo: page.topAnchor),
      leadingAnchor.constraint(equalTo: page.leadingAnchor),
      widthAnchor.constraint(equalToConstant: 1),
      bottomAnchor.constraint(equalTo: page.keyboardLayoutGuide.topAnchor),
    ])
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    moved()
  }
}

/// A display link keeps its target, which would keep the page.
final class Ticks: NSObject {
  private let run: () -> Void
  init(_ run: @escaping () -> Void) { self.run = run }
  @objc func tick() { run() }
}
