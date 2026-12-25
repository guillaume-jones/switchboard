import AppKit
import Carbon.HIToolbox

enum HotKey: UInt32 {
  case undo = 1, mute, send
}

@MainActor final class Canvas {
  private let folder: URL
  private let deliver: [String]
  private var target: Target
  private let elements: Elements
  private let speech: Speech
  private var microphone: Microphone?

  private let overlay: Panel
  private let caption = Caption()

  private var page: Page
  /// The last screenshot sent of what was then the current page.
  private var shown: CGImage?
  /// How large a change, in points, is too small to send another: about twice the pointer, like a blinking text cursor.
  private nonisolated static let trifle: CGFloat = 40
  /// How many of them a page can have and still be the same, like spinners, a timer and the clock.
  private nonisolated static let trifles = 8
  /// Since when the title differs from the page's.
  private var retitled: Date?
  private var pending: [Mark] = []
  private var drawing: Mark? { didSet { hold() } }
  /// Whether to draw without holding ⌃, until a message is sent.
  private var drawsFreely = false {
    didSet {
      overlay.contentView!.layer!.borderWidth = drawsFreely ? 3 : 0
      arm()
    }
  }
  /// When ⌃ was last pressed by itself.
  private var tapped: TimeInterval?
  private static let doubleTap = 0.4
  private var sentAt = Date.distantPast
  /// How long after a message leaves ⌃↩ is taken as meant for it, a little longer than its bubble takes.
  private static let grace = Caption.slide + 0.6
  /// Whether pressing ⌃ for ⌃↩ already took the screenshot for the message.
  private var isCaptured = false
  /// Whether a pause sends the message.
  private var automatic: Bool { didSet { speech.setAutomatic(automatic) } }
  private var held = false
  private var hearing = false
  /// Words not sent: being said, or that could not be delivered.
  private var words = ""
  private var undelivered = ""
  private var visible = false
  private var armed = false
  private var images = 0
  private let work = DispatchGroup()
  private let deliveries = DispatchQueue(label: "deliveries")
  private var hotKeys: [HotKey: EventHotKeyRef] = [:]
  private var monitors: [Any?] = []
  private let onFinish: @MainActor (_ outcome: String, _ summary: String) -> Void

