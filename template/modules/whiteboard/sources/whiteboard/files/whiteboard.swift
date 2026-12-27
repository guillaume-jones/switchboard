import AppKit

@MainActor final class Whiteboard {
  private var target: Target
  private let elements: Elements
  private let speech: Speech
  private let agent: Agent?
  private var microphone: Microphone?
  private var zoom: Zoom?

  private let overlay: Panel
  private var clicks: Clicks!
  private var takesMouse = false { didSet { takeMouse() } }
  private let caption = Caption(of: .user)
  private var captions: [Caption] { [caption, agent?.caption].compactMap { $0 } }

  private var page: Page
  /// Since when the title differs from the page's.
  private var retitled: Date?
  private var pending: [Mark] = []
  private var drawing: Mark? { didSet { hold() } }
  /// Where the last click or straight line ended, for a ⇧ click to draw a straight line from.
  private var corner: (mark: Mark, point: CGPoint)?
  /// Where ⇧ was clicked after that, until it turns out to be a box or a straight line.
  private var shifted: CGPoint?
  /// Whether to draw without holding ⌃, until a message is sent.
  private var drawsFreely = false {
    didSet {
      overlay.contentView!.layer!.borderWidth = drawsFreely ? 3 : 0
      takeMouse()
      arm()
    }
  }
  /// When ⌃ was last pressed by itself.
  private var tapped: TimeInterval?
  private static let doubleTap = 0.4
  private var sentAt = Date.distantPast
  /// How long after a message leaves ⌃↩ is taken as meant for it, a little longer than its bubble takes.
  private static let grace = Bubble.slide + 0.6
  /// Whether pressing ⌃ for ⌃↩ already took the screenshot for the message.
  private var isCaptured = false
  /// Whether a pause sends the message.
  private var automatic: Bool { didSet { speech.setAutomatic(automatic) } }
  private var held = false
  /// Whether the user muted the microphone. It also shows as muted while the agent speaks.
  private var isMuted = false
  private var hearing = false
  /// Words not sent: being said, or that could not be delivered.
  private var words = ""
  private var undelivered = ""
  private var visible = false
  /// Whether the panels are shown. They stay in the window's Space while another one shows, to slide back in with it.
  private var isPlaced = false
  /// Never moves within the window's Space, so it only appears elsewhere while that slides. Not there for a whole screen.
  private var anchor: Panel?
  /// Since when there is no window. Going in or out of full screen, it is missing for half a second.
  private var goneSince: Date?
  /// Since when the window shows without its Space's panels, as it went to another Space.
  private var strayed: Date?
  private var hasBeenMoved = false
  private var armed = false
  private let work = DispatchGroup()
  private let outbox: Outbox
  /// How many messages are not delivered yet.
  private var sending = 0
  private var hotKeys: HotKeys!
  private var timer: Timer?
  /// Runs with the screen's refreshes while the window may be moving, as following it by the timer alone would be jerky.
  private var chase: CADisplayLink?
  private var movedAt = Date.distantPast
  private var monitors: [Any?] = []
  private let onFinish: @MainActor (_ outcome: String, _ summary: String) -> Void
  /// Set while it closes.
  private var onClosed: (@MainActor (_ problem: String?) -> Void)?

  init(target: Target, speech: Speech, agent: Agent?, outbox: Outbox, onFinish: @escaping @MainActor (String, String) -> Void) {
    (self.target, self.speech, self.agent, self.outbox, self.onFinish) = (target, speech, agent, outbox, onFinish)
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
    captions.forEach { $0.level = NSWindow.Level(overlay.level.rawValue + 1) }
    overlay.onEvent = { [unowned self] in draw($0, at: $0.locationInWindow) }
    clicks = Clicks(over: overlay) { [unowned self] in
      let place = $0.locationInWindow
      _ = draw($0, at: CGPoint(x: place.x - overlay.frame.minX, y: place.y - overlay.frame.minY))
    }
    if target.display == nil { settle(anchor: Panel(frame: .zero)) }
    caption.onMute = { [unowned self] in mute() }
    caption.onClose = { onFinish("success", "Stopped") }
    speech.start { [weak self] in self?.heard($0) }
    agent?.start(onSpeaking: { [weak self] in self?.hold() }, onProblem: { [weak self] in self?.caption.warn($0) })

    hotKeys = HotKeys { [unowned self] in pressed($0) }
    hotKeys.take(.quit, when: true)
    watch()
    follow()
    caption.hint("Talk or press ⌃ to draw. Send with ⌃ + ↩.")
  }

