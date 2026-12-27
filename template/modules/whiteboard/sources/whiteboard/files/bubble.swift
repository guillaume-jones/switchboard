import AppKit

/// Whose words a bubble shows. The user's has a dot for the microphone, and the agent's glows orange, more so as it speaks.
enum Speaker { case user, agent }

/// The caption's bubble: its glass, dot and ring, and how it moves. What is written on it is up to the caption.
///
/// The origin of each layer is the middle of its bottom edge, so it grows from there.
@MainActor final class Bubble {
  /// The height with one line, and of each further line.
  static let minHeight: CGFloat = 31
  static let lineHeight: CGFloat = 22
  /// How long it takes to leave once sent; its drawings fade with it.
  static let slide = 0.6

  static let bright = NSColor(hex: 0xf4f2ec)
  static let bad = NSColor(hex: 0xe5484d)
  private static let background = NSColor(hex: 0x1f2228, alpha: 0.8)
  private static let border = NSColor(hex: 0x343840)
  private static let glowing = NSColor(hex: 0xff8a2b)

  /// What it is made of: glass, or a plain shape before macOS 26. A view of its own, below `layer`.
  let body: NSView
  private let isGlass: Bool
  let layer = CALayer()
  /// Holds the words and icons, cut off at the bubble's edge.
  private let content = CALayer()
  /// Within `content`, what stays with its top left, bottom left and bottom right corner.
  let topLeft = CALayer()
  let bottomLeft = CALayer()
  private let bottomRight = CALayer()

  private let speaker: Speaker
  /// The light around it, cut out where the bubble is.
  private let glow = CALayer()
  private let outside = CAShapeLayer()
  /// Where the light is brightest, right at the edge.
  private let rim = CAShapeLayer()
  private let dot = CALayer()
  private let slash = CAShapeLayer()
  private let ring = CAShapeLayer()

  var words: [(text: String, layer: CALayer)] = []
  var note: (text: String, layer: CALayer)?
  var closeIcon: CALayer?

  private var width = Spring()
  private var height = Spring()
  var currentHeight: CGFloat { height.value }
  /// How far it is above its place.
  private var rise = Spring()
  /// When it starts to rise, and when it was sent.
  private var born: CFTimeInterval = 0
  private var sent: CFTimeInterval?

  init(of speaker: Speaker) {
    self.speaker = speaker
    // By name, so that it also builds with tools older than macOS 26.
    if let glass = (NSClassFromString("NSGlassEffectView") as? NSObject.Type)?.init() as? NSView {
      isGlass = true
      glass.appearance = NSAppearance(named: .darkAqua)
      body = glass
      // Glass over a white page is too light for white words.
      content.backgroundColor = Self.background.withAlphaComponent(0.4).cgColor
    } else {
      isGlass = false
      body = NSView()
      body.wantsLayer = true
      body.layer!.backgroundColor = Self.background.cgColor
      body.layer!.borderColor = Self.border.cgColor
      body.layer!.borderWidth = 1
    }
    drawDot()
    content.masksToBounds = true
    content.anchorPoint = CGPoint(x: 0.5, y: 0)
    layer.addSublayer(content)
    if speaker == .agent {
      (glow.shadowColor, glow.shadowOffset) = (Self.glowing.cgColor, .zero)
      glow.anchorPoint = content.anchorPoint
      outside.fillRule = .evenOdd
      glow.mask = outside
      // Only its outer half shows.
      (rim.strokeColor, rim.lineWidth, rim.fillColor) = (NSColor(hex: 0xffb272).cgColor, 2, nil)
      glow.addSublayer(rim)
      layer.addSublayer(glow)
      shine(0)
    }
    // Above the glass.
    layer.zPosition = 1
    for corner in [topLeft, bottomLeft, bottomRight] { content.addSublayer(corner) }
    for part in speaker == .user ? [ring, dot, slash] : [] {
      part.position = CGPoint(x: -Self.minHeight / 2, y: Self.minHeight / 2)
      bottomRight.addSublayer(part)
    }
  }

  /// One that comes in as a drop: the user's from below, a little after the one before it was sent, and the agent's from above.
  static func drop(of speaker: Speaker, calm: Bool) -> Bubble {
    let bubble = Bubble(of: speaker)
    bubble.born = CACurrentMediaTime() + (speaker == .user ? 0.34 : 0)
    (bubble.width.value, bubble.height.value) = (minHeight, minHeight)
    if !calm { bubble.rise.value = speaker == .user ? -56 : 56 }
    return bubble
  }

  private func drawDot() {
    dot.bounds.size = CGSize(width: 7, height: 7)
    dot.cornerRadius = 3.5
    dot.backgroundColor = Self.bright.cgColor

    let line = CGMutablePath()
    line.addLines(between: [CGPoint(x: -4, y: 4), CGPoint(x: 4, y: -4)])
    slash.path = line
    slash.strokeColor = Self.bad.cgColor
    slash.lineWidth = 1.5
    slash.lineCap = .round

    ring.path = CGPath(ellipseIn: CGRect(x: -8, y: -8, width: 16, height: 16), transform: nil)
    // From the top, clockwise.
    ring.transform = CATransform3DScale(CATransform3DMakeRotation(.pi / 2, 0, 0, 1), 1, -1, 1)
    ring.fillColor = nil
    ring.strokeColor = Self.bright.cgColor
    ring.lineWidth = 1.5
    ring.lineCap = .round
    ring.strokeEnd = 0
    ring.opacity = 0
  }

  // MARK: The dot

