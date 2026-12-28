import AppKit

/// Writes messages for the chat, with screenshots of the pages they are about, and delivers them one after the other.
@MainActor final class Outbox {
  private let folder: URL
  private let command: [String]
  /// What to tell the agent with the first message, until that is delivered.
  private let introduction: String?
  private var isIntroduced = false
  private let queue = DispatchQueue(label: "deliveries")
  /// How many screenshots there are in the folder.
  private var images = 0
  /// The last screenshot sent of what was then the current page.
  private var shown: CGImage?
  /// The address of the last screenshot sent, if it had one.
  private var lastURL: String?

  /// `command` is given each message on its input, and prints what went wrong if it fails.
  init(folder: URL, command: [String], introduction: String?) {
    (self.folder, self.command, self.introduction) = (folder, command, introduction)
  }

  /// Calls `done` once the message is delivered, with what went wrong if it was not.
  func deliver(_ text: String, _ marks: [Mark], _ current: Page, done: @escaping @MainActor (_ error: String?) -> Void) {
    let (message, screenshots) = compose(text, marks, current)
    queue.async { [self, command] in
      let error = Self.save(screenshots) ?? Self.run(command, message)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          if error != nil { (self.shown, self.lastURL, self.isIntroduced) = (nil, nil, false) }
          done(error)
        }
      }
    }
  }

  /// The message for the chat, and the screenshots it names with where to save them.
  private func compose(_ text: String, _ marks: [Mark], _ current: Page) -> (String, [(URL, CGImage)]) {
    var lines = [text, ""]
    if !marks.isEmpty {
      // Markdown needs the empty lines.
      lines += ["---", "Drawn on the window:", ""]
      lines += marks.map { "\($0.number). \(Badge.color($0.number).name.capitalized): \($0.under)" }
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
      let which = pages.count > 1 && !drawn.isEmpty ? " with \(drawn.map { Transcript.tag($0.number) }.joined(separator: " "))" : ""
      let source = page.url != nil && page.url == lastURL ? "same website" : page.url ?? page.title
      lastURL = page.url
      lines.append("Screenshot\(which) of \(source): \(url.path)")
      screenshots.append((url, crop(drawn.isEmpty ? image : annotate(image, drawn), of: page, with: drawn)))
    }
    if isShown { lines.append("Screenshot: same as previous.") }
    if let introduction, !isIntroduced { lines += ["", introduction] }
    isIntroduced = true
    return (lines.joined(separator: "\n"), screenshots)
  }

  /// Whether a page differs too little from the last screenshot sent to send another.
  private func looksAsShown(_ page: Page) -> Bool {
    guard let image = page.image, let shown else { return false }
    let scale = CGFloat(image.width) / page.size.width
    return image.isLike(shown, within: Int(Page.trifle * scale), below: Int(page.header * scale))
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

  /// At most 1000 pixels on its shortest side.
  nonisolated private static func downscale(_ image: CGImage) -> CGImage {
    let scale = 1000 / CGFloat(min(image.width, image.height))
    guard scale < 1 else { return image }
    let (width, height) = (Int((CGFloat(image.width) * scale).rounded()), Int((CGFloat(image.height) * scale).rounded()))
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()!
  }

  /// Returns what went wrong, if anything.
  nonisolated private static func save(_ screenshots: [(URL, CGImage)]) -> String? {
    for (url, image) in screenshots {
      guard let data = NSBitmapImageRep(cgImage: downscale(image)).representation(using: .png, properties: [:]) else { return "could not make a screenshot" }
      do { try data.write(to: url) } catch { return "could not save a screenshot: \(error.localizedDescription)" }
    }
    return nil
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
    if process.terminationStatus == 0 { return nil }
    return said.isEmpty ? "delivery failed" : said.trimmingCharacters(in: .whitespacesAndNewlines)
  }
}