  /// Follows the window, and the keys and mouse in other apps.
  private func watch() {
    monitors = [
      NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { [weak self] event in MainActor.assumeIsolated { self?.changed(event) } },
      NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
        MainActor.assumeIsolated { self?.changed(event) }
        return event
      },
      NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .scrollWheel]) { [weak self] event in
        MainActor.assumeIsolated { self?.touched(event) }
      },
      NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDragged) { [weak self] _ in MainActor.assumeIsolated { self?.startChase() } },
      // ⌃C twice is no double tap.
      NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] _ in MainActor.assumeIsolated { self?.tapped = nil } },
    ]
    let activated = NSWorkspace.didActivateApplicationNotification
    NSWorkspace.shared.notificationCenter.addObserver(forName: activated, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.follow() }
    }
    chase = overlay.contentView!.displayLink(target: self, selector: #selector(chaseWindow))
    chase!.isPaused = true
    chase!.add(to: .main, forMode: .common)
    timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.follow() } }
    RunLoop.main.add(timer!, forMode: .common)
  }

  /// Takes everything off the screen, then calls `done` once all that was sent is delivered, with what went wrong if it could
  /// not be. Does not wait long, as macOS may be shutting down.
  func close(_ done: @escaping @MainActor (_ problem: String?) -> Void) {
    guard onClosed == nil else { return }
    onClosed = done
    timer?.invalidate()
    chase?.invalidate()
    clicks.close()
    monitors.compactMap { $0 }.forEach(NSEvent.removeMonitor)
    microphone = nil
    zoom?.close()
    agent?.close()
    drawing = nil
    show(false)
    if sending == 0 { return closed() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in closed() }
  }

  private func closed(_ problem: String? = nil) {
    elements.restore()
    onClosed?(problem)
  }

  // MARK: The window

  private func follow() {
    guard onClosed == nil else { return }
    agent?.tick(isVisible: visible)
    let found = target.current
    let seen = anchor?.seen
    // The Space slides, and the panels with it.
    if let anchor, let seen, abs(seen.minX - anchor.frame.minX) > 0.5 || abs(seen.minY - anchor.frame.minY) > 0.5 { return }
    let isAway = anchor != nil && seen == nil
    guard let now = found else {
      if target.display != nil { return onFinish("success", "The screen was disconnected") }
      let exists = !(CGWindowListCopyWindowInfo(.optionIncludingWindow, target.id) as? [Any] ?? []).isEmpty
      goneSince = exists ? nil : goneSince ?? Date()
      if let goneSince, Date().timeIntervalSince(goneSince) > 1.5 { return onFinish("success", "The window was closed") }
      show(false, staying: isAway)
      return arm()
    }
    goneSince = nil
    if isAway { return rejoin(now) }
    (strayed, hasBeenMoved) = (nil, false)
    if now.frame != target.frame {
      overlay.move(to: flipped(now.frame))
      startChase()
    }
    let changed = now.id != target.id || now.frame.size != target.frame.size
    if now.title != target.title && retitled == nil { retitled = Date() }
    target = now
    if let anchor, anchor.screen != overlay.screen { settle(anchor: anchor) }
    // Above the Dock.
    let screen = now.display.flatMap { display in NSScreen.screens.first { $0.displayID == display } }
    captions.forEach { $0.place(over: screen?.visibleFrame ?? flipped(now.frame)) }
    if changed { turnPage() } else if let retitled, Date().timeIntervalSince(retitled) > 1 { checkPage() }
    if changed && now.display != nil { elements.prepare(screen: now.frame) }
    show(now.display != nil || isInFront(now))
    arm()
  }

  private func startChase() {
    movedAt = Date()
    chase?.isPaused = false
  }

  @objc private func chaseWindow() {
    if Date().timeIntervalSince(movedAt) > 0.5 { chase?.isPaused = true }
    if let now = target.current, now.frame != target.frame { follow() }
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

  /// Keeps the panels in the window's Space, with an invisible one in the middle of it that shows when that slides.
  private func settle(anchor: Panel) {
    self.anchor = anchor
    (overlay.collectionBehavior, anchor.collectionBehavior) = (Panel.inSpace, Panel.inSpace)
    captions.forEach { $0.collectionBehavior = Panel.inSpace }
    anchor.ignoresMouseEvents = true
    anchor.orderOut(nil)
    anchor.setFrame(CGRect(x: overlay.frame.midX.rounded(), y: overlay.frame.midY.rounded(), width: 1, height: 1), display: false)
    anchor.orderFrontRegardless()
  }

  /// Takes the panels to the Space the window went to, or if they cannot go there, like maybe a full screen one, to all.
  private func rejoin(_ now: Target) {
    // At the end of a swipe, the window can still show for a moment.
    guard let since = strayed else { return strayed = Date() }
    guard Date().timeIntervalSince(since) > 0.3, drawing == nil else { return }
    show(false)
    overlay.move(to: flipped(now.frame))
    if hasBeenMoved {
      anchor?.orderOut(nil)
      anchor = nil
      overlay.collectionBehavior = Panel.everywhere
      captions.forEach { $0.collectionBehavior = Panel.everywhere }
    } else {
      settle(anchor: anchor!)
      (hasBeenMoved, strayed) = (true, nil)
    }
  }

  private func show(_ show: Bool, staying: Bool = false) {
    guard drawing == nil else { return }
    let place = show || staying && isPlaced
    if place != isPlaced {
      isPlaced = place
      if place { overlay.orderFrontRegardless() } else { overlay.orderOut(nil) }
      captions.forEach { $0.show(place) }
    }
    guard show != visible else { return }
    visible = show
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
    if !drawsFreely && !modifiers.contains(.control) { (corner, shifted) = (nil, nil) }
    arm()
  }

  private func toggleDrawing() {
    drawsFreely.toggle()
    caption.hint(drawsFreely ? "Draw without holding ⌃" : "Hold ⌃ to draw")
  }

  /// Drawing freely can go on for long, so it leaves the window its scrolling.
  private func takeMouse() {
    overlay.ignoresMouseEvents = !takesMouse || drawsFreely
    clicks.isTaking = takesMouse && drawsFreely
  }

  private func arm() {
    guard drawing == nil else { return }
    let wanted = visible && (drawsFreely || NSEvent.modifierFlags.contains(.control))
    guard wanted != armed else { return }
    armed = wanted
    guard armed else { return takesMouse = false }
    // Tapped twice, once is enough.
    if page.image != nil, pending.contains(where: { $0.page === page }) || Date().timeIntervalSince(page.taken) < 1 {
      return takesMouse = true
    }
    // Tooltips and hover styles can go once the overlay takes the mouse.
    capture(page) { [weak self] in
      if let self, armed { takesMouse = true }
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
    let (page, side) = (page, Int(Page.trifle * CGFloat(image.width) / page.size.width))
    let header = Int(page.header * CGFloat(image.width) / page.size.width)
    Task { @MainActor in
      let now = await target.screenshot()
      let isSame = await Task.detached { now?.isLike(image, within: side, squares: Page.trifles, below: header) ?? true }.value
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

  private func draw(_ event: NSEvent, at point: CGPoint) -> Bool {
    switch event.type {
    case .leftMouseDown:
      tapped = nil
      if event.modifierFlags.contains(.shift), let mark = corner?.mark, mark.page === page, pending.contains(where: { $0 === mark }) {
        shifted = point
        return true
      }
      begin(at: point, isBox: event.modifierFlags.contains(.shift))
    case .leftMouseDragged:
      if let start = shifted, Mark.isDot([start, point]) { return true }
      if let start = shifted {
        shifted = nil
        begin(at: start, isBox: true)
      }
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
      if let end = shifted { return connect(to: end) }
      guard let mark = drawing else { return true }
      drawing = nil
      corner = Mark.isDot(mark.strokes.last!) ? (mark, mark.strokes.last![0]) : nil
      complete(mark)
    case .rightMouseDown, .rightMouseUp, .rightMouseDragged: break
    default: return false
    }
    return true
  }

  private func begin(at point: CGPoint, isBox: Bool) {
    if let mark = pending.last, mark.page === page, continues(mark, at: point) {
      drawing = mark
    } else {
      // Drawing freely, it can be long since the screenshot was taken.
      if Date().timeIntervalSince(page.taken) > 5, !pending.contains(where: { $0.page === page }) { capture(page) }
      drawing = Mark(number: next, page: page)
      pending.append(drawing!)
      speech.mark(drawing!.number)
      elements.startMark()
    }
    if isBox { drawing!.boxes.insert(drawing!.strokes.count) }
    drawing!.strokes.append([point])
    redraw(drawing!)
    update()
  }

  /// Whether what is drawn from a point is still part of a mark.
  private func continues(_ mark: Mark, at point: CGPoint) -> Bool {
    let elapsed = Date().timeIntervalSince(mark.ended)
    if elapsed < 1 && mark.box.insetBy(dx: -40, dy: -40).contains(point) { return true }
    // Letting go of ⇧ takes longer.
    return elapsed < 4 && mark.ends.contains { hypot($0.x - point.x, $0.y - point.y) < 60 }
  }

  /// Draws a straight line from the last click to this one.
  private func connect(to end: CGPoint) -> Bool {
    shifted = nil
    guard let (mark, start) = corner, mark.page === page, pending.contains(where: { $0 === mark }) else { return true }
    if Mark.isDot(mark.strokes.last!) {
      mark.strokes.removeLast()
      mark.boxes.remove(mark.strokes.count)
    }
    mark.strokes.append([start, end])
    mark.ends += [start, end]
    corner = (mark, end)
    redraw(mark)
    complete(mark)
    return true
  }

  private func complete(_ mark: Mark) {
    mark.ended = Date()
    if mark.page.image == nil { capture(mark.page) }
    identify(mark)
    write(words)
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
    (animation.fromValue, animation.toValue, animation.duration) = (1, 0, Bubble.slide)
    (animation.fillMode, animation.isRemovedOnCompletion) = (.forwards, false)
    let layers = mark.layers
    for layer in layers { layer.add(animation, forKey: "fade") }
    DispatchQueue.main.asyncAfter(deadline: .now() + Bubble.slide) { layers.forEach { $0.removeFromSuperlayer() } }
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
    speech.undo(undelivered.contains(Transcript.tag(mark.number)) ? nil : mark.number)
    undelivered = Transcript.takeBack(mark.number, from: undelivered)
  }

  /// Takes back all that was not sent.
  private func reset() {
    drawing = nil
    pending.forEach { $0.hide() }
    (pending, undelivered) = ([], "")
    speech.undo(nil)
  }

  private var hasUnsent: Bool { !pending.isEmpty || !words.isEmpty || !undelivered.isEmpty }

  /// Escape is only taken from other apps while there is something to take back, and the others while the window is in front, except for quitting.
  private func update() {
    hotKeys.take(.undo, when: visible && hasUnsent)
    hotKeys.take(.mute, when: visible)
    hotKeys.take(.send, when: visible)
  }

  private func pressed(_ key: HotKeys.Key) {
    tapped = nil
    switch key {
    case .undo: undo()
    case .mute: mute()
    case .quit: onFinish("success", "Stopped")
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
    case .mute: if !isMuted { mute() }
    case .unmute: if isMuted { mute() }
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
    let muted = isMuted || agent?.isSpeaking == true
    if muted != caption.muted { caption.muted = muted }
    let hold = drawing != nil || muted
    if hold != held { speech.hold(hold) }
    held = hold
  }

  private func mute() {
    isMuted.toggle()
    hold()
    update()
  }

  // MARK: Speech

  func openMicrophone() {
    if Settings.hearsZoom { zoom = Zoom(onChange: { [weak self] in self?.caption.warn($0) }) }
    microphone = Microphone(
      onSound: { [weak self] samples, start in
        guard let self else { return }
        let heard = zoom?.mix(into: samples) ?? samples
        hear(agent?.hush(heard, from: start) ?? heard)
      }, onChange: { [weak self] in self?.caption.warn($0) })
  }

  /// Muted, nothing more is heard but commands; while the window is hidden, only a sentence already begun is, if a pause ends
  /// it. The rest counts as silence, so what was said before still ends.
  private func hear(_ samples: [Float]) {
    agent?.hear(samples)
    let deaf = caption.muted || !visible && !(hearing && automatic)
    caption.hear(deaf ? 0 : samples.withUnsafeBufferPointer(loudness))
    speech.hear(deaf ? [Float](repeating: 0, count: samples.count) : samples)
    if isMuted && visible { speech.overhear(samples) }
  }

  private func heard(_ event: Speech.Event) {
    guard onClosed == nil else { return }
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
    let marks = pending.filter { text.contains(Transcript.tag($0.number)) }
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
    sending += 1
    agent?.prepare()
    work.notify(queue: .main) { [self, page] in
      MainActor.assumeIsolated { outbox.deliver(text, marks, page) { [self] in delivered(text, marks, $0) } }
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
    sending -= 1
    if onClosed != nil, error != nil || sending == 0 { return closed(error) }
    guard let error else { return }
    let text = renumber(marks, in: text)
    // After those that came back earlier, as they were sent earlier, and before those drawn since.
    pending.insert(contentsOf: marks, at: pending.prefix { undelivered.contains(Transcript.tag($0.number)) }.count)
    undelivered = "\(undelivered) \(text)".trimmingCharacters(in: .whitespaces)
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
      text = text.replacingOccurrences(of: Transcript.tag(mark.number), with: Transcript.tag(number))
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
}
