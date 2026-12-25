import AppKit

/// Takes clicks and drags over a window before its app gets them, but unlike a panel over it, leaves it the scrolling.
@MainActor final class Clicks {
  var isTaking = false { didSet { update() } }

  private var tap: CFMachPort?
  /// Whether a button pressed over the window is still down, whose release must be taken too.
  private var isDown = false
  private let panel: NSPanel
  private let onEvent: (NSEvent) -> Void

  /// Takes those that `panel` would, if it did not ignore the mouse. They have no window, so they are located on the screen.
  init(over panel: NSPanel, onEvent: @escaping (NSEvent) -> Void) {
    (self.panel, self.onEvent) = (panel, onEvent)
    let types: [CGEventType] = [.leftMouseDown, .leftMouseDragged, .leftMouseUp, .rightMouseDown, .rightMouseDragged, .rightMouseUp]
    tap = CGEvent.tapCreate(
      tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap, eventsOfInterest: types.reduce(0) { $0 | 1 << $1.rawValue },
      callback: { _, type, event, this in
        let isTaken = MainActor.assumeIsolated { Unmanaged<Clicks>.fromOpaque(this!).takeUnretainedValue().take(type, event) }
        return isTaken ? nil : Unmanaged.passUnretained(event)
      }, userInfo: Unmanaged.passUnretained(self).toOpaque())
    guard let tap else { return }
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
    update()
  }

  func close() {
    if let tap { CFMachPortInvalidate(tap) }
    tap = nil
  }

  private func update() {
    if let tap { CGEvent.tapEnable(tap: tap, enable: isTaking || isDown) }
  }

  private func take(_ type: CGEventType, _ event: CGEvent) -> Bool {
    // macOS turns it off if an answer ever takes too long.
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      update()
      return false
    }
    guard let event = NSEvent(cgEvent: event) else { return false }
    if type == .leftMouseDown || type == .rightMouseDown { isDown = isTaking && isOnTop(at: event.locationInWindow) }
    guard isDown else { return false }
    if type == .leftMouseUp || type == .rightMouseUp {
      isDown = false
      update()
    }
    onEvent(event)
    return true
  }

  private func isOnTop(at point: CGPoint) -> Bool {
    guard panel.frame.contains(point) else { return false }
    let hit = CGWindowID(NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0))
    let window = (CGWindowListCopyWindowInfo(.optionIncludingWindow, hit) as? [[String: Any]])?.first
    return (window?[kCGWindowLayer as String] as? Int ?? 0) < panel.level.rawValue
  }
}
