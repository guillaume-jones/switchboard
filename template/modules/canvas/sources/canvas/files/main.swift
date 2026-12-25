// canvas <Whisper model> <voice detection model> <words to expect, one per line> <manual|auto> <folder for screenshots>
// <delivery command>...: draw and talk over a window or screen. Messages are sent on ⌃↩ or "canvas send", or by
// themselves after a pause; ⌃↩ with nothing to send switches between the two. Each is given to the delivery command on
// its input. Prints how it ended as {"outcome", "summary"}.
import AppKit
import Carbon.HIToolbox

func end(_ outcome: String, _ summary: String) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: ["outcome": outcome, "summary": summary])
  print(String(decoding: data, as: UTF8.self))
  fflush(stdout)
  // Without unloading the speech library, which would crash a transcription under way.
  _exit(outcome == "success" ? 0 : 1)
}

let arguments = CommandLine.arguments
guard arguments.count > 6 else { end("failure", "usage: canvas <model> <detector> <words> <manual|auto> <folder> <delivery command>...") }
signal(SIGPIPE, SIG_IGN)
NSApplication.shared.setActivationPolicy(.accessory)

let screen = CGRequestScreenCaptureAccess()
let accessibility = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
let missing = [screen ? nil : "Screen Recording", accessibility ? nil : "Accessibility"].compactMap { $0 }
guard missing.isEmpty else {
  end("failure", "Allow \(missing.joined(separator: " and ")) in System Settings > Privacy & Security, then try again")
}

var canvas: Canvas?
let terminated = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signal(SIGTERM, SIG_IGN)
terminated.setEventHandler {
  MainActor.assumeIsolated { canvas?.close() }
  end("success", "Stopped")
}
terminated.resume()

var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
InstallEventHandler(
  GetEventDispatcherTarget(),
  { _, event, _ in
    var id = EventHotKeyID()
    GetEventParameter(
      event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
    if let hotKey = HotKey(rawValue: id.id) { MainActor.assumeIsolated { canvas?.pressed(hotKey) } }
    return noErr
  }, 1, &pressed, nil, nil)

// Loads while the window is picked.
let speech = Speech(
  model: arguments[1], detector: arguments[2],
  vocabulary: arguments[3].split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
  automatic: arguments[4] == "auto")

var picker: Picker?
MainActor.assumeIsolated {
  picker = Picker { target in
    guard let target else { end("success", "Cancelled") }
    canvas = Canvas(target: target, speech: speech, folder: URL(fileURLWithPath: arguments[5]), deliver: Array(arguments.dropFirst(6))) {
      canvas?.close()
      end($0, $1)
    }
    canvas?.openMicrophone()
  }
}
NSApplication.shared.run()
