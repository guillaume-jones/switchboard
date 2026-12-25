import AppKit

/// A bubble at the foot of the window with what was said and not sent yet, and each mark's number where it was drawn.
///
/// Once sent it slides off to the right with its words, and a drop rises in its place and opens. It is of glass, where macOS
/// has that, and moves like a liquid: it keeps its speed when it has to go elsewhere, and thins as it stretches. The dot at
/// its end swells with the voice, and a ring around it runs out as the time to take the words back does.
@MainActor final class Caption: NSObject {
  /// Bright enough to stand out on any page, dark enough for a white number, and each unlike the one before.
  private static let colors: [(name: String, hex: Int)] = [
    ("red", 0xff214d), ("blue", 0x1a7aff), ("green", 0x0fa34f), ("purple", 0xa23cff), ("orange", 0xf26a00), ("teal", 0x0098a8), ("pink", 0xe6259c),
  ]
  private static let panel = NSColor(srgbRed: 0x1f / 255, green: 0x22 / 255, blue: 0x28 / 255, alpha: 0.8)
  private static let border = CGColor(srgbRed: 0x34 / 255, green: 0x38 / 255, blue: 0x40 / 255, alpha: 1)
  private static let bright = NSColor(srgbRed: 0xf4 / 255, green: 0xf2 / 255, blue: 0xec / 255, alpha: 1)
  private static let dim = NSColor(srgbRed: 0xd0 / 255, green: 0xcd / 255, blue: 0xc5 / 255, alpha: 1)
  private static let bad = NSColor(srgbRed: 0xe5 / 255, green: 0x48 / 255, blue: 0x4d / 255, alpha: 1)
  private static let font = NSFont.systemFont(ofSize: 13)
  private static let line: CGFloat = 22
  /// How long a sent bubble takes to leave; its drawings fade with it.
  static let slide = 0.6
  /// The height of a bubble with one line.
  private static let low: CGFloat = 31
  private static let lines = 3
  private static let icon: CGFloat = 21

  var onClose: () -> Void = {}
  var onMute: () -> Void = {}
  var level = NSWindow.Level.floating { didSet { [stage, hits].forEach { $0.level = level } } }
  var listening = false { didSet { showListening(bubble) } }
  /// Puts a line through the dot.
  var muted = false { didSet { showListening(bubble) } }

  /// Moves to its goal, from whatever speed it has.
  private struct Spring {
    var value: CGFloat = 0
    var goal: CGFloat = 0
    var speed: CGFloat = 0
    var settled: Bool { abs(goal - value) < 0.1 && abs(speed) < 1 }

    /// `bounce` is how far past its goal it may go, from 0 to 1.
    mutating func move(for time: CGFloat, bounce: CGFloat) {
      for _ in 0..<4 {
        speed += (210 * (goal - value) - 29 * (1 - bounce) * speed) * time / 4
        value += speed * time / 4
      }
      if settled { (value, speed) = (goal, 0) }
    }
  }

  /// Everything's origin is the middle of its bottom edge, so it grows from there.
  @MainActor private final class Bubble {
    let layer = CALayer()
    /// What it is made of: glass, or a plain shape before macOS 26.
    let body: NSView
    /// Holds the words and icons, cut off at the bubble's edge.
    let content = CALayer()
    /// Within `content`, what stays with its top left, bottom left and bottom right corner.
    let text = CALayer(), left = CALayer(), right = CALayer()
    let dot = CALayer()
    let ring = CAShapeLayer()
    let slash = CAShapeLayer()
    var words: [(text: String, layer: CALayer)] = []
    var others: [String: (look: String, layer: CALayer)] = [:]
    var width = Spring(), height = Spring()
    /// How far it is above its place.
    var rise = Spring()
    /// When it starts to rise, and to leave.
    var born: CFTimeInterval = 0, leaves: CFTimeInterval?

