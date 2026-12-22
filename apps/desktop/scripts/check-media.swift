// Run only from check-media.mjs against its disposable loopback server.
// Compare the two system decoders with identical pinned URLs and seeks.
import AppKit
import AVFoundation
import AVKit
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.finishLaunching()
let frame = NSRect(x: 0, y: 0, width: 640, height: 400)
let window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
window.center()
window.makeKeyAndOrderFront(nil)
let positions = [0, 150, 2, 130]

func waitFor(_ seconds: Double, _ check: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    repeat {
        if check() { return true }
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    } while Date() < deadline
    return false
}

@MainActor func checkNative(_ url: URL) -> Bool {
    let view = AVPlayerView(frame: frame)
    window.contentView = view
    let player = AVPlayer(url: url)
    player.isMuted = true
    view.player = player
    defer {
        player.pause()
        player.replaceCurrentItem(with: nil)
        view.player = nil
    }
    player.play()
    for target in positions {
        let seconds = Double(target)
        if target != 0 {
            player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600),
                        toleranceBefore: .zero, toleranceAfter: .zero)
        }
        guard waitFor(20, {
            let time = player.currentTime().seconds
            return player.timeControlStatus == .playing && time >= seconds + 0.25 && time < seconds + 8
        }) else {
            print("AVPlayer stalled at", target, player.currentItem?.error?.localizedDescription ?? "")
            return false
        }
        print("AVPlayer advanced at", target)
    }
    return true
}

@MainActor func checkWebView(_ url: URL) -> Bool {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.mediaTypesRequiringUserActionForPlayback = []
    let web = WKWebView(frame: frame, configuration: config)
    window.contentView = web
    // Load a same-origin document before adding a media element. A file URL
    // or a data document would not satisfy the server's resource policy.
    let origin = URL(string: "/api/workspace", relativeTo: url)!.absoluteURL
    web.load(URLRequest(url: origin))
    guard waitFor(15, { !web.isLoading && web.url == origin }) else { return false }
    func evaluate(_ script: String) -> Bool {
        var answer: Bool?
        web.evaluateJavaScript(script) { value, error in
            if let error = error { print(error.localizedDescription) }
            answer = value as? Bool ?? false
        }
        return waitFor(3, { answer != nil }) && answer == true
    }
    let literal = String(decoding: try! JSONEncoder().encode(url.absoluteString), as: UTF8.self)
    guard evaluate("""
        window.clip = document.createElement("video")
        document.body.replaceChildren(clip)
        clip.muted = true
        clip.controls = true
        clip.src = \(literal)
        clip.play()
        true
        """) else { return false }
    defer { _ = evaluate("clip.pause(); clip.removeAttribute('src'); clip.load(); true") }
    for target in positions {
        if target != 0 && !evaluate("clip.currentTime = \(target); true") { return false }
        guard waitFor(20, {
            evaluate("""
                !clip.paused && !clip.seeking && clip.currentTime >= \(target) + .25
                  && clip.currentTime < \(target) + 8
                """)
        }) else {
            print("WKWebView stalled at", target)
            return false
        }
        print("WKWebView advanced at", target)
    }
    return true
}

var passed = true
for (i, input) in CommandLine.arguments.dropFirst().enumerated() {
    guard let url = URL(string: input), url.scheme == "http", url.host == "127.0.0.1",
          url.path == "/api/spaces/movies/documents/file/playback" else { exit(2) }
    window.title = (i < 2 ? "Front index" : "End index") + (i % 2 == 0 ? " direct" : " proxy")
    print(window.title)
    let web = checkWebView(url)
    let native = checkNative(url)
    print("WKWebView", web, "AVPlayer", native)
    passed = passed && web && native
}
exit(passed && CommandLine.arguments.count == 5 ? 0 : 1)
