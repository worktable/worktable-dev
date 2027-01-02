import CryptoKit
import ExpoModulesCore
import Foundation
import WebKit

private let jsonLimit = 16 * 1024 * 1024
private let fileLimit = 64 * 1024 * 1024

// Requests the app may make, the same list as Android's. Session cookies stay
// in native code, so what JavaScript can ask for is spelled out here.
private enum Routes {
  static let space = "spaces/[a-zA-Z0-9_-]+"
  static let threads = "(?:\(space)/)?threads"
  static let thread = "\(threads)/thr_[a-zA-Z0-9_-]+"
  static let message = "\(thread)/messages/msg_[a-zA-Z0-9_-]+"
  static let attachment = "att_[a-f0-9]{32}"
  static let collection = "\(space)/records/[a-zA-Z0-9_-]+"
  static let doc = "\(space)/docs/[a-zA-Z0-9_%.~!*'()-]+(?:/[a-zA-Z0-9_%.~!*'()-]+)*"
  static let allowed = [
    "GET": "workspace|spaces|home|pending(?:/history)?|search|recent|activity(?:/agents)?|library/proposals/ptc_[a-zA-Z0-9_-]+|\(space)(?:/(?:documents(?:/(?:reference|uses))?|records|visitor-comments))?|\(doc)|\(threads)(?:/participants)?|\(thread)(?:/shared)?|\(message)",
    "POST": "spaces|\(threads)|\(thread)/messages|\(message)/(?:answer|reactions|retry|withdraw)|\(thread)/files/\(attachment)/save|pending/done|library/proposals|agent-connections/agt_[a-zA-Z0-9_-]+/approve|\(space)/visitor-comments/vc_[a-zA-Z0-9_-]+/(?:done|replies)|\(space)/(?:docs|archive|restore|widgets|records|documents(?:/(?:reference|lifetime|(?:move|archive|restore|delete)(?:-folder)?))?|annotations/[a-zA-Z0-9_-]+/replies)|\(doc)/title|\(collection)/query",
    "PUT": "\(thread)/(?:place|lifetime)|\(message)/assignment|home/pins|profile/navigation|\(space)(?:/(?:pins|doc-order))?",
    "PATCH": "\(thread)|shares/links/lnk_[a-zA-Z0-9_-]+",
    "DELETE": "\(threads)/uploads/\(attachment)|\(space)|agent-connections/agt_[a-zA-Z0-9_-]+",
  ]
  static let uploads = "\(threads)/uploads|\(space)/documents/file"

  static func matches(_ route: String, _ pattern: String) -> Bool {
    let path = String(route.prefix { $0 != "?" })
    return path.range(of: "\\.\\.|\\\\|%2e|%2f|%5c", options: [.regularExpression, .caseInsensitive]) == nil
      && path.range(of: "\\A(?:\(pattern))\\z", options: .regularExpression) != nil
  }
}

// Trying a refused address or file again can't help, so each says which it is.
private let refusedRoute = Exception(
  name: "RefusedRoute", description: "The app doesn't make this request", code: "ERR_ROUTE")
private let refusedFile = Exception(
  name: "RefusedFile", description: "This file can't be sent", code: "ERR_FILE")

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