    init() {
      if #available(macOS 26, *) {
        let glass = NSGlassEffectView()
        glass.appearance = NSAppearance(named: .darkAqua)
        body = glass
        // Glass over a white page is too light for white words.
        content.backgroundColor = Caption.panel.withAlphaComponent(0.4).cgColor
      } else {
        body = NSView()
        body.wantsLayer = true
        (body.layer!.backgroundColor, body.layer!.borderColor, body.layer!.borderWidth) = (Caption.panel.cgColor, Caption.border, 1)
      }
    }
  }

  /// Covers the window, whose edges cut the bubble off as it leaves, and never takes the mouse.
  private let stage = Panel(frame: .zero)
  /// Takes the clicks on the bubble's icons.
  private let hits = Panel(frame: .zero)
  private var targets: [(area: CGRect, action: () -> Void)] = []
  private var bubble = Bubble()
  private var leaving: [Bubble] = []
  private var link: CADisplayLink?
  private var ticked: CFTimeInterval = 0
  private var loudness: CGFloat = 0
  private var window = CGRect.zero
  private var visible = false
  private var note: (text: String, bad: Bool)?

  override init() {
    super.init()
    stage.ignoresMouseEvents = true
    (stage.contentView!.layer!.masksToBounds, stage.contentView!.layer!.cornerRadius) = (true, 12)
    // A fully transparent window lets clicks through.
    hits.backgroundColor = NSColor(white: 0, alpha: 0.01)
    hits.onEvent = { [unowned self] event in
      guard event.type == .leftMouseDown else { return false }
      targets.first { $0.area.contains(event.locationInWindow) }?.action()
      return true
    }
    add(bubble)
  }

  func place(over window: CGRect) {
    guard window != self.window else { return }
    self.window = window
    stage.setFrame(window, display: true)
    layout()
    wake()
  }

  func show(_ show: Bool) {
    visible = show
    if show { [stage, hits].forEach { $0.orderFrontRegardless() } } else { [stage, hits].forEach { $0.orderOut(nil) } }
    layout()
  }

  private func showListening(_ bubble: Bubble) {
    bubble.dot.opacity = listening && !muted ? 1 : 0.35
    bubble.slash.strokeEnd = muted ? 1 : 0
    // A line of no length still shows its round ends.
    bubble.slash.opacity = muted ? 1 : 0
  }

  func hear(_ level: Float) {
    // Quick to swell and slow to sink back.
    loudness = max(CGFloat(level), loudness * 0.65)
    let size = 1 + loudness * 1.1
    guard bubble.dot.transform.m11 != size else { return }
    CATransaction.begin()
    CATransaction.setAnimationDuration(0.2)
    CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeOut))
    bubble.dot.transform = CATransform3DMakeScale(size, size, 1)
    CATransaction.commit()
  }

  /// Empties the ring over `seconds`, from wherever it was, or hides it. Slightly early, so it is empty as the bubble starts
  /// to leave.
  func countdown(_ seconds: Double?) {
    let ring = bubble.ring
    let left = ring.opacity == 0 ? 1 : ring.presentation()?.strokeEnd ?? 1
    ring.opacity = seconds == nil ? 0 : 0.8
    guard let seconds else { return }
    withoutAnimation { ring.strokeEnd = 0 }
    let drain = CABasicAnimation(keyPath: "strokeEnd")
    (drain.fromValue, drain.toValue, drain.duration) = (left, 0, max(0.05, seconds - 0.12))
    ring.add(drain, forKey: "drain")
  }

  /// Shown until there are words.
  func hint(_ text: String) {
    if note?.bad != true { note = (text, false) }
    layout()
  }

  /// Says what is wrong, or that it no longer is.
  func warn(_ problem: String?) {
    if let problem { note = (problem, true) } else if note?.bad == true { note = nil }
    layout()
  }

  func write(_ text: String) {
    if !text.isEmpty && note?.bad == false { note = nil }
    let next = text.split(separator: " ").map(String.init)
    var added: [CALayer] = []
    for (index, word) in next.enumerated() {
      if index < bubble.words.count {
        if bubble.words[index].text == word { continue }
        bubble.words[index].layer.removeFromSuperlayer()
        bubble.words[index] = (word, layer(for: word))
      } else {
        bubble.words.append((word, layer(for: word)))
        added.append(bubble.words[index].layer)
      }
    }
    for word in bubble.words.dropFirst(next.count) { fadeOut(word.layer) }
    bubble.words.removeLast(max(0, bubble.words.count - next.count))
    layout()
    sweep(added)
  }

  /// Sends the bubble off the right edge of the window.
  func whisk() {
    let now = CACurrentMediaTime()
    bubble.leaves = now
    leaving.append(bubble)
    bubble = Bubble()
    bubble.born = now + 0.34
    (bubble.width.value, bubble.height.value) = (Self.low, Self.low)
    if !calm { bubble.rise.value = -56 }
    add(bubble)
    note = nil
    layout()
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
    for bubble in leaving where now - bubble.leaves! > Self.slide {
      bubble.layer.removeFromSuperlayer()
      bubble.body.removeFromSuperview()
    }
    leaving.removeAll { $0.layer.superlayer == nil }
    if now >= bubble.born {
      let growing = bubble.width.goal > bubble.width.value
      bubble.width.move(for: time, bounce: calm ? 0 : growing ? 0.24 : 0.08)
      bubble.height.move(for: time, bounce: calm ? 0 : 0.12)
      bubble.rise.move(for: time, bounce: 0.2)
    }
    withoutAnimation { for bubble in leaving + [bubble] { arrange(bubble, at: now) } }
    link!.isPaused = leaving.isEmpty && now > bubble.born + 0.2 && bubble.width.settled && bubble.height.settled && bubble.rise.settled
  }

  private func arrange(_ bubble: Bubble, at now: CFTimeInterval) {
    var (shift, stretch, opacity) = (CGFloat(0), bubble.width.speed / 9000, min(1, max(0, (now - bubble.born) / 0.16)))
    if let leaves = bubble.leaves {
      let part = min(1, (now - leaves) / Self.slide)
      if calm { opacity = max(0, 1 - part * 2.4) } else {
        // Draws back a little, then goes ever faster, longer and thinner with its speed.
        let back = part < 0.36 ? pow(sin(.pi * part / 0.36), 2) : 0
        shift = pow(part, 3.2) * (window.width / 2 + bubble.width.value) - 9 * back
        stretch = 0.2 * pow(part, 2.2) - min(0.035, 5 / bubble.width.value) * back
      }
    }
    stretch = min(0.2, max(-0.05, stretch))
    let (width, height) = (bubble.width.value, bubble.height.value)
    // Its words do not stretch along, only its body does.
    let body = CGSize(width: width * (bubble.leaves == nil ? 1 : 1 + stretch), height: height * (1 - stretch * 0.8))
    let low = (height - body.height) / 2
    let corner = min(body.height, Self.low) / 2
    bubble.layer.position = CGPoint(x: home.x + shift, y: home.y + bubble.rise.value)
    bubble.layer.opacity = Float(opacity)
    bubble.content.bounds = CGRect(x: -body.width / 2, y: low, width: body.width, height: body.height)
    (bubble.content.position, bubble.content.cornerRadius) = (CGPoint(x: 0, y: low), corner)
    bubble.text.position = CGPoint(x: -width / 2, y: height)
    bubble.left.position = CGPoint(x: -body.width / 2, y: 0)
    bubble.right.position = CGPoint(x: body.width / 2, y: 0)
    bubble.body.frame = CGRect(x: home.x + shift - body.width / 2, y: home.y + bubble.rise.value + low, width: body.width, height: body.height)
    bubble.body.alphaValue = opacity
    if #available(macOS 26, *), let glass = bubble.body as? NSGlassEffectView {
      glass.cornerRadius = corner
    } else {
      bubble.body.layer!.cornerRadius = corner
    }
  }

  // MARK: Layers

  private var home: CGPoint { CGPoint(x: window.width / 2, y: 18) }

  private func add(_ bubble: Bubble) {
    bubble.content.masksToBounds = true
    let (dot, ring) = (bubble.dot, bubble.ring)
    (dot.bounds.size, dot.cornerRadius, dot.backgroundColor) = (CGSize(width: 7, height: 7), 3.5, Self.bright.cgColor)
    let line = CGMutablePath()
    line.addLines(between: [CGPoint(x: -4, y: 4), CGPoint(x: 4, y: -4)])
    (bubble.slash.path, bubble.slash.strokeColor, bubble.slash.lineWidth, bubble.slash.lineCap) = (line, Self.bad.cgColor, 1.5, .round)
    withoutAnimation { showListening(bubble) }
    ring.path = CGPath(ellipseIn: CGRect(x: -8, y: -8, width: 16, height: 16), transform: nil)
    // From the top, clockwise.
    ring.transform = CATransform3DScale(CATransform3DMakeRotation(.pi / 2, 0, 0, 1), 1, -1, 1)
    (ring.fillColor, ring.strokeColor, ring.lineWidth, ring.lineCap, ring.strokeEnd) = (nil, Self.bright.cgColor, 1.5, .round, 0)
    ring.opacity = 0
    bubble.content.anchorPoint = CGPoint(x: 0.5, y: 0)
    bubble.layer.addSublayer(bubble.content)
    for corner in [bubble.text, bubble.left, bubble.right] { bubble.content.addSublayer(corner) }
    for layer in [ring, dot, bubble.slash] {
      layer.position = CGPoint(x: -Self.low / 2, y: Self.low / 2)
      bubble.right.addSublayer(layer)
    }
    bubble.layer.zPosition = 1
    stage.contentView!.addSubview(bubble.body)
    stage.contentView!.layer!.addSublayer(bubble.layer)
    withoutAnimation { arrange(bubble, at: CACurrentMediaTime()) }
  }

  private func layer(for word: String) -> CALayer {
    let number = word.hasPrefix("[") && word.hasSuffix("]") ? Int(word.dropFirst().dropLast()) : nil
    return number.map { Self.badge($0, scale: stage.backingScaleFactor) } ?? text(word, Self.bright)
  }

  private func text(_ string: String, _ color: NSColor) -> CATextLayer {
    let layer = CATextLayer()
    let text = NSAttributedString(string: string, attributes: [.font: Self.font, .foregroundColor: color])
    (layer.string, layer.contentsScale) = (text, stage.backingScaleFactor)
    layer.bounds.size = CGSize(width: ceil(text.size().width) + 1, height: ceil(text.size().height))
    return layer
  }

  /// How far to move a line of text up for its letters, rather than its line, to be centred.
  private static func raised(_ font: NSFont, digits: Bool = false) -> CGFloat {
    let letters = digits ? font.capHeight : (font.capHeight + font.xHeight) / 2
    return (font.ascender - font.descender) / 2 - (letters / 2 - font.descender)
  }

  private func symbol(_ name: String, size: CGFloat) -> CALayer {
    let configuration = NSImage.SymbolConfiguration(pointSize: size, weight: .semibold).applying(.init(paletteColors: [Self.bright]))
    let layer = CALayer()
    guard let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(configuration) else { return layer }
    layer.bounds.size = image.size
    layer.contents = image.layerContents(forContentsScale: stage.backingScaleFactor)
    layer.contentsScale = stage.backingScaleFactor
    return layer
  }

  static func color(_ number: Int) -> (name: String, color: CGColor) {
    let (name, hex) = colors[(number - 1) % colors.count]
    let part = { (shift: Int) in CGFloat(hex >> shift & 0xff) / 255 }
    return (name, CGColor(srgbRed: part(16), green: part(8), blue: part(0), alpha: 1))
  }

  static func badge(_ number: Int, scale: CGFloat) -> CALayer {
    let font = NSFont.systemFont(ofSize: number > 99 ? 8 : number > 9 ? 10 : 11, weight: .bold)
    let text = NSAttributedString(string: "\(number)", attributes: [.font: font, .foregroundColor: NSColor.white])
    let size = text.size()
    let badge = CALayer()
    badge.bounds.size = CGSize(width: 17, height: 17)
    (badge.backgroundColor, badge.cornerRadius) = (color(number).color, 8.5)
    let label = CATextLayer()
    (label.string, label.contentsScale) = (text, scale)
    label.frame = CGRect(x: (17 - size.width) / 2, y: (17 - size.height) / 2 + raised(font, digits: true), width: size.width + 1, height: size.height)
    badge.addSublayer(label)
    return badge
  }

  // MARK: Layout

  private func fadeIn(_ layer: CALayer) {
    let fade = CABasicAnimation(keyPath: "opacity")
    (fade.fromValue, fade.beginTime, fade.duration, fade.fillMode) = (0, CACurrentMediaTime() + 0.08, 0.2, .backwards)
    layer.add(fade, forKey: "fade")
  }

  /// Uncovers words from left to right, as one line with a soft edge, in about the time the bubble takes to grow.
  private func sweep(_ words: [CALayer]) {
    let soft: CGFloat = 45, now = CACurrentMediaTime()
    let speed = (words.reduce(0) { $0 + $1.bounds.width } + soft) / 0.42
    var before: CGFloat = 0
    for word in words {
      let width = word.bounds.width + soft
      let mask = CAGradientLayer()
      mask.frame = CGRect(x: 0, y: -4, width: width, height: word.bounds.height + 8)
      (mask.startPoint, mask.endPoint) = (CGPoint(x: 0, y: 0.5), CGPoint(x: 1, y: 0.5))
      (mask.colors, mask.locations) = ([CGColor.black, CGColor.black, CGColor.clear], [0, NSNumber(value: word.bounds.width / width), 1])
      let uncover = CABasicAnimation(keyPath: "position.x")
      (uncover.fromValue, uncover.toValue) = (-width / 2, width / 2)
      (uncover.beginTime, uncover.duration, uncover.fillMode) = (now + before / speed, width / speed, .backwards)
      mask.add(uncover, forKey: nil)
      word.mask = mask
      DispatchQueue.main.asyncAfter(deadline: .now() + (before + width) / speed) { word.mask = nil }
      before += word.bounds.width
    }
  }

  private func fadeOut(_ layer: CALayer) {
    let fade = CABasicAnimation(keyPath: "opacity")
    (fade.toValue, fade.duration, fade.fillMode, fade.isRemovedOnCompletion) = (0, 0.14, .forwards, false)
    layer.add(fade, forKey: "fade")
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { layer.removeFromSuperlayer() }
  }

  private func layout() {
    guard visible, window.width > 0 else { return }
    let speaking = !bubble.words.isEmpty
    var row: [CALayer] = []
    // Kept as long as they look the same, so they move with the bubble.
    var kept: Set<String> = []
    func other(_ name: String, _ look: String, _ make: () -> CALayer) -> CALayer {
      kept.insert(name)
      if let same = bubble.others[name], same.look == look { return same.layer }
      if let old = bubble.others[name] { fadeOut(old.layer) }
      let layer = make()
      bubble.others[name] = (look, layer)
      fadeIn(layer)
      return layer
    }
    let close = other("close", "") { symbol("xmark", size: 10) }
    if let note, !speaking || note.bad {
      row.append(other("note", note.text) { text(note.text, note.bad ? Self.bad : Self.dim) })
    }
    for name in bubble.others.keys where !kept.contains(name) { fadeOut(bubble.others.removeValue(forKey: name)!.layer) }
    row += bubble.words.map(\.layer)

    let left = Self.icon + (row.isEmpty ? 5 : 9)
    let right = Self.icon + (row.isEmpty ? 5 : 8)
    let rows = wrap(row, to: min(720, window.width - 60) - left - right)
    let shown = Array(rows.suffix(Self.lines))
    let size = CGSize(width: left + shown.map(\.width).max()! + right, height: CGFloat(shown.count - 1) * Self.line + Self.low)

    (bubble.width.goal, bubble.height.goal) = (size.width, size.height)
    if bubble.width.value == 0 { (bubble.width.value, bubble.height.value) = (size.width, size.height) }
    wake()
    for row in rows.dropLast(Self.lines) { row.layers.forEach { $0.opacity = 0 } }
    for (index, row) in shown.enumerated() {
      var x = left
      var before: CALayer?
      for layer in row.layers {
        layer.opacity = 1
        x += Self.gap(before, layer)
        let raised = layer is CATextLayer ? Self.raised(Self.font) : 0
        let y = raised - Self.low / 2 - Self.line * CGFloat(index)
        move(layer, in: bubble.text, to: CGPoint(x: x + layer.bounds.width / 2, y: y))
        x += layer.bounds.width
        before = layer
      }
    }

    let corner = CGPoint(x: window.midX - size.width / 2, y: window.minY + 18)
    let area = CGRect(x: 0, y: 0, width: Self.icon + 5, height: Self.low)
    move(close, in: bubble.left, to: CGPoint(x: Self.low / 2, y: Self.low / 2))
    targets = [
      (area, { [unowned self] in onClose() }),
      (area.offsetBy(dx: size.width - area.width, dy: 0), { [unowned self] in onMute() }),
    ]
    hits.setFrame(CGRect(origin: corner, size: size), display: true)
  }

  /// Around a number, or between words, whose layers are a little wider than they are.
  private static func gap(_ one: CALayer?, _ other: CALayer) -> CGFloat {
    guard let one else { return 0 }
    return one.cornerRadius + other.cornerRadius > 0 ? 4 : 2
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

  /// Glides there, or appears there if it is new.
  private func move(_ layer: CALayer, in corner: CALayer, to point: CGPoint) {
    if layer.superlayer == nil {
      withoutAnimation {
        layer.position = point
        corner.addSublayer(layer)
      }
    } else if layer.position != point {
      CATransaction.begin()
      CATransaction.setAnimationDuration(0.32)
      CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(controlPoints: 0.3, 0.1, 0.1, 1))
      layer.position = point
      CATransaction.commit()
    }
  }
}