  init(target: Target, speech: Speech, folder: URL, deliver: [String], onFinish: @escaping @MainActor (String, String) -> Void) {
    (self.target, self.speech, self.folder, self.deliver, self.onFinish) = (target, speech, folder, deliver, onFinish)
    automatic = speech.automatic
    elements = Elements(pid: target.display == nil ? target.pid : nil)
    page = Page(target)
    overlay = Panel(frame: flipped(target.frame))
    elements.open(window: target.frame)
    overlay.ignoresMouseEvents = true
    overlay.contentView!.layer!.borderColor = NSColor.systemBlue.cgColor
    if target.display == nil { overlay.contentView!.layer!.cornerRadius = 12 } else {
      // Over the menu bar and the Dock.
      overlay.level = .statusBar
    }
    // A click brings the overlay to the front of its level.
    caption.level = NSWindow.Level(overlay.level.rawValue + 1)
    overlay.onEvent = { [unowned self] in draw($0) }
    caption.onMute = { [unowned self] in mute() }
    caption.onClose = { onFinish("success", "Stopped") }
    speech.start { [weak self] in self?.heard($0) }

    monitors = [
      NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { [weak self] event in MainActor.assumeIsolated { self?.changed(event) } },
      NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
        MainActor.assumeIsolated { self?.changed(event) }
        return event
      },
      NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .scrollWheel]) { [weak self] event in
        MainActor.assumeIsolated { self?.touched(event) }
      },
      // ⌃C twice is no double tap.
      NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] _ in MainActor.assumeIsolated { self?.tapped = nil } },
    ]
    let activated = NSWorkspace.didActivateApplicationNotification
    NSWorkspace.shared.notificationCenter.addObserver(forName: activated, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.follow() }
    }
    let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.follow() } }
    RunLoop.main.add(timer, forMode: .common)
    follow()
    caption.hint("Talk or press ⌃ to draw. Send with ⌃ + ↩.")
  }

  func close() {
    monitors.compactMap { $0 }.forEach(NSEvent.removeMonitor)
    elements.restore()
  }

  // MARK: The window

  private func follow() {
    guard let now = target.current else {
      if target.display != nil { return onFinish("success", "The screen was disconnected") }
      let exists = !(CGWindowListCopyWindowInfo(.optionIncludingWindow, target.id) as? [Any] ?? []).isEmpty
      if exists { show(false) } else { onFinish("success", "The window was closed") }
      return
    }
    if now.frame != target.frame {
      overlay.setFrame(flipped(now.frame), display: true)
    }
    let changed = now.id != target.id || now.frame.size != target.frame.size
    if now.title != target.title && retitled == nil { retitled = Date() }
    target = now
    // Above the Dock.
    let screen = now.display.flatMap { display in NSScreen.screens.first { $0.displayID == display } }
    caption.place(over: screen?.visibleFrame ?? flipped(now.frame))
    if changed { turnPage() } else if let retitled, Date().timeIntervalSince(retitled) > 1 { checkPage() }
    if changed && now.display != nil { elements.prepare(screen: now.frame) }
    show(now.display != nil || isInFront(now))
    arm()
  }

  private func isInFront(_ now: Target) -> Bool {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == now.pid
    // The app's popups, like the address of a hovered link, are windows too.
    let around = now.frame.insetBy(dx: -20, dy: -20)
    let onTop = Target.onScreen.first {
      $0.id == now.id || $0.pid == now.pid && $0.frame.height > 150 && !around.contains($0.frame)
    }?.id == now.id
    return front && onTop
  }

  private func show(_ show: Bool) {
    guard show != visible, drawing == nil else { return }
    visible = show
    if show { overlay.orderFrontRegardless() } else { overlay.orderOut(nil) }
    caption.show(show)
    update()
  }

  /// Notices ⌃ tapped twice by itself.
  private func changed(_ event: NSEvent) {
    let modifiers = event.modifierFlags.intersection([.control, .shift, .option, .command])
    if modifiers == .control, visible {
      if let tapped, event.timestamp - tapped < Self.doubleTap {
        self.tapped = nil
        toggleDrawing()
      } else {
        tapped = event.timestamp
      }
    } else if !modifiers.isEmpty {
      tapped = nil
    }
    arm()
  }

  private func toggleDrawing() {
    drawsFreely.toggle()
    caption.hint(drawsFreely ? "Draw without holding ⌃" : "Hold ⌃ to draw")
  }

  private func arm() {
    guard drawing == nil else { return }
    let wanted = visible && (drawsFreely || NSEvent.modifierFlags.contains(.control))
    guard wanted != armed else { return }
    armed = wanted
    guard armed else { return overlay.ignoresMouseEvents = true }
    // Tapped twice, once is enough.
    if page.image != nil, pending.contains(where: { $0.page === page }) || Date().timeIntervalSince(page.taken) < 1 {
      return overlay.ignoresMouseEvents = false
    }
    // Tooltips and hover styles can go once the overlay takes the mouse.
    capture(page) { [weak self] in
      if let self, armed { overlay.ignoresMouseEvents = false }
    }
  }

  private func touched(_ event: NSEvent) {
    guard visible, flipped(target.frame).contains(NSEvent.mouseLocation), !event.modifierFlags.contains(.control) else { return }
    if event.type == .scrollWheel && event.scrollingDeltaY == 0 && event.scrollingDeltaX == 0 { return }
    turnPage()
  }

  /// A new title can be a new page, or only show progress. Asked a while after, when the page had time to change.
  private func checkPage() {
    retitled = nil
    guard let image = page.image, pending.contains(where: { $0.page === page }) else { return turnPage() }
    let (page, side) = (page, Int(Self.trifle * CGFloat(image.width) / page.size.width))
    let header = Int(page.header * CGFloat(image.width) / page.size.width)
    Task { @MainActor in
      let now = await target.screenshot()
      let isSame = await Task.detached { now?.isLike(image, within: side, squares: Self.trifles, below: header) ?? true }.value
      if !isSame && page === self.page { turnPage() }
    }
  }

  private func turnPage() {
    retitled = nil
    page = Page(target)
    for mark in pending { fade(mark) }
  }

  private func capture(_ page: Page, then done: @escaping @MainActor () -> Void = {}) {
    work.enter()
    elements.header(of: target.frame) { [work] in
      page.header = $0
      work.leave()
    }
    work.enter()
    Task { @MainActor in
      let image = await target.screenshot()
      if let image, page === self.page || page.image == nil { page.image = image }
      done()
      work.leave()
    }
  }

  // MARK: Drawing

  /// The number of the next mark, from 1 for each message.
  private var next: Int { (pending.map(\.number).max() ?? 0) + 1 }

  private func draw(_ event: NSEvent) -> Bool {
    let point = event.locationInWindow
    switch event.type {
    case .leftMouseDown:
      tapped = nil
      if let mark = pending.last, mark.page === page, Date().timeIntervalSince(mark.ended) < 1,
        mark.box.insetBy(dx: -40, dy: -40).contains(point)
      {
        drawing = mark
      } else {
        // Drawing freely, it can be long since the screenshot was taken.
        if Date().timeIntervalSince(page.taken) > 5, !pending.contains(where: { $0.page === page }) { capture(page) }
        drawing = Mark(number: next, page: page)
        pending.append(drawing!)
        speech.mark(drawing!.number)
        elements.startMark()
      }
      if event.modifierFlags.contains(.shift) { drawing!.boxes.insert(drawing!.strokes.count) }
      drawing!.strokes.append([point])
      redraw(drawing!)
      update()
    case .leftMouseDragged:
      guard let mark = drawing else { return true }
      let last = mark.strokes.count - 1
      if mark.boxes.contains(last) {
        let start = mark.strokes[last][0]
        mark.strokes[last] = [start, CGPoint(x: point.x, y: start.y), point, CGPoint(x: start.x, y: point.y), start]
      } else {
        mark.strokes[last].append(point)
      }
      redraw(mark)
      elements.look(under: strokes(of: mark), in: target.frame)
    case .leftMouseUp:
      guard let mark = drawing else { return true }
      drawing = nil
      mark.ended = Date()
      if mark.page.image == nil { capture(mark.page) }
      identify(mark)
      write(words)
    case .rightMouseDown, .rightMouseUp, .rightMouseDragged: break
    default: return false
    }
    return true
  }

  private func redraw(_ mark: Mark) {
    withoutAnimation {
      if !mark.isShown {
        mark.layers = mark.draw(scale: overlay.backingScaleFactor)
        mark.layers.forEach(overlay.contentView!.layer!.addSublayer)
      } else {
        let path = mark.path
        for case let line as CAShapeLayer in mark.layers[0].sublayers! { line.path = path }
      }
    }
  }

  private func fade(_ mark: Mark) {
    guard mark.isShown, mark.layers[0].animation(forKey: "fade") == nil else { return }
    let animation = CABasicAnimation(keyPath: "opacity")
    (animation.fromValue, animation.toValue, animation.duration) = (1, 0, Caption.slide)
    (animation.fillMode, animation.isRemovedOnCompletion) = (.forwards, false)
    let layers = mark.layers
    for layer in layers { layer.add(animation, forKey: "fade") }
    DispatchQueue.main.asyncAfter(deadline: .now() + Caption.slide) { layers.forEach { $0.removeFromSuperlayer() } }
  }

  /// In global top-left coordinates.
  private func strokes(of mark: Mark) -> [[CGPoint]] {
    let frame = target.frame
    return mark.strokes.map { $0.map { CGPoint(x: frame.minX + $0.x, y: frame.maxY - $0.y) } }
  }

  private func identify(_ mark: Mark) {
    let (frame, isScreen) = (target.frame, target.display != nil)
    work.enter()
    elements.find(under: strokes(of: mark), in: frame) { [work] found in
      mark.under = found.elements.isEmpty ? "empty area" : found.elements.joined(separator: "; ")
      if let container = found.container { mark.under += ", in \(container)" }
      if let url = found.url { if isScreen { mark.under += ", on \(url)" } else { mark.page.url = url } }
      work.leave()
    }
  }

  /// Takes back the last mark not sent, with the words around it, or what was said since if there is none.
  private func undo() {
    guard let mark = pending.popLast() else { return reset() }
    if drawing === mark { drawing = nil }
    mark.hide()
    // All that is being said now came after a mark that could not be delivered.
    speech.undo(undelivered.contains("[\(mark.number)]") ? nil : mark.number)
    undelivered = Speech.takeBack(mark.number, from: undelivered)
  }

  /// Takes back all that was not sent.
  private func reset() {
    drawing = nil
    pending.forEach { $0.hide() }
    (pending, undelivered) = ([], "")
    speech.undo(nil)
  }

  private var hasUnsent: Bool { !pending.isEmpty || !words.isEmpty || !undelivered.isEmpty }

  /// Escape is only taken from other apps while there is something to take back, and ⌥Space and ⌃↩ while the window is in
  /// front. Muting is not on ⌃Space, which switches the keyboard's language.
  private func update() {
    take(.undo, kVK_Escape, when: visible && hasUnsent)
    take(.mute, kVK_Space, optionKey, when: visible)
    take(.send, kVK_Return, controlKey, when: visible)
  }

  /// Takes a key from other apps, or gives it back.
  private func take(_ hotKey: HotKey, _ key: Int, _ modifiers: Int = 0, when wanted: Bool) {
    if wanted && hotKeys[hotKey] == nil {
      var taken: EventHotKeyRef?
      let id = EventHotKeyID(signature: 0x4356_4153, id: hotKey.rawValue)
      RegisterEventHotKey(UInt32(key), UInt32(modifiers), id, GetEventDispatcherTarget(), 0, &taken)
      hotKeys[hotKey] = taken
    } else if !wanted, let taken = hotKeys.removeValue(forKey: hotKey) {
      UnregisterEventHotKey(taken)
    }
  }

  func pressed(_ hotKey: HotKey) {
    tapped = nil
    switch hotKey {
    case .undo: undo()
    case .mute: mute()
    case .send:
      if !hasUnsent && !hearing {
        if Date().timeIntervalSince(sentAt) > Self.grace { toggleAutomatic() }
        return
      }
      finish(captured: !drawsFreely)
    }
  }

  private func toggleAutomatic() {
    automatic.toggle()
    caption.hint(automatic ? "Sends after each pause" : "Sends on ⌃ + ↩")
  }

  private func obey(_ command: Command) {
    switch command {
    case .send: finish()
    case .autosend: toggleAutomatic()
    case .autodraw: toggleDrawing()
    case .undo: undo()
    case .reset: reset()
    case .stop: if !caption.muted { mute() }
    case .start: if caption.muted { mute() }
    case .quit: onFinish("success", "Stopped")
    }
  }

  /// Sends what was said, once its last words are known.
  private func finish(captured: Bool = false) {
    guard drawing == nil else { return }
    isCaptured = captured
    speech.end()
  }

  /// Nothing is sent by itself while drawing or muted.
  private func hold() {
    let hold = drawing != nil || caption.muted
    if hold != held { speech.hold(hold) }
    held = hold
  }

  private func mute() {
    caption.muted.toggle()
    hold()
    update()
  }

  // MARK: Speech

  func openMicrophone() {
    microphone = Microphone(onSound: { [weak self] in self?.hear($0) }, onChange: { [weak self] in self?.caption.warn($0) })
  }

  /// Muted, nothing more is heard but commands; while the window is hidden, only a sentence already begun is, if a pause ends
  /// it. The rest counts as silence, so what was said before still ends.
  private func hear(_ samples: [Float]) {
    let deaf = caption.muted || !visible && !(hearing && automatic)
    let power = samples.reduce(0) { $0 + $1 * $1 } / Float(max(samples.count, 1))
    caption.hear(deaf ? 0 : min(1, max(0, (10 * log10(power + 1e-9) + 50) / 42)))
    speech.hear(deaf ? [Float](repeating: 0, count: samples.count) : samples)
    if caption.muted && visible { speech.overhear(samples) }
  }

  private func heard(_ event: Speech.Event) {
    switch event {
    case .ready: caption.listening = true
    case .hearing(let now): hearing = now
    case .preview(let text): write(text)
    case .undone(let text):
      hearing = false
      caption.countdown(nil)
      write(text)
    case .ending(let seconds): caption.countdown(seconds)
    case .phrase(let text):
      hearing = false
      send(text)
    case .command(let command): obey(command)
    case .failed(let problem): onFinish("failure", problem)
    }
  }

  // MARK: Sending

  private func write(_ text: String) {
    words = text.trimmingCharacters(in: .whitespaces)
    caption.write("\(undelivered) \(words)")
    update()
  }

  private func send(_ spoken: String) {
    defer { isCaptured = false }
    let text = "\(undelivered) \(spoken)".trimmingCharacters(in: .whitespacesAndNewlines)
    // Others were made after it ended.
    let marks = pending.filter { text.contains("[\($0.number)]") }
    guard !text.isEmpty else { return write("") }
    write(spoken)
    sentAt = Date()
    caption.whisk()
    for mark in marks { fade(mark) }
    pending.removeAll { mark in marks.contains { $0 === mark } }
    (words, undelivered) = ("", "")
    drawsFreely = false
    update()
    if !marks.contains(where: { $0.page === page }) && visible {
      if !isCaptured || page.image == nil { capture(page) }
      if page.url == nil && target.display == nil { identifyPage(page) }
    }
    let current = page
    work.notify(queue: .main) { [self] in
      MainActor.assumeIsolated {
        let (message, screenshots) = compose(text, marks, current)
        deliveries.async { [deliver] in
          for (url, image) in screenshots {
            try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: url)
          }
          let error = Canvas.run(deliver, message)
          DispatchQueue.main.async { MainActor.assumeIsolated { self.delivered(text, marks, error) } }
        }
      }
    }
  }

  private func identifyPage(_ page: Page) {
    work.enter()
    elements.find(under: [[CGPoint(x: target.frame.midX, y: target.frame.midY)]], in: target.frame) { [work] found in
      page.url = found.url ?? page.url
      work.leave()
    }
  }

  /// Puts a message back if it could not be delivered.
  private func delivered(_ text: String, _ marks: [Mark], _ error: String?) {
    guard let error else { return }
    shown = nil
    let text = renumber(marks, in: text)
    pending = marks + pending
    undelivered = "\(text) \(undelivered)".trimmingCharacters(in: .whitespaces)
    caption.warn("Not sent: \(error)")
    for mark in marks where mark.page === page { reappear(mark) }
    write(words)
  }

  /// Gives marks new numbers if others drawn since have the same. Returns the text with those.
  private func renumber(_ marks: [Mark], in text: String) -> String {
    let taken = Set(pending.map(\.number))
    guard let last = marks.map(\.number).max(), marks.contains(where: { taken.contains($0.number) }) else { return text }
    var text = text
    for (number, mark) in zip(max(next, last + 1)..., marks) {
      text = text.replacingOccurrences(of: "[\(mark.number)]", with: "[\(number)]")
      mark.number = number
    }
    return text
  }

  private func reappear(_ mark: Mark) {
    let appear = CABasicAnimation(keyPath: "opacity")
    appear.fromValue = mark.isShown ? mark.layers[0].presentation()?.opacity ?? 0 : 0
    appear.duration = 0.3
    mark.hide()
    redraw(mark)
    for layer in mark.layers { layer.add(appear, forKey: "appear") }
  }

  /// The message for the chat, and the screenshots it names with where to save them.
  private func compose(_ text: String, _ marks: [Mark], _ current: Page) -> (String, [(URL, CGImage)]) {
    var lines = [text, ""]
    if !marks.isEmpty {
      // Markdown needs the empty lines.
      lines += ["---", "Drawn on the window:", ""]
      lines += marks.map { "\($0.number). \(Caption.color($0.number).name.capitalized): \($0.under)" }
      lines.append("")
    }

    let isShown = !marks.contains { $0.page === current } && looksAsShown(current)
    // Otherwise many small changes would add up unseen.
    if !isShown { shown = current.image }
    var pages: [Page] = []
    for page in marks.map(\.page) + (isShown ? [] : [current]) where !pages.contains(where: { $0 === page }) { pages.append(page) }

    var screenshots: [(URL, CGImage)] = []
    for page in pages {
      guard let image = page.image else { continue }
      images += 1
      let url = folder.appendingPathComponent("\(images).png")
      let drawn = marks.filter { $0.page === page }
      let which = pages.count > 1 && !drawn.isEmpty ? " with \(drawn.map { "[\($0.number)]" }.joined(separator: " "))" : ""
      lines.append("Screenshot\(which) of \(page.url ?? page.title): \(url.path)")
      screenshots.append((url, crop(drawn.isEmpty ? image : annotate(image, drawn), of: page, with: drawn)))
    }
    return (lines.joined(separator: "\n"), screenshots)
  }

  /// Whether a page differs too little from the last screenshot sent to send another.
  private func looksAsShown(_ page: Page) -> Bool {
    guard let image = page.image, let shown else { return false }
    let scale = CGFloat(image.width) / page.size.width
    return image.isLike(shown, within: Int(Self.trifle * scale), below: Int(page.header * scale))
  }

  /// Without the window's header, unless a mark is about it.
  private func crop(_ image: CGImage, of page: Page, with marks: [Mark]) -> CGImage {
    guard !marks.contains(where: \.isOnHeader) else { return image }
    let top = (page.header * CGFloat(image.width) / page.size.width).rounded(.up)
    return image.cropping(to: CGRect(x: 0, y: top, width: CGFloat(image.width), height: CGFloat(image.height) - top)) ?? image
  }

  private func annotate(_ image: CGImage, _ marks: [Mark]) -> CGImage {
    let context = CGContext(
      data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    let scale = CGFloat(image.width) / marks[0].page.size.width
    context.scaleBy(x: scale, y: scale)
    let layers = marks.map { $0.draw(scale: scale, below: marks.contains(where: \.isOnHeader) ? 0 : $0.page.header) }
    for layer in layers.map({ $0[0] }) + layers.map({ $0[1] }) { layer.render(in: context) }
    return context.makeImage()!
  }

  /// Runs the delivery command with the message on its input. Returns what went wrong, if anything.
  nonisolated private static func run(_ command: [String], _ message: String) -> String? {
    let (process, input, output) = (Process(), Pipe(), Pipe())
    process.executableURL = URL(fileURLWithPath: command[0])
    process.arguments = Array(command.dropFirst())
    (process.standardInput, process.standardOutput) = (input, output)
    do {
      try process.run()
      try input.fileHandleForWriting.write(contentsOf: Data(message.utf8))
      try input.fileHandleForWriting.close()
    } catch { return error.localizedDescription }
    let said = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    process.waitUntilExit()
    return process.terminationStatus == 0 ? nil : said.isEmpty ? "delivery failed" : said.trimmingCharacters(in: .whitespacesAndNewlines)
  }
}
