import AppKit

/// The number of a mark, on a disc of its colour.
enum Badge {
  static let size: CGFloat = 17

  /// Bright enough to stand out on any page, dark enough for a white number, and each unlike the one before.
  private static let colors: [(name: String, hex: Int)] = [
    ("red", 0xff214d), ("blue", 0x1a7aff), ("green", 0x0fa34f), ("purple", 0xa23cff), ("orange", 0xf26a00), ("teal", 0x0098a8),
    ("pink", 0xe6259c),
  ]

  static func color(_ number: Int) -> (name: String, color: CGColor) {
    let (name, hex) = colors[(number - 1) % colors.count]
    return (name, NSColor(hex: hex).cgColor)
  }

  static func layer(_ number: Int, scale: CGFloat) -> CALayer {
    let font = NSFont.systemFont(ofSize: number > 99 ? 8 : number > 9 ? 10 : 11, weight: .bold)
    let text = NSAttributedString(string: "\(number)", attributes: [.font: font, .foregroundColor: NSColor.white])
    let label = CATextLayer()
    label.string = text
    label.contentsScale = scale
    label.frame = CGRect(
      x: (size - text.size().width) / 2, y: (size - text.size().height) / 2 + font.rise(toCentre: font.capHeight),
      width: text.size().width + 1, height: text.size().height)

    let badge = CALayer()
    badge.bounds.size = CGSize(width: size, height: size)
    badge.backgroundColor = color(number).color
    badge.cornerRadius = size / 2
    badge.addSublayer(label)
    return badge
  }
}

extension NSColor {
  convenience init(hex: Int, alpha: CGFloat = 1) {
    let part = { (shift: Int) in CGFloat(hex >> shift & 0xff) / 255 }
    self.init(srgbRed: part(16), green: part(8), blue: part(0), alpha: alpha)
  }
}

extension NSFont {
  /// How far to move a line of text up for its letters, which are so high, to be centred instead of the line.
  func rise(toCentre height: CGFloat) -> CGFloat { (ascender - descender) / 2 - (height / 2 - descender) }
}