  func show(listening: Bool, muted: Bool) {
    dot.opacity = listening && !muted ? 1 : 0.35
    slash.strokeEnd = muted ? 1 : 0
    // A line of no length still shows its round ends.
    slash.opacity = muted ? 1 : 0
  }

  /// Swells the dot or the glow with how loud the voice is, from 0 to 1.
  func swell(_ loudness: CGFloat) {
    if speaker == .agent { return animated(for: 0.2, CAMediaTimingFunction(name: .easeOut)) { shine(loudness) } }
    let size = 1 + loudness * 1.1
    guard dot.transform.m11 != size else { return }
    animated(for: 0.2, CAMediaTimingFunction(name: .easeOut)) { dot.transform = CATransform3DMakeScale(size, size, 1) }
  }

  private func shine(_ loudness: CGFloat) {
    glow.shadowOpacity = Float(0.6 + 0.4 * loudness)
    glow.shadowRadius = 4 + 10 * loudness
    rim.opacity = Float(0.4 + 0.4 * loudness)
  }

  /// Empties the ring over `seconds`, from wherever it was, or hides it. Slightly early, so it is empty as the bubble starts
  /// to leave.
  func countdown(_ seconds: Double?) {
    let left = ring.opacity == 0 ? 1 : ring.presentation()?.strokeEnd ?? 1
    ring.opacity = seconds == nil ? 0 : 0.8
    guard let seconds else { return }
    withoutAnimation { ring.strokeEnd = 0 }
    let drain = CABasicAnimation(keyPath: "strokeEnd")
    drain.fromValue = left
    drain.toValue = 0
    drain.duration = max(0.05, seconds - 0.12)
    ring.add(drain, forKey: "drain")
  }

  // MARK: Motion

  func resize(to size: CGSize) {
    (width.goal, height.goal) = (size.width, size.height)
    if width.value == 0 { (width.value, height.value) = (size.width, size.height) }
  }

  func send() { sent = CACurrentMediaTime() }

  func isGone(at now: CFTimeInterval) -> Bool { sent.map { now - $0 > Self.slide } ?? false }

  func isStill(at now: CFTimeInterval) -> Bool { now > born + 0.2 && width.isSettled && height.isSettled && rise.isSettled }

  func remove() {
    layer.removeFromSuperlayer()
    body.removeFromSuperview()
  }

  /// Grows and rises for a frame.
  func move(for time: CFTimeInterval, at now: CFTimeInterval, calm: Bool) {
    guard now >= born else { return }
    let isGrowing = width.goal > width.value
    width.move(for: time, bounce: calm ? 0 : isGrowing ? 0.24 : 0.08)
    height.move(for: time, bounce: calm ? 0 : 0.12)
    rise.move(for: time, bounce: 0.2)
  }

  /// Puts all its parts where they are at a time, with the middle of its bottom edge at `home`, in a window of some width.
  func arrange(at now: CFTimeInterval, home: CGPoint, in windowWidth: CGFloat, calm: Bool) {
    var shift: CGFloat = 0
    var stretch = width.speed / 9000
    var opacity = min(1, max(0, (now - born) / 0.16))
    if let sent {
      let part = min(1, (now - sent) / Self.slide)
      if calm { opacity = max(0, 1 - part * 2.4) } else { (shift, stretch) = slideOff(part, in: windowWidth) }
    }
    stretch = min(0.2, max(-0.05, stretch))

    let (width, height) = (width.value, height.value)
    // Its words do not stretch along, only its body does.
    let size = CGSize(width: width * (sent == nil ? 1 : 1 + stretch), height: height * (1 - stretch * 0.8))
    let bottom = (height - size.height) / 2
    let corner = min(size.height, Self.minHeight) / 2
    let place = CGPoint(x: home.x + shift, y: home.y + rise.value)

    layer.position = place
    layer.opacity = Float(opacity)
    content.bounds = CGRect(x: -size.width / 2, y: bottom, width: size.width, height: size.height)
    content.position = CGPoint(x: 0, y: bottom)
    content.cornerRadius = corner
    if speaker == .agent {
      (glow.bounds, glow.position) = (content.bounds, content.position)
      let edge = CGPath(roundedRect: glow.bounds, cornerWidth: corner, cornerHeight: corner, transform: nil)
      (glow.shadowPath, rim.path) = (edge, edge)
      let around = CGMutablePath(rect: glow.bounds.insetBy(dx: -60, dy: -60), transform: nil)
      around.addPath(edge)
      outside.path = around
    }
    topLeft.position = CGPoint(x: -width / 2, y: height)
    bottomLeft.position = CGPoint(x: -size.width / 2, y: 0)
    bottomRight.position = CGPoint(x: size.width / 2, y: 0)

    body.frame = CGRect(x: place.x - size.width / 2, y: place.y + bottom, width: size.width, height: size.height)
    body.alphaValue = opacity
    if isGlass {
      body.setValue(corner, forKey: "cornerRadius")
    } else {
      body.layer!.cornerRadius = corner
    }
  }

  /// Draws back a little, then goes ever faster, longer and thinner with its speed. `part` is how much of the time is over.
  private func slideOff(_ part: CGFloat, in windowWidth: CGFloat) -> (shift: CGFloat, stretch: CGFloat) {
    let back = part < 0.36 ? pow(sin(.pi * part / 0.36), 2) : 0
    let shift = pow(part, 3.2) * (windowWidth / 2 + width.value) - 9 * back
    let stretch = 0.2 * pow(part, 2.2) - min(0.035, 5 / width.value) * back
    return (shift, stretch)
  }
}