enum WorktableRequests {
  // One session keeps connections open between screens. The web view's cookie
  // store is the only place a sign-in lives, so cookies are set per request.
  private static let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 20
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.httpMaximumConnectionsPerHost = 8
    return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
  }()

  static func request(_ origin: String, _ path: String, scheme: String = "https") async throws -> URLRequest {
    guard let root = URL(string: origin), root.scheme == "https", let host = root.host,
          root.user == nil, root.password == nil, root.path.isEmpty,
          root.query == nil, root.fragment == nil,
          let url = URL(string: scheme + origin.dropFirst(5) + path) else { throw URLError(.badURL) }
    var request = URLRequest(url: url)
    request.setValue(origin, forHTTPHeaderField: "Origin")
    let cookies = try await signIn().filter {
      ($0.domain == host || ($0.domain.hasPrefix(".") && ("." + host).hasSuffix($0.domain)))
        && url.path.hasPrefix($0.path)
    }
    for (name, value) in HTTPCookie.requestHeaderFields(with: cookies) {
      request.setValue(value, forHTTPHeaderField: name)
    }
    return request
  }

  static func socket(_ origin: String, _ member: String) async throws -> URLSessionWebSocketTask {
    let name = member.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    let path = "/ws?scope=threads" + (name.isEmpty ? "" : "&memberId=" + name)
    return session.webSocketTask(with: try await request(origin, path, scheme: "wss"))
  }

  static func call(_ origin: String, _ route: String, _ method: String,
                   _ payload: String, _ epoch: String) async throws -> [String: Any] {
    let login = method == "POST" && route == "login"
    guard login || Routes.matches(route, Routes.allowed[method] ?? "(?!)") else { throw refusedRoute }
    var request = try await request(origin, login ? "/auth/login" : "/api/" + route)
    request.httpMethod = method
    if !login && !epoch.isEmpty { request.setValue(epoch, forHTTPHeaderField: "X-Worktable-Content-Epoch") }
    if method != "GET" && method != "DELETE" {
      request.httpBody = Data(payload.utf8)
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (body, response) = try await session.data(for: request)
    return try await json(body, response)
  }

  /** Send one of the app's own files without copying it through JavaScript. */
  static func upload(_ origin: String, _ route: String, _ uri: String, _ epoch: String) async throws -> [String: Any] {
    guard Routes.matches(route, Routes.uploads) else { throw refusedRoute }
    guard let file = URL(string: uri), file.isFileURL,
          file.standardizedFileURL.resolvingSymlinksInPath().path
            .hasPrefix(URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().path + "/"),
          let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= fileLimit
    else { throw refusedFile }
    var request = try await request(origin, "/api/" + route)
    request.httpMethod = "PUT"
    // A photo on a slow connection can take minutes. Idle time still ends it.
    request.timeoutInterval = 60
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    if !epoch.isEmpty { request.setValue(epoch, forHTTPHeaderField: "X-Worktable-Content-Epoch") }
    let (body, response) = try await session.upload(for: request, fromFile: file)
    return try await json(body, response)
  }

  /** Read a file into the app's cache, once for an attachment. */
  static func download(_ origin: String, _ route: String, _ name: String) async throws -> [String: Any] {
    let kept = Routes.matches(route, "\(Routes.thread)/files/\(Routes.attachment)")
    guard kept || Routes.matches(route, "\(Routes.space)/documents/file") else { throw refusedRoute }
    let files = FileManager.default
    let key = SHA256.hash(data: Data("\(origin)/\(route)".utf8)).prefix(16)
      .map { String(format: "%02x", $0) }.joined()
    let clean = name.replacingOccurrences(of: "[^\\p{L}\\p{N}._ -]", with: "_", options: .regularExpression)
      .replacingOccurrences(of: "^[. ]+", with: "", options: .regularExpression)
    let folder = try files.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("thread-files/\(key)", isDirectory: true)
    let target = folder.appendingPathComponent(clean.isEmpty ? "File" : String(clean.suffix(120)))
    if kept && files.fileExists(atPath: target.path) {
      return ["status": 200, "uri": target.absoluteString]
    }
    var request = try await request(origin, "/api/" + route)
    request.timeoutInterval = 60
    let (part, response) = try await session.download(for: request)
    defer { try? files.removeItem(at: part) }
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    guard http.statusCode == 200 else { return ["status": http.statusCode, "uri": ""] }
    guard let size = try part.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= fileLimit
    else { throw URLError(.dataLengthExceedsMaximum) }
    try files.createDirectory(at: folder, withIntermediateDirectories: true)
    if files.fileExists(atPath: target.path) { try files.removeItem(at: target) }
    try files.moveItem(at: part, to: target)
    return ["status": 200, "uri": target.absoluteString]
  }

  private static func json(_ body: Data, _ response: URLResponse) async throws -> [String: Any] {
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    let fine = (200..<300).contains(http.statusCode)
    guard body.count <= jsonLimit else { throw URLError(.dataLengthExceedsMaximum) }
    if fine { await keepSession(http) }
    return ["status": http.statusCode,
            "data": http.mimeType == "application/json" ? String(decoding: body, as: UTF8.self) : ""]
  }

  /** Keep the sign-in the server sent back, which an ordinary read can renew. */
  private static func keepSession(_ response: HTTPURLResponse) async {
    guard let url = response.url, let fields = response.allHeaderFields as? [String: String] else { return }
    for cookie in HTTPCookie.cookies(withResponseHeaderFields: fields, for: url) {
      await keep(cookie)
    }
  }

  // The cookies last seen. The store can leave a read or a write unanswered for
  // good on a busy phone, which would hold up every request after it.
  @MainActor private static var known: [HTTPCookie]?
  // Goes up with each change to them, which a read from before it must not undo.
  @MainActor private static var changes = 0

  @MainActor private static func signIn() async throws -> [HTTPCookie] {
    let before = changes
    await inTime { done in
      jar.getAllCookies { all in
        // An answer that comes too late for this request still helps the next.
        if before == changes { known = all }
        done()
      }
    }
    // Going without them would look signed out.
    guard let known else { throw URLError(.timedOut) }
    return known
  }

  @MainActor private static func keep(_ cookie: HTTPCookie) async {
    changes += 1
    known = (known ?? []).filter {
      $0.name != cookie.name || $0.domain != cookie.domain || $0.path != cookie.path
    } + [cookie]
    await inTime { done in jar.setCookie(cookie) { done() } }
  }

  /** Waits for the store to answer, for three seconds at most. */
  @MainActor private static func inTime(_ ask: (@escaping () -> Void) -> Void) async {
    await withCheckedContinuation { (waiting: CheckedContinuation<Void, Never>) in
      var open = true
      func finish() {
        guard open else { return }
        open = false
        waiting.resume()
      }
      ask { finish() }
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish() }
    }
  }

  @MainActor private static var jar: WKHTTPCookieStore { WKWebsiteDataStore.default().httpCookieStore }

  @MainActor static func forget() async {
    changes += 1
    known = nil
    await WKWebsiteDataStore.default().removeData(
      ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    // A read from while they were being removed may still have seen them.
    changes += 1
    known = nil
  }
}
