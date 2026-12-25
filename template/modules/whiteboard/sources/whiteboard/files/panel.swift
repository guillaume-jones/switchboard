import AppKit

/// Between macOS's two global coordinate systems, with the origin at the top left and at the bottom left.
@MainActor func flipped(_ rect: CGRect) -> CGRect {
  CGRect(x: rect.minX, y: NSScreen.screens[0].frame.maxY - rect.maxY, width: rect.width, height: rect.height)
}

extension NSScreen {
  var displayID: CGDirectDisplayID { deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as! CGDirectDisplayID }
}

final class Panel: NSPanel {
  var onEvent: (NSEvent) -> Bool = { _ in false }
  var takesKeys = false
  static let everywhere: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
  /// Slides with the Space it is shown in.
  static let inSpace: NSWindow.CollectionBehavior = .fullScreenAuxiliary
  override var canBecomeKey: Bool { takesKeys }
  override func sendEvent(_ event: NSEvent) { if !onEvent(event) { super.sendEvent(event) } }

  convenience init(frame: CGRect) {
    self.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    level = .floating
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    hidesOnDeactivate = false
    // Or it would fade out over the window switched to.
    animationBehavior = .none
    isReleasedWhenClosed = false
    collectionBehavior = Self.everywhere
    contentView!.wantsLayer = true
  }

  /// Where it appears, which is elsewhere while its Space slides, or nil while that does not show.
  var seen: CGRect? {
    let window = (CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(windowNumber)) as? [[String: Any]])?.first
    guard let window, window[kCGWindowIsOnscreen as String] as? Bool == true, let bounds = window[kCGWindowBounds as String] else { return nil }
    return CGRect(dictionaryRepresentation: bounds as! CFDictionary).map(flipped)
  }

  /// Without drawing it again if it stays the same size.
  func move(to frame: CGRect) {
    if frame.size == self.frame.size { setFrameOrigin(frame.origin) } else { setFrame(frame, display: true) }
  }
}
