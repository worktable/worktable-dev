import UIKit

/// Keeps the cursor where someone writes. iOS drops React Native's own tag from
/// a word as it is typed. React Native then takes the text for changed and sets
/// all of it again, and a letter typed meanwhile lands at the very end.
final class SteadyTyping: NSObject, NSTextStorageDelegate {
  private static let tag = NSAttributedString.Key("EventEmitter")

  override init() {
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(began), name: UITextView.textDidBeginEditingNotification, object: nil)
  }

  @objc private func began(_ note: Notification) {
    (note.object as? UITextView)?.textStorage.delegate = self
  }

  // As part of the edit, since React Native copies the text right after it.
  func textStorage(
    _ text: NSTextStorage, willProcessEditing actions: NSTextStorage.EditActions,
    range: NSRange, changeInLength: Int
  ) {
    guard range.length > 0, range.length < text.length else { return }
    let near = range.location > 0 ? range.location - 1 : NSMaxRange(range)
    guard near < text.length, let value = text.attribute(Self.tag, at: near, effectiveRange: nil) else { return }
    text.enumerateAttribute(Self.tag, in: range) { found, bare, _ in
      if found == nil { text.addAttribute(Self.tag, value: value, range: bare) }
    }
  }
}
