import AppKit

/// A bubble at the foot of the window with what was said and not sent yet, and each mark's number where it was drawn. The
/// agent's is at the top, without icons to click, and only there while it has something to say.
///
/// Once sent it slides off to the right with its words, and a drop rises in its place and opens. It is of glass, where macOS
/// has that, and moves like a liquid: it keeps its speed when it has to go elsewhere, and thins as it stretches. The dot at
/// its end swells with the voice, and a ring around it runs out as the time to take the words back does.
@MainActor final class Caption: NSObject {
  private static let dim = NSColor(hex: 0xd0cdc5)
  private static let font = NSFont.systemFont(ofSize: 13)
  private static let maxLines = 3
  private static let maxWidth: CGFloat = 720
  /// How far it is from the window's edge.
  private static let margin: CGFloat = 18
  /// The room for the icon at each end.
  private static let icon: CGFloat = 21

  var onClose: () -> Void = {}
  var onMute: () -> Void = {}
  var level = NSWindow.Level.floating { didSet { panels.forEach { $0.level = level } } }
  var collectionBehavior = Panel.everywhere { didSet { panels.forEach { $0.collectionBehavior = collectionBehavior } } }
  var listening = false { didSet { bubble.show(listening: listening, muted: muted) } }
  /// Puts a line through the dot.
  var muted = false { didSet { bubble.show(listening: listening, muted: muted) } }

  /// Covers the window, whose edges cut the bubble off as it leaves, and never takes the mouse.
  private let stage = Panel(frame: .zero)
  /// Takes the clicks on the bubble's icons.
  private let hits = Panel(frame: .zero)
  private var panels: [Panel] { speaker == .user ? [stage, hits] : [stage] }
  private var targets: [(area: CGRect, action: () -> Void)] = []

  private let speaker: Speaker
  private var bubble: Bubble
  private var leaving: [Bubble] = []
  /// Shown until there are words, or on top of them if something is wrong.
  private var note: (text: String, isBad: Bool)?
  private var loudness: CGFloat = 0
  private var window = CGRect.zero
  private var visible = false

  private var link: CADisplayLink?
  private var ticked: CFTimeInterval = 0

  init(of speaker: Speaker) {
    (self.speaker, bubble) = (speaker, Bubble(of: speaker))
    super.init()
    stage.ignoresMouseEvents = true
    stage.contentView!.layer!.masksToBounds = true
    stage.contentView!.layer!.cornerRadius = 12
    // A fully transparent window lets clicks through.
    hits.backgroundColor = NSColor(white: 0, alpha: 0.01)
    hits.onEvent = { [unowned self] event in
      guard event.type == .leftMouseDown else { return false }
      targets.first { $0.area.contains(event.locationInWindow) }?.action()
      return true
    }
    if speaker == .user { add(bubble) }
  }

  func place(over window: CGRect) {
    let before = self.window
    guard window != before else { return }
    self.window = window
    stage.move(to: window)
    if window.size == before.size {
      hits.setFrameOrigin(CGPoint(x: hits.frame.minX + window.minX - before.minX, y: hits.frame.minY + window.minY - before.minY))
    } else {
      layout()
      wake()
    }
  }

  func show(_ show: Bool) {
    visible = show
    for panel in panels { if show { panel.orderFrontRegardless() } else { panel.orderOut(nil) } }
    layout()
  }

  func hear(_ level: Float) {
    // Quick to swell and slow to sink back.
    loudness = max(CGFloat(level), loudness * 0.65)
    bubble.swell(loudness)
  }

  func countdown(_ seconds: Double?) { bubble.countdown(seconds) }

  /// Shown until there are words.
  func hint(_ text: String) {
    if note?.isBad != true { note = (text, false) }
    layout()
  }

  /// Says what is wrong, or that it no longer is.
  func warn(_ problem: String?) {
    if let problem { note = (problem, true) } else if note?.isBad == true { note = nil }
    layout()
  }

