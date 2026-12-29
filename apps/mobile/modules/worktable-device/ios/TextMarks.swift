import ExpoModulesCore
import UIKit

/// Draws the rounded fill behind inline code, names and Docs in the text it
/// holds, which iOS otherwise fills as a plain rectangle. The text says where
/// with a background no one can see: its alpha is the mark's number.
final class TextMarks: ExpoView {
  var marks: [Mark] = [] { didSet { setNeedsLayout() } }
  private let backdrop = Backdrop()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backdrop.layer.zPosition = -1
    layer.insertSublayer(backdrop.layer, at: 0)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    var drawn: [(path: CGPath, fill: CGColor)] = []
    for view in subviews {
      guard let lines = TextLines(view) else { continue }
      lines.text.enumerateAttribute(.backgroundColor, in: NSRange(location: 0, length: lines.text.length)) { value, range, _ in
        guard let fill = value as? UIColor else { return }
        let number = Int((fill.cgColor.alpha * 255).rounded()) - 1
        guard marks.indices.contains(number) else { return }
        // A Doc's icon is in the mark too, though iOS gives it no background.
        let icon = range.location > 0 && lines.text.attribute(.attachment, at: range.location - 1, effectiveRange: nil) != nil
        let whole = icon ? NSRange(location: range.location - 1, length: range.length + 1) : range
        var move = CGAffineTransform(translationX: view.frame.minX, y: view.frame.minY)
        let path = marks[number].path(lines.parts(whole))
        drawn.append((path.copy(using: &move) ?? path, marks[number].fill))
      }
    }
    backdrop.draw(drawn)
  }
}
