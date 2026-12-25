import AppKit
import Carbon.HIToolbox

/// Highlights the window under the pointer until one is clicked, or the whole screen while it is in the menu bar.
@MainActor final class Picker {
  private var panels: [Panel] = []
  private let highlight = CALayer()
  private var timer: Timer?
  private var target: Target?

  init(done: @escaping (Target?) -> Void) {
    highlight.backgroundColor = NSColor.systemBlue.withAlphaComponent(0.2).cgColor
    (highlight.borderColor, highlight.borderWidth, highlight.cornerRadius) = (NSColor.systemBlue.cgColor, 3, 10)
    for screen in NSScreen.screens {
      let panel = Panel(frame: screen.frame)
      panel.takesKeys = true
      panel.level = .screenSaver
      panel.backgroundColor = NSColor(white: 0, alpha: 0.15)
      let hint = NSTextField(labelWithString: "Click the window to draw on, or the menu bar for the whole screen. Escape cancels.")
      hint.font = .systemFont(ofSize: 18, weight: .semibold)
      hint.textColor = .white
      hint.sizeToFit()
      hint.setFrameOrigin(CGPoint(x: (screen.frame.width - hint.frame.width) / 2, y: screen.frame.height - 90))
      panel.contentView!.addSubview(hint)
      panel.onEvent = { [unowned self] event in
        let cancelled = event.type == .keyDown && Int(event.keyCode) == kVK_Escape
        guard cancelled || event.type == .leftMouseDown else { return event.type == .keyDown }
        point()
        let picked = cancelled ? nil : target
        if cancelled || picked != nil {
          timer?.invalidate()
          panels.forEach { $0.orderOut(nil) }
          DispatchQueue.main.async { done(picked) }
        }
        return true
      }
      panel.orderFrontRegardless()
      panels.append(panel)
    }
    panels.first?.makeKey()
    timer = Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.point() } }
  }

  private func point() {
    let mouse = NSEvent.mouseLocation
    // Unlike `contains`, this includes the topmost row.
    let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) }
    // Not every screen has a menu bar.
    if let screen, mouse.y > min(screen.visibleFrame.maxY, screen.frame.maxY - 6) {
      target = .screen(screen.displayID)
    } else {
      target = Target.onScreen.first {
        flipped($0.frame).contains(mouse) && $0.frame.width > 100 && $0.frame.height > 100
      }
    }
    withoutAnimation {
      highlight.removeFromSuperlayer()
      if let target, let panel = panels.first(where: { $0.frame == screen?.frame }) {
        highlight.frame = flipped(target.frame).offsetBy(dx: -panel.frame.minX, dy: -panel.frame.minY)
        panel.contentView!.layer!.addSublayer(highlight)
      }
    }
  }
}
