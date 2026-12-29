import UIKit

/// How React Native laid out a text, which it keeps to itself. This lays the
/// same text out again the same way, to say where each letter is.
final class TextLines {
  let text: NSAttributedString
  let size: CGSize
  private let origin: CGPoint
  private let storage: NSTextStorage
  private let manager = NSLayoutManager()
  private let container: NSTextContainer
  /// How far React Native lifts letters, to stand them in the middle of a tall line.
  private let lift: CGFloat

  /// What a `Text` says, or nothing if this isn't one.
  static func said(_ view: UIView) -> NSAttributedString? {
    guard view.responds(to: NSSelectorFromString("attributedText")), !(view is UITextView) else { return nil }
    return view.value(forKey: "attributedText") as? NSAttributedString
  }

  init?(_ view: UIView) {
    guard let text = Self.said(view), text.length > 0 else { return nil }
    self.text = text
    // A text learns where it draws only as it is laid out, which is after what holds it.
    view.layoutIfNeeded()
    size = view.bounds.size
    // Inside the text's own padding.
    var frame = view.bounds
    if view.responds(to: NSSelectorFromString("contentView")), let inner = view.value(forKey: "contentView") as? UIView,
       inner.responds(to: NSSelectorFromString("drawingFrame")), let box = inner.value(forKey: "drawingFrame") as? CGRect {
      frame = box.offsetBy(dx: inner.frame.minX, dy: inner.frame.minY)
    }
    origin = frame.origin
    storage = NSTextStorage(attributedString: text)
    container = NSTextContainer(size: CGSize(width: frame.width, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    container.lineBreakMode = .byClipping
    manager.usesFontLeading = false
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    var line: CGFloat = 0, font: CGFloat = 0
    // In the fonts it is drawn with: an emoji's is only known here, and is taller.
    storage.enumerateAttributes(in: NSRange(location: 0, length: storage.length)) { said, _, _ in
      line = max(line, (said[.paragraphStyle] as? NSParagraphStyle)?.maximumLineHeight ?? 0)
      font = max(font, (said[.font] as? UIFont)?.lineHeight ?? 0)
    }
    lift = max(0, line - font) / 2
    manager.ensureLayout(for: container)
  }

  /// The place between two letters nearest a point, or the letter there.
  func offset(_ point: CGPoint, letter: Bool) -> Int {
    let inside = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
    if inside.y < 0 { return 0 }
    if inside.y > manager.usedRect(for: container).maxY { return text.length }
    var part: CGFloat = 0
    let at = manager.characterIndex(for: inside, in: container, fractionOfDistanceBetweenInsertionPoints: &part)
    guard at < text.length else { return text.length }
    // An emoji is several letters, and is never cut.
    let whole = (text.string as NSString).rangeOfComposedCharacterSequence(at: at)
    return letter || part < 0.5 ? whole.location : NSMaxRange(whole)
  }

  /// Whether a point is on the words of its line, or just past them.
  func covers(_ point: CGPoint, room: CGFloat) -> Bool {
    let inside = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
    let glyph = manager.glyphIndex(for: inside, in: container)
    return inside.x <= manager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil).maxX + room
  }

  /// The edge of a selection that starts or ends here, as tall as its line.
  func edge(_ at: Int, ends: Bool) -> CGRect {
    let at = min(max(at, 0), text.length)
    var glyph = manager.glyphIndexForCharacter(at: min(at, text.length - 1))
    var row = NSRange()
    var line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &row)
    var x: CGFloat
    if at == text.length || (ends && at > 0 && row.location == glyph) {
      // One that ends where a line wraps ends on that line, not under it.
      glyph = manager.glyphIndexForCharacter(at: at - 1)
      line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
      x = manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).maxX
      x = min(x, manager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil).maxX)
    } else {
      x = line.minX + manager.location(forGlyphAt: glyph).x
    }
    return CGRect(x: origin.x + x, y: origin.y + line.minY, width: 0, height: line.height)
  }

  /// What a selection fills.
  func fill(_ range: NSRange) -> [CGRect] {
    var found: [CGRect] = []
    let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
    manager.enumerateEnclosingRects(forGlyphRange: glyphs, withinSelectedGlyphRange: glyphs, in: container) { box, _ in
      found.append(box.offsetBy(dx: self.origin.x, dy: self.origin.y))
    }
    return found
  }

  /// Each line's part of some letters, with the height their feet stand on.
  func parts(_ range: NSRange) -> [(box: CGRect, baseline: CGFloat)] {
    var found: [(box: CGRect, baseline: CGFloat)] = []
    let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
    manager.enumerateLineFragments(forGlyphRange: glyphs) { line, _, _, row, _ in
      let here = NSIntersectionRange(row, glyphs)
      guard here.length > 0 else { return }
      let box = self.manager.boundingRect(forGlyphRange: here, in: self.container)
      let baseline = line.minY + self.manager.location(forGlyphAt: NSMaxRange(here) - 1).y - self.lift
      found.append((box.offsetBy(dx: self.origin.x, dy: self.origin.y), baseline + self.origin.y))
    }
    return found
  }
}

/// The rounded fill behind inline code, a name or a Doc.
struct Mark {
  let fill: CGColor
  let radius: CGFloat
  /// How far it goes over and under what the letters stand on, and past their sides.
  let above: CGFloat, below: CGFloat, reach: CGFloat

  /// As JavaScript says it.
  init?(_ said: [Double]) {
    guard said.count == 5 else { return nil }
    fill = color(Int(said[0])).cgColor
    (radius, above, below, reach) = (said[1], said[2], said[3], said[4])
  }

  func path(_ parts: [(box: CGRect, baseline: CGFloat)]) -> CGPath {
    let path = UIBezierPath()
    for (index, part) in parts.enumerated() {
      // What wraps is cut at the line's end, as a browser cuts it.
      let first = index == 0, last = index == parts.count - 1
      let left = part.box.minX - (first ? reach : 0), right = part.box.maxX + (last ? reach : 0)
      let box = CGRect(x: left, y: part.baseline - above, width: right - left, height: above + below)
      var corners: UIRectCorner = []
      if first { corners.formUnion([.topLeft, .bottomLeft]) }
      if last { corners.formUnion([.topRight, .bottomRight]) }
      path.append(UIBezierPath(roundedRect: box, byRoundingCorners: corners, cornerRadii: CGSize(width: radius, height: radius)))
    }
    return path.cgPath
  }
}

func color(_ argb: Int) -> UIColor {
  let part = { (shift: Int) in CGFloat((argb >> shift) & 0xff) / 255 }
  return UIColor(red: part(16), green: part(8), blue: part(0), alpha: part(24))
}

/// Shapes behind what a view holds, drawn again only where they changed.
final class Backdrop {
  let layer = CALayer()
  private var shapes: [CAShapeLayer] = []

  func draw(_ marks: [(path: CGPath, fill: CGColor)]) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    while shapes.count > marks.count { shapes.removeLast().removeFromSuperlayer() }
    while shapes.count < marks.count {
      let shape = CAShapeLayer()
      layer.addSublayer(shape)
      shapes.append(shape)
    }
    for (shape, mark) in zip(shapes, marks) {
      shape.path = mark.path
      shape.fillColor = mark.fill
    }
    CATransaction.commit()
  }
}
