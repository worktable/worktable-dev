import ExpoModulesCore
import UIKit

/// Holds a thread's messages and lets someone select the words in one, as a web
/// page does. React Native draws every paragraph, list item and cell as its own
/// text, and iOS can't select in those at all, so this keeps the selection
/// itself: hold on a word, then drag either handle as far as the message goes.
/// Android's `SelectWords` works the same way.
///
/// A message is a view whose native id is `words:` and its own id. What can be
/// selected in it are the texts inside whose native id is `words`.
final class SelectWords: ExpoView, UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
  /// A place between two letters: which text, and how far into it.
  private struct Spot: Comparable {
    let block: Int, at: Int
    static func < (a: Spot, b: Spot) -> Bool { (a.block, a.at) < (b.block, b.at) }
  }

  private final class Block {
    let view: UIView
    private(set) var lines: TextLines
    init?(_ view: UIView) {
      guard let lines = TextLines(view) else { return nil }
      self.view = view
      self.lines = lines
    }
    var length: Int { lines.text.length }
    /// A text can be drawn again as it was. Anything else isn't what was selected.
    func same() -> Bool {
      guard let now = TextLines.said(view), now.string == lines.text.string else { return false }
      if view.bounds.size != lines.size, let again = TextLines(view) { lines = again }
      return true
    }
  }

  /// `id` and `text`: what is selected now, or neither once nothing is.
  let onWords = EventDispatcher()
  /// `comment` or `more`, about what is selected.
  let onChoice = EventDispatcher()

  var tint = UIColor.tintColor {
    didSet {
      fill.fillColor = tint.withAlphaComponent(0.3).cgColor
      handles.fillColor = tint.cgColor
    }
  }
  /// Something is being written about the selection. It stays until that is done.
  var kept = false {
    didSet {
      guard kept != oldValue else { return }
      if kept {
        hideMenu()
        showBy = CACurrentMediaTime() + 1.5
      } else {
        clear()
      }
    }
  }

  private var message: String?
  private var blocks: [Block] = []
  private var start: Spot?
  private var finish: Spot?

  private let fill = CAShapeLayer()
  private let handles = CAShapeLayer()
  private let holding = UILongPressGestureRecognizer()
  private let dragging = UILongPressGestureRecognizer()
  private let tapping = UITapGestureRecognizer()
  private lazy var menu = UIEditMenuInteraction(delegate: self)
  private let thud = UIImpactFeedbackGenerator(style: .medium)
  private let tick = UISelectionFeedbackGenerator()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    for shape in [fill, handles] {
      shape.zPosition = 1000
      layer.addSublayer(shape)
    }
    // Sooner than React Native's own hold, which opens the message's menu.
    holding.minimumPressDuration = 0.4
    holding.addTarget(self, action: #selector(held))
    dragging.minimumPressDuration = 0
    dragging.addTarget(self, action: #selector(dragged))
    tapping.addTarget(self, action: #selector(tapped))
    for gesture in [holding, dragging, tapping] {
      gesture.delegate = self
      addGestureRecognizer(gesture)
    }
    addInteraction(menu)
    // Writing somewhere else puts the selection away.
    for name in [UITextField.textDidBeginEditingNotification, UITextView.textDidBeginEditingNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(wrote), name: name, object: nil)
    }
  }

  @objc private func wrote() {
    if !kept { clear() }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { clear() }
  }

  // Where things are. The list is upside down and moves, so nothing is remembered.

  private func id(_ view: UIView) -> String? {
    view.responds(to: NSSelectorFromString("nativeId")) ? view.value(forKey: "nativeId") as? String : nil
  }

  /// How much of the top the keyboard has moved out of sight.
  private var lost: CGFloat {
    var parent = superview
    while let view = parent, !(view is KeyboardRoom) { parent = view.superview }
    guard let parent else { return 0 }
    return max(0, parent.convert(parent.bounds, to: self).minY)
  }

  /// What of `view` its scrolling parents leave in sight.
  private func sight(of view: UIView) -> CGRect {
    var seen = bounds
    seen.origin.y += lost
    seen.size.height -= lost
    var parent = view.superview
    while let here = parent, here !== self {
      if here is UIScrollView { seen = seen.intersection(here.convert(here.bounds, to: self)) }
      parent = here.superview
    }
    return parent == nil ? .null : seen
  }

  private func texts(_ view: UIView) -> [UIView] {
    id(view) == "words" ? [view] : view.subviews.flatMap(texts)
  }

  private func find(_ view: UIView, _ wanted: String) -> UIView? {
    if id(view) == wanted { return view }
    for child in view.subviews {
      if let found = find(child, wanted) { return found }
    }
    return nil
  }

  /// The selectable text under a point, and the message it is in.
  private func textAt(_ point: CGPoint) -> (text: UIView, body: UIView, id: String)? {
    guard var view = hitTest(point, with: nil), view !== self else { return nil }
    // What was hit can be around the text, or a part of it.
    if let inside = texts(view).first(where: { $0.convert($0.bounds, to: self).contains(point) }) { view = inside }
    var text: UIView?
    var parent: UIView? = view
    while let here = parent, here !== self {
      if let name = id(here) {
        if name == "words" { text = here }
        if name.hasPrefix("words:"), let text { return (text, here, String(name.dropFirst(6))) }
      }
      parent = here.superview
    }
    return nil
  }

  /// The place nearest a point in the selected message, or the letter there.
  private func spotAt(_ point: CGPoint, letter: Bool = false) -> Spot? {
    var best: Spot?
    var nearest = CGFloat.greatestFiniteMagnitude
    for (index, block) in blocks.enumerated() where block.view.isDescendant(of: self) {
      let box = block.view.convert(block.view.bounds, to: self)
      let down = max(0, box.minY - point.y, point.y - box.maxY)
      let across = max(0, box.minX - point.x, point.x - box.maxX)
      // Beside a line is nearer than above it, so only a row's cells compare sideways.
      let distance = down * 1000 + across
      if distance >= nearest { continue }
      nearest = distance
      best = Spot(block: index, at: block.lines.offset(convert(point, to: block.view), letter: letter))
    }
    return best
  }

  /// The edge of the line where the selection starts or ends.
  private func edge(_ spot: Spot, ends: Bool) -> CGRect? {
    guard blocks.indices.contains(spot.block) else { return nil }
    let block = blocks[spot.block]
    guard block.view.isDescendant(of: self) else { return nil }
    return block.view.convert(block.lines.edge(spot.at, ends: ends), to: self)
  }

  private func seen(_ spot: Spot, _ edge: CGRect, ends: Bool) -> Bool {
    let box = sight(of: blocks[spot.block].view).insetBy(dx: -1, dy: -1)
    return box.contains(CGPoint(x: edge.midX, y: ends ? edge.maxY : edge.minY))
  }

  // What is selected.

  private func choose(_ a: Spot, _ b: Spot) {
    start = min(a, b)
    finish = max(a, b)
    draw()
  }

  private func chooseIn(_ body: UIView, _ id: String) {
    message = id
    blocks = texts(body).compactMap(Block.init)
  }

  /// The word at a place, or what stands there if it isn't one.
  private func wordAt(_ spot: Spot) -> (Spot, Spot)? {
    let text = blocks[spot.block].lines.text.string as NSString
    let blank = { (at: Int) in
      UnicodeScalar(text.character(at: at)).map(CharacterSet.whitespacesAndNewlines.contains) ?? false
    }
    var at = min(max(spot.at, 0), text.length - 1)
    while at > 0, blank(at) { at -= 1 }
    while at < text.length - 1, blank(at) { at += 1 }
    if blank(at) { return nil }
    let words = CFStringTokenizerCreate(nil, text, CFRange(location: 0, length: text.length), kCFStringTokenizerUnitWordBoundary, nil)
    CFStringTokenizerGoToTokenAtIndex(words, at)
    let word = CFStringTokenizerGetCurrentTokenRange(words)
    let range = word.location == kCFNotFound || word.length == 0
      ? text.rangeOfComposedCharacterSequence(at: at) : NSRange(location: word.location, length: word.length)
    return (Spot(block: spot.block, at: range.location), Spot(block: spot.block, at: NSMaxRange(range)))
  }

  /// From the message's menu, which can't say which words.
  func selectMessage(_ id: String) {
    guard let body = find(self, "words:" + id) else { return }
    chooseIn(body, id)
    all()
  }

  private func all() {
    guard let last = blocks.last else { return drop() }
    choose(Spot(block: 0, at: 0), Spot(block: blocks.count - 1, at: last.length))
    watch()
    tell()
    showMenu()
  }

  var selected: Bool { message != nil }

  func clear() {
    guard message != nil else { return }
    drop()
    onWords(["id": "", "text": ""])
  }

  private func drop() {
    message = nil
    blocks = []
    start = nil
    finish = nil
    firstWord = nil
    drag = nil
    hideLens()
    hideMenu()
    link?.invalidate()
    link = nil
    draw()
  }

  private func tell() { onWords(["id": message ?? "", "text": said()]) }

  /// The words selected, with a line between texts as between paragraphs.
  private func said() -> String {
    guard let a = start, let b = finish else { return "" }
    var out = ""
    var above: CGFloat?
    for index in a.block...b.block {
      let block = blocks[index]
      let from = index == a.block ? a.at : 0, to = index == b.block ? b.at : block.length
      let part = plain(block.lines.text, NSRange(location: from, length: max(0, to - from)))
      if part.isEmpty { continue }
      let top = block.view.convert(CGPoint.zero, to: self).y
      // A table's cells share a row.
      if !out.isEmpty { out += above.map { abs(top - $0) < 1 } == true ? "\t" : "\n\n" }
      out += part
      above = top
    }
    return out
  }

  /// Without what is only there to be looked at: a Doc's icon, and the room around code.
  private func plain(_ text: NSAttributedString, _ range: NSRange) -> String {
    var skip = IndexSet()
    let string = text.string as NSString
    text.enumerateAttribute(.attachment, in: range) { value, part, _ in
      if value != nil { skip.insert(integersIn: part.location..<NSMaxRange(part)) }
    }
    text.enumerateAttribute(.backgroundColor, in: NSRange(location: 0, length: text.length)) { value, part, _ in
      guard value != nil else { return }
      for at in [part.location, NSMaxRange(part) - 1] where string.character(at: at) == 0x202f { skip.insert(at) }
    }
    let kept = (range.location..<NSMaxRange(range)).filter { !skip.contains($0) }.map { string.character(at: $0) }
    return String(decoding: kept, as: UTF16.self).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  // Touch.

  private enum Drag { case start, finish, words }
  private var drag: Drag?
  /// The other end of what is being dragged.
  private var anchor: Spot?
  private var firstWord: (Spot, Spot)?
  private var finger = CGPoint.zero
  /// From the finger to the words it moves, which it would otherwise cover.
  private var lift = CGPoint.zero
  private var lens: AnyObject?

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    let point = touch.location(in: self)
    if gesture === dragging { return handleAt(point) != nil }
    if gesture === tapping {
      guard message != nil, !kept, handleAt(point) == nil else { return false }
      // A tap puts the selection away, and does nothing else.
      DispatchQueue.main.async { [weak self] in self?.quiet() }
    }
    return true
  }

  override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard gesture === holding else { return true }
    // Off the words, the hold is about the message.
    let point = holding.location(in: self)
    guard !kept, let (text, _, _) = textAt(point), let lines = TextLines(text) else { return false }
    return lines.covers(convert(point, to: text), room: 24)
  }

  /// Ends the touch for React Native: no press comes of it.
  private func quiet() {
    var parent = superview
    while let view = parent {
      for gesture in view.gestureRecognizers ?? [] where NSStringFromClass(type(of: gesture)) == "RCTSurfaceTouchHandler" {
        gesture.isEnabled = false
        gesture.isEnabled = true
      }
      parent = view.superview
    }
  }

  private func handleAt(_ point: CGPoint) -> Drag? {
    guard let a = start, let b = finish else { return nil }
    var best: Drag?
    var nearest: CGFloat = 26
    for (which, spot) in [(Drag.start, a), (.finish, b)] {
      let ends = which == .finish
      guard let line = edge(spot, ends: ends), seen(spot, line, ends: ends) else { continue }
      // A finger lands around the knob, or anywhere along the line.
      let down = max(0, line.minY - (ends ? 0 : 10) - point.y, point.y - line.maxY - (ends ? 10 : 0))
      let away = hypot(line.midX - point.x, down)
      if away >= nearest { continue }
      nearest = away
      best = which
      lift = CGPoint(x: line.midX - point.x, y: line.midY - point.y)
    }
    return best
  }

  @objc private func held(_ gesture: UILongPressGestureRecognizer) {
    finger = gesture.location(in: self)
    if gesture.state == .began {
      guard let (_, body, id) = textAt(finger) else { return }
      quiet()
      hideMenu()
      chooseIn(body, id)
      guard let word = spotAt(finger, letter: true).flatMap(wordAt) else { return clear() }
      thud.impactOccurred()
      firstWord = word
      lift = .zero
      drag = .words
      choose(word.0, word.1)
      watch()
    } else {
      follow(gesture)
    }
  }

  @objc private func dragged(_ gesture: UILongPressGestureRecognizer) {
    finger = gesture.location(in: self)
    if gesture.state == .began {
      quiet()
      hideMenu()
      drag = handleAt(finger)
      anchor = drag == .start ? finish : start
      tick.prepare()
    } else {
      follow(gesture)
    }
  }

  @objc private func tapped() {
    if !kept { clear() }
  }

  private func follow(_ gesture: UIGestureRecognizer) {
    guard drag != nil else { return }
    switch gesture.state {
    case .changed: pull()
    case .ended, .cancelled, .failed:
      drag = nil
      hideLens()
      tell()
      showMenu()
    default: break
    }
  }

  /// Moves the end being dragged to the finger.
  private func pull() {
    guard let drag, let spot = spotAt(CGPoint(x: finger.x + lift.x, y: finger.y + lift.y), letter: drag == .words) else { return }
    let before = (start, finish)
    var end = false
    if drag == .words {
      // Before the finger is lifted it takes whole words, from the first one held.
      guard let first = firstWord, let word = wordAt(spot) else { return }
      choose(min(first.0, word.0), max(first.1, word.1))
      end = spot >= first.1
    } else if let anchor {
      if spot != anchor { choose(spot, anchor) }
      end = spot > anchor
    }
    if before.0 != start || before.1 != finish {
      tick.selectionChanged()
      tick.prepare()
    }
    if let line = edge(spot, ends: end) { showLens(line) }
  }

  private func showLens(_ line: CGRect) {
    guard #available(iOS 17, *) else { return }
    let at = CGPoint(x: line.midX, y: line.midY)
    if lens == nil { lens = UITextLoupeSession.begin(at: at, fromSelectionWidgetView: nil, in: self) }
    (lens as? UITextLoupeSession)?.move(to: at, withCaretRect: line, trackingCaret: false)
  }

  private func hideLens() {
    if #available(iOS 17, *) { (lens as? UITextLoupeSession)?.invalidate() }
    lens = nil
  }

  /// Near the top or bottom, the thread moves along under the finger.
  private func creep() {
    guard drag != nil, let last = blocks.last else { return }
    let edge: CGFloat = 56, head = lost
    let past = finger.y < head + edge ? finger.y - head - edge : finger.y > bounds.height - edge ? finger.y - bounds.height + edge : 0
    guard past != 0 else { return }
    // Not past the end of the message, which is as far as it can go.
    let limit = past < 0 ? Spot(block: 0, at: 0) : Spot(block: blocks.count - 1, at: last.length)
    guard let end = self.edge(limit, ends: past > 0) else { return }
    if past < 0 ? end.minY > head + 8 : end.maxY < bounds.height - 32 { return }
    if scroll(min(max(past / edge, -1.5), 1.5) * 9) { pull() }
  }

  private func scroll(_ down: CGFloat) -> Bool {
    var parent = blocks.first?.view.superview
    while let view = parent, view !== self {
      if let list = view as? UIScrollView, list.contentSize.height + list.adjustedContentInset.bottom > list.bounds.height + 1 {
        let zero = list.convert(CGPoint.zero, to: self).y, one = list.convert(CGPoint(x: 0, y: 1), to: self).y
        let before = list.contentOffset.y
        let least = -list.adjustedContentInset.top
        let most = max(least, list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height)
        list.contentOffset.y = min(max(before + (one < zero ? -down : down), least), most)
        return list.contentOffset.y != before
      }
      parent = view.superview
    }
    return false
  }

  // The system's own bar over a selection.

  /// The bar is owed once things are still.
  private var owed = false
  private var bar: UIEditMenuConfiguration?

  private func showMenu() {
    guard !kept, drag == nil, message != nil else { return }
    owed = false
    let box = extent()
    guard !box.isNull else { return owed = true }
    let shown = UIEditMenuConfiguration(identifier: nil, sourcePoint: CGPoint(x: box.midX, y: box.minY))
    bar = shown
    menu.presentEditMenu(with: shown)
  }

  /// iOS puts the bar away at any touch beside it, also one that leaves the words selected.
  func editMenuInteraction(_: UIEditMenuInteraction, willDismissMenuFor gone: UIEditMenuConfiguration, animator _: UIEditMenuInteractionAnimating) {
    guard gone === bar else { return }
    bar = nil
    owed = true
    stirred = CACurrentMediaTime()
  }

  private func hideMenu() {
    owed = false
    bar = nil
    menu.dismissMenu()
  }

  func editMenuInteraction(_: UIEditMenuInteraction, menuFor _: UIEditMenuConfiguration, suggestedActions _: [UIMenuElement]) -> UIMenu? {
    UIMenu(children: [
      UIAction(title: "Comment") { [weak self] _ in self?.pick("comment") },
      UIAction(title: "Copy") { [weak self] _ in
        UIPasteboard.general.string = self?.said()
        self?.clear()
      },
      UIAction(title: "More") { [weak self] _ in
        self?.pick("more")
        self?.clear()
      },
      UIAction(title: "Select All") { [weak self] _ in
        // The bar goes away once something in it is chosen.
        DispatchQueue.main.async { self?.all() }
      },
    ])
  }

  private func pick(_ choice: String) {
    hideMenu()
    onChoice(["choice": choice, "id": message ?? "", "text": said()])
  }

  func editMenuInteraction(_: UIEditMenuInteraction, targetRectFor _: UIEditMenuConfiguration) -> CGRect {
    let box = extent()
    return box.isNull ? .zero : box
  }

  /// The part of the selection in sight, with room for its handles.
  private func extent() -> CGRect {
    guard let a = start.flatMap({ edge($0, ends: false) }), let b = finish.flatMap({ edge($0, ends: true) }) else { return .null }
    let one = abs(a.minY - b.minY) < 1
    let box = CGRect(x: one ? a.minX : 0, y: a.minY - 10, width: one ? max(1, b.minX - a.minX) : bounds.width, height: max(1, b.maxY - a.minY + 20))
    return box.intersection(CGRect(x: 0, y: lost, width: bounds.width, height: bounds.height - lost))
  }

  // Drawn over the messages, and again whenever they move under it.

  private var link: CADisplayLink?
  private var drawn: [CGRect] = []
  private var stirred: CFTimeInterval = 0
  private var frames = 0

  private func watch() {
    guard link == nil else { return }
    let link = CADisplayLink(target: Ticks { [weak self] in self?.look() }, selector: #selector(Ticks.tick))
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  private func look() {
    guard message != nil else { return }
    frames += 1
    // A message can change while some of it is selected.
    if frames % 12 == 0, blocks.contains(where: { !$0.view.isDescendant(of: self) || !$0.same() }) { return clear() }
    // A sheet opened over the words is over their bar too. It comes back after.
    if window?.rootViewController?.presentedViewController != nil {
      if bar != nil { hideMenu() }
      owed = true
      stirred = CACurrentMediaTime()
      return
    }
    creep()
    show()
    let now = [start.flatMap { edge($0, ends: false) } ?? .null, finish.flatMap { edge($0, ends: true) } ?? .null,
               CGRect(x: 0, y: lost, width: 0, height: bounds.height)]
    if now != drawn {
      let moved = !drawn.isEmpty
      drawn = now
      draw()
      guard moved, drag == nil else { return }
      stirred = CACurrentMediaTime()
      // It would stay where the words were.
      if !kept, !owed {
        hideMenu()
        owed = true
      }
    } else if owed, CACurrentMediaTime() - stirred > 0.25 {
      showMenu()
    }
  }

  private func draw() {
    let path = CGMutablePath(), ends = CGMutablePath()
    if let a = start, let b = finish {
      for index in a.block...b.block where blocks[index].view.isDescendant(of: self) {
        let block = blocks[index]
        let from = index == a.block ? a.at : 0, to = index == b.block ? b.at : block.length
        if to <= from { continue }
        let seen = sight(of: block.view)
        for box in block.lines.fill(NSRange(location: from, length: to - from)) {
          let part = block.view.convert(box, to: self).intersection(seen)
          if !part.isEmpty { path.addRect(part) }
        }
      }
      for (spot, last) in [(a, false), (b, true)] {
        guard let line = edge(spot, ends: last), seen(spot, line, ends: last) else { continue }
        ends.addRect(CGRect(x: line.midX - 1, y: line.minY, width: 2, height: line.height))
        ends.addEllipse(in: CGRect(x: line.midX - 5.5, y: last ? line.maxY - 1 : line.minY - 10, width: 11, height: 11))
      }
    } else {
      drawn = []
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fill.path = path
    handles.path = ends
    CATransaction.commit()
  }

  private var showBy: CFTimeInterval = 0
  private var covered: CGFloat = 0

  /// Keeps what a comment is about in sight as the keyboard opens for it, however late that is.
  private func show() {
    let now = CACurrentMediaTime(), head = lost
    if head > covered, kept { showBy = now + 0.5 }
    covered = head
    guard showBy >= now, let end = finish.flatMap({ edge($0, ends: true) }) else { return }
    if end.minY - 12 < head { _ = scroll(end.minY - 12 - head) } else if end.maxY + 28 > bounds.height { _ = scroll(end.maxY + 28 - bounds.height) }
  }
}
