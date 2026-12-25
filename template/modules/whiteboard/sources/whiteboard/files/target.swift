import AppKit
import ScreenCaptureKit

struct Target {
  /// Of the window in front, if it is a whole screen.
  let id: CGWindowID
  let pid: pid_t
  let frame: CGRect
  let title: String
  /// Set if it is a whole screen instead of a window.
  var display: CGDirectDisplayID?

  static func screen(_ display: CGDirectDisplayID) -> Target {
    let frame = CGDisplayBounds(display)
    let front = front(in: frame)
    let title = front.map { $0.title.isEmpty ? "" : ", with \"\($0.title)\" in front" } ?? ""
    return Target(id: front?.id ?? kCGNullWindowID, pid: 0, frame: frame, title: "the whole screen" + title, display: display)
  }

  static var onScreen: [Target] { list([.optionOnScreenOnly, .excludeDesktopElements]) }

  /// The window in front on a screen, leaving out popups.
  static func front(in screen: CGRect) -> Target? {
    onScreen.first { $0.frame.intersects(screen) && $0.frame.width > 150 && $0.frame.height > 150 }
  }

  /// How it is now, or nil if it does not show.
  var current: Target? {
    guard let display else { return Target.list(.optionIncludingWindow, id: id).first }
    return CGDisplayIsOnline(display) != 0 ? .screen(display) : nil
  }

  static func list(_ options: CGWindowListOption, id: CGWindowID = kCGNullWindowID) -> [Target] {
    let windows = CGWindowListCopyWindowInfo(options, id) as? [[String: Any]] ?? []
    return windows.compactMap { window in
      guard window[kCGWindowLayer as String] as? Int == 0, window[kCGWindowAlpha as String] as? Double != 0,
        window[kCGWindowIsOnscreen as String] as? Bool == true, let pid = window[kCGWindowOwnerPID as String] as? pid_t,
        pid != getpid(), let id = window[kCGWindowNumber as String] as? CGWindowID,
        let bounds = window[kCGWindowBounds as String], let frame = CGRect(dictionaryRepresentation: bounds as! CFDictionary)
      else { return nil }
      return Target(id: id, pid: pid, frame: frame, title: window[kCGWindowName as String] as? String ?? "")
    }
  }

  /// The window with the app's popups over it, like tooltips and menus, which are windows too.
  @MainActor func screenshot() async -> CGImage? {
    guard let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true) else { return nil }
    if let display {
      guard let screen = content.displays.first(where: { $0.displayID == display }) else { return nil }
      let own = content.windows.filter { $0.owningApplication?.processID == getpid() }
      return await Target.capture(SCContentFilter(display: screen, excludingWindows: own), frame.size)
    }
    guard let window = content.windows.first(where: { $0.windowID == id })
    else { return nil }
    let above = CGWindowListCopyWindowInfo(.optionOnScreenAboveWindow, id) as? [[String: Any]] ?? []
    let ids = above.compactMap { $0[kCGWindowNumber as String] as? CGWindowID }
    let popups = content.windows.filter {
      ids.contains($0.windowID) && $0.owningApplication?.processID == pid && $0.frame.intersects(window.frame)
    }
    if !popups.isEmpty, let display = content.displays.first(where: { $0.frame.contains(window.frame) }) {
      let part = window.frame.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
      return await Target.capture(SCContentFilter(display: display, including: [window] + popups), window.frame.size, part)
    }
    return await Target.capture(SCContentFilter(desktopIndependentWindow: window), window.frame.size)
  }

  @MainActor private static func capture(_ filter: SCContentFilter, _ size: CGSize, _ part: CGRect? = nil) async -> CGImage? {
    let configuration = SCStreamConfiguration()
    if let part { configuration.sourceRect = part }
    configuration.width = Int(size.width * CGFloat(filter.pointPixelScale))
    configuration.height = Int(size.height * CGFloat(filter.pointPixelScale))
    configuration.showsCursor = false
    return try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
  }
}
