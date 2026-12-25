import AppKit

@MainActor func withoutAnimation(_ change: () -> Void) {
  CATransaction.begin()
  CATransaction.setDisableActions(true)
  change()
  CATransaction.commit()
}

@MainActor func animated(for duration: Double, _ timing: CAMediaTimingFunction, _ change: () -> Void) {
  CATransaction.begin()
  CATransaction.setAnimationDuration(duration)
  CATransaction.setAnimationTimingFunction(timing)
  change()
  CATransaction.commit()
}

/// Moves to its goal, from whatever speed it has.
struct Spring {
  private static let stiffness: CGFloat = 210
  private static let damping: CGFloat = 29
  /// Per frame, so that it stays stable on slow ones.
  private static let steps = 4

  var value: CGFloat = 0
  var goal: CGFloat = 0
  private(set) var speed: CGFloat = 0

  var isSettled: Bool { abs(goal - value) < 0.1 && abs(speed) < 1 }

  /// `bounce` is how far past its goal it may go, from 0 to 1.
  mutating func move(for time: CGFloat, bounce: CGFloat) {
    let step = time / CGFloat(Self.steps)
    for _ in 0..<Self.steps {
      speed += (Self.stiffness * (goal - value) - Self.damping * (1 - bounce) * speed) * step
      value += speed * step
    }
    if isSettled { (value, speed) = (goal, 0) }
  }
}

extension CALayer {
  func fadeIn() {
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0
    fade.beginTime = CACurrentMediaTime() + 0.08
    fade.duration = 0.2
    fade.fillMode = .backwards
    add(fade, forKey: "fade")
  }

  /// Fades out, then leaves its superlayer.
  func fadeOut(for duration: Double) {
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.toValue = 0
    fade.duration = duration
    fade.fillMode = .forwards
    fade.isRemovedOnCompletion = false
    add(fade, forKey: "fade")
    DispatchQueue.main.asyncAfter(deadline: .now() + duration) { self.removeFromSuperlayer() }
  }

  /// Uncovers layers from left to right, as if they were on one line, with a soft edge.
  static func sweepIn(_ layers: [CALayer], for duration: Double) {
    let softEdge: CGFloat = 45
    let now = CACurrentMediaTime()
    let speed = (layers.reduce(0) { $0 + $1.bounds.width } + softEdge) / duration
    var before: CGFloat = 0
    for layer in layers {
      let width = layer.bounds.width + softEdge
      let mask = CAGradientLayer()
      mask.frame = CGRect(x: 0, y: -4, width: width, height: layer.bounds.height + 8)
      mask.startPoint = CGPoint(x: 0, y: 0.5)
      mask.endPoint = CGPoint(x: 1, y: 0.5)
      mask.colors = [CGColor.black, CGColor.black, CGColor.clear]
      mask.locations = [0, NSNumber(value: layer.bounds.width / width), 1]

      let uncover = CABasicAnimation(keyPath: "position.x")
      uncover.fromValue = -width / 2
      uncover.toValue = width / 2
      uncover.beginTime = now + before / speed
      uncover.duration = width / speed
      uncover.fillMode = .backwards
      mask.add(uncover, forKey: nil)
      layer.mask = mask
      DispatchQueue.main.asyncAfter(deadline: .now() + (before + width) / speed) { layer.mask = nil }
      before += layer.bounds.width
    }
  }
}
