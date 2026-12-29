import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// Around something people write in, so they can also paste a picture there or
/// drop one. Words go on into the text, where the names and Docs someone put in
/// stand out.
final class PasteArea: ExpoView, UITextPasteDelegate {
  let onFiles = EventDispatcher()
  /// What stands out, as it is written, and the mark behind each.
  var words: [String] = [] { didSet { setNeedsLayout() } }
  var marks: [Mark] = [] { didSet { setNeedsLayout() } }
  private let backdrop = Backdrop()
  private let clip = CALayer()
  private weak var field: UITextView?
  private var scrolling: NSKeyValueObservation?
  private var coming: [Coming] = []

  private struct Coming { let provider: NSItemProvider; let type: UTType }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clip.masksToBounds = true
    clip.zPosition = -1
    clip.addSublayer(backdrop.layer)
    layer.insertSublayer(clip, at: 0)
    NotificationCenter.default.addObserver(self, selector: #selector(typed), name: UITextView.textDidChangeNotification, object: nil)
  }

  @objc private func typed(_ note: Notification) {
    if note.object as? UITextView === field { setNeedsLayout() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let now = find(self)
    if now !== field {
      field = now
      scrolling = now?.observe(\.contentOffset) { [weak self] _, _ in self?.mark() }
      now?.pasteDelegate = self
      now?.pasteConfiguration = UIPasteConfiguration(
        acceptableTypeIdentifiers: [UTType.text, .url, .image, .movie].map(\.identifier))
    }
    // React Native can set the text without saying so.
    DispatchQueue.main.async { [weak self] in self?.mark() }
  }

  private func find(_ view: UIView) -> UITextView? {
    for child in view.subviews {
      if let found = child as? UITextView ?? find(child) { return found }
    }
    return nil
  }

  private func mark() {
    guard let field else { return backdrop.draw([]) }
    // A long message scrolls inside its box.
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    clip.frame = field.convert(field.bounds, to: self)
    CATransaction.commit()
    let text = field.text as NSString
    var drawn: [(path: CGPath, fill: CGColor)] = []
    for (word, mark) in zip(words, marks) where !word.isEmpty {
      var from = 0
      while from < text.length {
        let range = text.range(of: word, range: NSRange(location: from, length: text.length - from))
        if range.location == NSNotFound { break }
        from = NSMaxRange(range)
        let parts = lines(field, range)
        if !parts.isEmpty { drawn.append((mark.path(parts), mark.fill)) }
      }
    }
    backdrop.draw(drawn)
  }

  private func lines(_ field: UITextView, _ range: NSRange) -> [(box: CGRect, baseline: CGFloat)] {
    guard let start = field.position(from: field.beginningOfDocument, offset: range.location),
          let end = field.position(from: start, offset: range.length),
          let span = field.textRange(from: start, to: end), let font = field.font else { return [] }
    var boxes = field.selectionRects(for: span).map(\.rect).filter { $0.width > 0 }
    // Of a line that wraps they reach the edge, past where its letters end.
    if boxes.count > 1 {
      let letters = (range.location..<NSMaxRange(range)).compactMap { at -> CGRect? in
        guard let from = field.position(from: field.beginningOfDocument, offset: at),
              let to = field.position(from: from, offset: 1), let one = field.textRange(from: from, to: to) else { return nil }
        return field.firstRect(for: one)
      }
      for at in boxes.indices.dropLast() {
        let here = boxes[at]
        let right = letters.filter { $0.midY > here.minY && $0.midY < here.maxY }.map(\.maxX).max() ?? here.maxX
        boxes[at].size.width = min(here.maxX, right) - here.minX
      }
    }
    return boxes.map { box in
      let here = box.offsetBy(dx: -field.contentOffset.x, dy: -field.contentOffset.y)
      return (box: here, baseline: here.minY + (here.height - font.lineHeight) / 2 + font.ascender)
    }
  }

  // Pasting.

  func textPasteConfigurationSupporting(_ support: UITextPasteConfigurationSupporting, transform item: UITextPasteItem) {
    guard let file = Self.file(item.itemProvider) else { return item.setDefaultResult() }
    item.setNoResult()
    // Every picture of one paste is asked about in turn, and told of together.
    if coming.isEmpty { DispatchQueue.main.async { [weak self] in self?.take() } }
    coming.append(file)
  }

  /// What comes as a file. Copied text can come with a picture of itself, and is still text.
  private static func file(_ provider: NSItemProvider) -> Coming? {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    guard let file = types.first(where: { $0.conforms(to: .image) || $0.conforms(to: .movie) }),
          !types.contains(where: { $0.conforms(to: .text) && !$0.conforms(to: .svg) }) else { return nil }
    return Coming(provider: provider, type: file)
  }

  // Someone who copied only pictures is not offered Paste by the text itself. iOS
  // then asks what is around it.

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    guard action == #selector(paste(_:)) else { return super.canPerformAction(action, withSender: sender) }
    return UIPasteboard.general.itemProviders.contains { Self.file($0) != nil }
  }

  override func paste(_ sender: Any?) {
    coming = UIPasteboard.general.itemProviders.compactMap(Self.file)
    take()
  }

  private func take() {
    let all = coming
    coming = []
    var kept: [Int: [String: Any]] = [:]
    let group = DispatchGroup()
    for (index, one) in all.enumerated() {
      group.enter()
      one.provider.loadFileRepresentation(forTypeIdentifier: one.type.identifier) { url, _ in
        // It is only there until this returns.
        let file = url.flatMap { try? Self.copy($0, one) }
        DispatchQueue.main.async {
          kept[index] = file
          group.leave()
        }
      }
    }
    group.notify(queue: .main) { [weak self] in
      self?.onFiles([
        "files": kept.sorted { $0.key < $1.key }.map(\.value),
        "missed": all.count - kept.count,
      ])
    }
  }

  private static func copy(_ url: URL, _ from: Coming) throws -> [String: Any] {
    let image = from.type.conforms(to: .image)
    var name = from.provider.suggestedName ?? (image ? "Picture" : "File")
    name = (name as NSString).lastPathComponent
    if (name as NSString).pathExtension.isEmpty, let ending = from.type.preferredFilenameExtension { name += "." + ending }
    let files = FileManager.default
    let folder = try files.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("pasted/" + UUID().uuidString, isDirectory: true)
    try files.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appendingPathComponent(name)
    try files.copyItem(at: url, to: file)
    return ["uri": file.absoluteString, "name": name, "image": image]
  }
}
