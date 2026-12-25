import AppKit

extension CGImage {
  /// Whether all that differs below its first rows fits in a few squares of so many pixels.
  func isLike(_ other: CGImage, within side: Int, squares: Int = 1, below first: Int = 0) -> Bool {
    guard width == other.width, height == other.height, bytesPerRow == other.bytesPerRow, bitsPerPixel == 32, other.bitsPerPixel == 32,
      let one = dataProvider?.data as Data?, let two = other.dataProvider?.data as Data?
    else { return false }
    return one.withUnsafeBytes { one in
      two.withUnsafeBytes { two in
        var changes: [(top: Int, left: Int, right: Int)] = []
        for y in min(first, height)..<height {
          let (one, two) = (one.baseAddress! + y * bytesPerRow, two.baseAddress! + y * bytesPerRow)
          guard memcmp(one, two, width * 4) != 0 else { continue }
          let (left, right) = (one.assumingMemoryBound(to: UInt32.self), two.assumingMemoryBound(to: UInt32.self))
          for x in 0..<width where left[x] != right[x] {
            if let index = changes.firstIndex(where: { y - $0.top < side && max($0.right, x) - min($0.left, x) < side }) {
              (changes[index].left, changes[index].right) = (min(changes[index].left, x), max(changes[index].right, x))
            } else if changes.count < squares {
              changes.append((y, x, x))
            } else {
              return false
            }
          }
        }
        return true
      }
    }
  }
}

/// What the window showed until it scrolled, was clicked or changed; marks drawn on it share a screenshot.
final class Page {
  /// How large a change, in points, is too small to matter: about twice the pointer, like a blinking text cursor.
  static let trifle: CGFloat = 40
  /// How many of them a page can have and still be the same, like spinners, a timer and the clock.
  static let trifles = 8

  /// From before its first mark, or when the message was sent if it has none.
  var image: CGImage? { didSet { taken = Date() } }
  private(set) var taken = Date()
  var url: String?
  /// The height of the window's tabs and toolbars, which are left out of the screenshot.
  var header: CGFloat = 0
  let title: String
  let size: CGSize
  init(_ target: Target) { (title, size) = (target.title, target.frame.size) }
}

final class Mark: @unchecked Sendable {
  var number: Int
  let page: Page
  var strokes: [[CGPoint]] = []
  /// Which strokes are boxes, drawn with ⇧ from one corner to the opposite one.
  var boxes: Set<Int> = []
  /// Where straight lines end, for others to be added there, like the head of an arrow.
  var ends: [CGPoint] = []
  var under = ""
  /// Its lines, then its number.
  var layers: [CALayer] = []
  var ended = Date()
  init(number: Int, page: Page) { (self.number, self.page) = (number, page) }

  var box: CGRect {
    let points = strokes.joined()
    let (xs, ys) = (points.map(\.x), points.map(\.y))
    return CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
  }

  /// Whether it is a click rather than a line.
  static func isDot(_ stroke: [CGPoint]) -> Bool {
    let xs = stroke.map(\.x), ys = stroke.map(\.y)
    return xs.max()! - xs.min()! < 6 && ys.max()! - ys.min()! < 6
  }

  var path: CGPath {
    let path = CGMutablePath()
    for (index, stroke) in strokes.enumerated() {
      if Self.isDot(stroke) {
        path.addEllipse(in: CGRect(x: stroke[0].x - 14, y: stroke[0].y - 14, width: 28, height: 28))
        continue
      }
      if boxes.contains(index) {
        path.addLines(between: stroke)
        path.closeSubpath()
        continue
      }
      path.move(to: stroke[0])
      for (point, next) in zip(stroke.dropFirst(), stroke.dropFirst(2)) {
        path.addQuadCurve(to: CGPoint(x: (point.x + next.x) / 2, y: (point.y + next.y) / 2), control: point)
      }
      path.addLine(to: stroke.last!)
    }
    return path
  }

  /// Whether it is about the window's tabs or toolbars, rather than just reaching into them.
  var isOnHeader: Bool { box.midY > page.size.height - page.header }

  var isShown: Bool { layers.first?.superlayer != nil }

  func hide() { layers.forEach { $0.removeFromSuperlayer() } }

  @MainActor func draw(scale: CGFloat, below header: CGFloat = 0) -> [CALayer] {
    let (layer, top) = (CALayer(), CALayer())
    for layer in [layer, top] { layer.frame = CGRect(origin: .zero, size: page.size) }
    // Later marks must not cover it.
    top.zPosition = 1
    let badge = Badge.layer(number, scale: scale)
    let start = strokes[0][0]
    let path = path
    for (color, width) in [(CGColor(gray: 1, alpha: 0.9), 5.0), (Badge.color(number).color, 3.0)] {
      let line = CAShapeLayer()
      (line.path, line.strokeColor, line.fillColor, line.lineWidth) = (path, color, nil, width)
      (line.lineCap, line.lineJoin) = (.round, .round)
      layer.addSublayer(line)
    }
    let half = badge.bounds.width / 2 + 2
    badge.position = CGPoint(
      x: min(max(start.x, half), page.size.width - half), y: min(max(start.y, half), page.size.height - header - half))
    (badge.borderColor, badge.borderWidth) = (CGColor(gray: 1, alpha: 0.9), 1.5)
    top.addSublayer(badge)
    return [layer, top]
  }
}