  func write(_ text: String) {
    if !text.isEmpty && note?.isBad == false { note = nil }
    let words = text.split(separator: " ").map(String.init)
    var added: [CALayer] = []
    for (index, word) in words.enumerated() {
      if index >= bubble.words.count {
        added.append(layer(for: word))
        bubble.words.append((word, added.last!))
      } else if bubble.words[index].text != word {
        bubble.words[index].layer.removeFromSuperlayer()
        bubble.words[index] = (word, layer(for: word))
      }
    }
    while bubble.words.count > words.count { bubble.words.removeLast().layer.fadeOut(for: 0.14) }
    layout()
    // In about the time the bubble takes to grow.
    CALayer.sweepIn(added, for: 0.42)
  }

  /// Sends the bubble off the right edge of the window.
  func whisk() {
    bubble.send()
    leaving.append(bubble)
    bubble = .drop(of: speaker, calm: calm)
    add(bubble)
    note = nil
    layout()
  }

  /// Shows the agent's words in a new bubble, in place of any before.
  func say(_ text: String) {
    clear()
    bubble = .drop(of: speaker, calm: calm)
    add(bubble)
    write(text)
  }

  /// Fades the agent's bubble out.
  func clear() {
    guard bubble.layer.superlayer != nil else { return }
    bubble.send()
    leaving.append(bubble)
    bubble = Bubble(of: speaker)
    wake()
  }

  // MARK: Motion

  private var calm: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

