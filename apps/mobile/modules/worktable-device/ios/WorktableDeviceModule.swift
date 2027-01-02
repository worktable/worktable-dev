import ExpoModulesCore
import Network

// The embedded editor never has a bridge to this module. Session cookies stay native.
public class WorktableDeviceModule: Module {
  private var stream: Task<Void, Never>?
  private var network: NWPathMonitor?
  private var typing: SteadyTyping?

  public func definition() -> ModuleDefinition {
    Name("WorktableDevice")
    Events("change", "network")

    // The system says when a connection returns, which beats waiting out a retry.
    OnCreate {
      let monitor = NWPathMonitor()
      monitor.pathUpdateHandler = { [weak self] path in
        self?.sendEvent("network", ["online": path.status == .satisfied])
      }
      monitor.start(queue: DispatchQueue(label: "dev.worktable.network"))
      self.network = monitor
      self.typing = SteadyTyping()
    }
    OnDestroy {
      self.stream?.cancel()
      self.network?.cancel()
    }

    View(KeyboardRoom.self) { Events("onMove") }
    View(NoBlur.self) {}
    View(SelectWords.self) {
      Events("onWords", "onChoice")
      Prop("tint") { (view: SelectWords, tint: Int) in view.tint = color(tint) }
      Prop("kept") { (view: SelectWords, kept: Bool) in view.kept = kept }
      AsyncFunction("select") { (view: SelectWords, id: String) in view.selectMessage(id) }.runOnQueue(.main)
      AsyncFunction("clear") { (view: SelectWords) in view.clear() }.runOnQueue(.main)
      AsyncFunction("selected") { (view: SelectWords) in view.selected }.runOnQueue(.main)
    }
    View(PasteArea.self) {
      Events("onFiles")
      Prop("words") { (view: PasteArea, words: [String]) in view.words = words }
      Prop("marks") { (view: PasteArea, marks: [[Double]]) in view.marks = marks.compactMap(Mark.init) }
    }
    View(TextMarks.self) {
      Prop("marks") { (view: TextMarks, marks: [[Double]]) in view.marks = marks.compactMap(Mark.init) }
      Prop("text") { (view: TextMarks, _: String) in view.setNeedsLayout() }
    }

    AsyncFunction("nameTabs") { (names: [String]) in
      MainActor.assumeIsolated { nameTabs(names) }
    }.runOnQueue(.main)

    AsyncFunction("prepareLocalNotes") { () throws in
      let files = FileManager.default
      let root = try files.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      var notes = root.appendingPathComponent("notes-v1", isDirectory: true)
      try files.createDirectory(at: notes, withIntermediateDirectories: true,
                                attributes: [.protectionKey: FileProtectionType.complete])
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try notes.setResourceValues(values)
    }

    AsyncFunction("listen") { (origin: String, id: String, member: String) in
      self.stream?.cancel()
      guard !origin.isEmpty else { return }
      self.stream = Task { [weak self] in
        do {
          let socket = try await WorktableRequests.socket(origin, member)
          socket.resume()
          // A connection lost without a word shows up as an unanswered ping.
          let beat = Task {
            while !Task.isCancelled {
              try await Task.sleep(nanoseconds: 30_000_000_000)
              socket.sendPing { if $0 != nil { socket.cancel(with: .goingAway, reason: nil) } }
            }
          }
          defer { beat.cancel() }
          try await withTaskCancellationHandler {
            while !Task.isCancelled {
              if case .string(let text) = try await socket.receive() {
                self?.sendEvent("change", ["id": id, "data": text])
              }
            }
          } onCancel: { socket.cancel(with: .goingAway, reason: nil) }
        } catch {
          if !Task.isCancelled { self?.sendEvent("change", ["id": id, "data": ""]) }
        }
      }
    }

    AsyncFunction("call") { (origin: String, route: String, method: String, payload: String, epoch: String) async throws -> [String: Any] in
      try await WorktableRequests.call(origin, route, method, payload, epoch)
    }
    AsyncFunction("upload") { (origin: String, route: String, uri: String, epoch: String) async throws -> [String: Any] in
      try await WorktableRequests.upload(origin, route, uri, epoch)
    }
    AsyncFunction("download") { (origin: String, route: String, name: String) async throws -> [String: Any] in
      try await WorktableRequests.download(origin, route, name)
    }

    AsyncFunction("pdfPages") { (uri: String) throws -> [Double] in try pdfPages(uri) }
    AsyncFunction("pdfPage") { (uri: String, index: Int, width: Int) throws -> String in
      try pdfPage(uri, index, width)
    }

    AsyncFunction("forget") { () async in
      self.stream?.cancel()
      await WorktableRequests.forget()
    }
  }
}
