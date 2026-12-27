import CryptoKit
import PDFKit

private func document(_ uri: String) throws -> (URL, PDFDocument) {
  guard let url = URL(string: uri), url.isFileURL, let pdf = PDFDocument(url: url), !pdf.isLocked
  else { throw URLError(.cannotOpenFile) }
  return (url, pdf)
}

private func size(_ page: PDFPage) -> CGSize {
  let box = page.bounds(for: .cropBox).size
  return page.rotation % 180 == 0 ? box : CGSize(width: box.height, height: box.width)
}

/// Each page's width for a height of one.
func pdfPages(_ uri: String) throws -> [Double] {
  let (_, pdf) = try document(uri)
  return (0..<pdf.pageCount).map { index in
    guard let page = pdf.page(at: index) else { return 1 }
    let shape = size(page)
    return shape.height > 0 ? shape.width / shape.height : 1
  }
}

/// Draws a page as a picture and says where it is.
func pdfPage(_ uri: String, _ index: Int, _ width: Int) throws -> String {
  let (url, pdf) = try document(uri)
  guard let page = pdf.page(at: index) else { throw URLError(.cannotOpenFile) }
  let files = FileManager.default
  let stamp = try url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
  let key = SHA256.hash(data: Data("\(url.path):\(stamp?.timeIntervalSince1970 ?? 0)".utf8)).prefix(16)
    .map { String(format: "%02x", $0) }.joined()
  let folder = try files.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    .appendingPathComponent("thread-files/pages/\(key)", isDirectory: true)
  let target = folder.appendingPathComponent("\(index)-\(width).png")
  if !files.fileExists(atPath: target.path) {
    try files.createDirectory(at: folder, withIntermediateDirectories: true)
    let shape = size(page)
    let picture = page.thumbnail(
      of: CGSize(width: CGFloat(width), height: CGFloat(width) * shape.height / max(shape.width, 1)),
      for: .cropBox)
    guard let data = picture.pngData() else { throw URLError(.cannotDecodeContentData) }
    try data.write(to: target, options: .atomic)
  }
  return target.absoluteString
}