  /// Moves the bubbles on every frame until they are still. All of it here, so the glass and what is on it stay together.
  private func wake() {
    if link == nil {
      link = stage.contentView!.displayLink(target: self, selector: #selector(tick))
      link!.add(to: .main, forMode: .common)
    }
    if link!.isPaused || ticked == 0 { ticked = CACurrentMediaTime() }
    link!.isPaused = false
  }

  @objc private func tick() {
    let now = CACurrentMediaTime()
    let time = min(now - ticked, 1 / 30)
    ticked = now
    for bubble in leaving where bubble.isGone(at: now) { bubble.remove() }
    leaving.removeAll { $0.isGone(at: now) }
    bubble.move(for: time, at: now, calm: calm)
    withoutAnimation { for bubble in leaving + [bubble] { arrange(bubble, at: now) } }
    link!.isPaused = leaving.isEmpty && bubble.isStill(at: now)
  }

  private func arrange(_ bubble: Bubble, at now: CFTimeInterval) {
    let bottom = speaker == .user ? Self.margin : window.height - Self.margin - bubble.currentHeight
    bubble.arrange(at: now, home: CGPoint(x: window.width / 2, y: bottom), in: window.width, calm: calm || speaker == .agent)
  }

  private func add(_ bubble: Bubble) {
    stage.contentView!.addSubview(bubble.body)
    stage.contentView!.layer!.addSublayer(bubble.layer)
    withoutAnimation {
      bubble.show(listening: listening, muted: muted)
      arrange(bubble, at: CACurrentMediaTime())
    }
  }

  // MARK: Layers

  private func layer(for word: String) -> CALayer {
    if word.hasPrefix("["), word.hasSuffix("]"), let number = Int(word.dropFirst().dropLast()) {
      return Badge.layer(number, scale: stage.backingScaleFactor)
    }
    return text(word, Bubble.bright)
  }

  private func text(_ string: String, _ color: NSColor) -> CATextLayer {
    let text = NSAttributedString(string: string, attributes: [.font: Self.font, .foregroundColor: color])
    let layer = CATextLayer()
    layer.string = text
    layer.contentsScale = stage.backingScaleFactor
    layer.bounds.size = CGSize(width: ceil(text.size().width) + 1, height: ceil(text.size().height))
    return layer
  }

  private func symbol(_ name: String, size: CGFloat) -> CALayer {
    let configuration = NSImage.SymbolConfiguration(pointSize: size, weight: .semibold).applying(.init(paletteColors: [Bubble.bright]))
    let layer = CALayer()
    guard let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(configuration) else { return layer }
    layer.bounds.size = image.size
    layer.contents = image.layerContents(forContentsScale: stage.backingScaleFactor)
    layer.contentsScale = stage.backingScaleFactor
    return layer
  }

  // MARK: Layout

  private func layout() {
    guard visible, window.width > 0, bubble.layer.superlayer != nil else { return }
    updateNote()
    let items = (bubble.note.map { [$0.layer] } ?? []) + bubble.words.map(\.layer)
    let left = speaker == .agent ? 14 : Self.icon + (items.isEmpty ? 5 : 9)
    let right = speaker == .agent ? 14 : Self.icon + (items.isEmpty ? 5 : 8)
    let rows = wrap(items, to: min(Self.maxWidth, window.width - 60) - left - right)
    let shown = rows.suffix(Self.maxLines)
    let size = CGSize(
      width: left + shown.map(\.width).max()! + right, height: Bubble.minHeight + CGFloat(shown.count - 1) * Bubble.lineHeight)
    bubble.resize(to: size)
    wake()

    for row in rows.dropLast(Self.maxLines) { row.layers.forEach { $0.opacity = 0 } }
    for (index, row) in shown.enumerated() {
      place(row.layers, from: CGPoint(x: left, y: -Bubble.minHeight / 2 - Bubble.lineHeight * CGFloat(index)))
    }
    if speaker == .user { placeIcons(in: size) }
  }

  /// Keeps the note's layer as long as its text is the same, so that it moves with the bubble.
  private func updateNote() {
    let wanted = note.flatMap { bubble.words.isEmpty || $0.isBad ? $0 : nil }
    guard wanted?.text != bubble.note?.text else { return }
    bubble.note?.layer.fadeOut(for: 0.14)
    bubble.note = wanted.map { ($0.text, text($0.text, $0.isBad ? Bubble.bad : Self.dim)) }
    bubble.note?.layer.fadeIn()
  }

  private func placeIcons(in size: CGSize) {
    if bubble.closeIcon == nil {
      bubble.closeIcon = symbol("xmark", size: 10)
      bubble.closeIcon!.fadeIn()
    }
    move(bubble.closeIcon!, in: bubble.bottomLeft, to: CGPoint(x: Bubble.minHeight / 2, y: Bubble.minHeight / 2))
    let area = CGRect(x: 0, y: 0, width: Self.icon + 5, height: Bubble.minHeight)
    targets = [
      (area, { [unowned self] in onClose() }),
      (area.offsetBy(dx: size.width - area.width, dy: 0), { [unowned self] in onMute() }),
    ]
    hits.setFrame(CGRect(origin: CGPoint(x: window.midX - size.width / 2, y: window.minY + Self.margin), size: size), display: true)
  }

  private func wrap(_ layers: [CALayer], to room: CGFloat) -> [(layers: [CALayer], width: CGFloat)] {
    var rows: [(layers: [CALayer], width: CGFloat)] = []
    var row: (layers: [CALayer], width: CGFloat) = ([], 0)
    for layer in layers {
      let width = layer.bounds.width
      if row.width > 0 && row.width + Self.gap(row.layers.last, layer) + width > room {
        rows.append(row)
        row = ([], 0)
      }
      row.width += Self.gap(row.layers.last, layer) + width
      row.layers.append(layer)
    }
    return rows + [row]
  }

  /// Around a number, or between words, whose layers are a little wider than they are.
  private static func gap(_ one: CALayer?, _ other: CALayer) -> CGFloat {
    guard let one else { return 0 }
    return one is CATextLayer && other is CATextLayer ? 2 : 4
  }

  /// Puts a row of words and numbers next to each other. `start` is the middle of its left end.
  private func place(_ row: [CALayer], from start: CGPoint) {
    let rise = Self.font.rise(toCentre: (Self.font.capHeight + Self.font.xHeight) / 2)
    var x = start.x
    var before: CALayer?
    for layer in row {
      layer.opacity = 1
      x += Self.gap(before, layer)
      move(layer, in: bubble.topLeft, to: CGPoint(x: x + layer.bounds.width / 2, y: start.y + (layer is CATextLayer ? rise : 0)))
      x += layer.bounds.width
      before = layer
    }
  }

  /// Glides there, or appears there if it is new.
  private func move(_ layer: CALayer, in corner: CALayer, to point: CGPoint) {
    if layer.superlayer == nil {
      withoutAnimation {
        layer.position = point
        corner.addSublayer(layer)
      }
    } else if layer.position != point {
      animated(for: 0.32, CAMediaTimingFunction(controlPoints: 0.3, 0.1, 0.1, 1)) { layer.position = point }
    }
  }
}
