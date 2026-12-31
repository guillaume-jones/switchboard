// whiteboard say <text>: speaks to the user during a session, for the agent (files/say).
// whiteboard <Whisper model> <voice detection model> <voice folder> <words to expect, one per line> <manual|auto>
// <folder for screenshots> <delivery command>...: draw and talk over a window or screen. Messages are sent on ⌃↩ or "whiteboard send", or by
// themselves after a pause; ⌃↩ with nothing to send switches between the two. Each is given to the delivery command on
// its input. Prints how it ended as {"outcome", "summary"}.
import AppKit

func end(_ outcome: String, _ summary: String) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: ["outcome": outcome, "summary": summary])
  print(String(decoding: data, as: UTF8.self))
  fflush(stdout)
  // Without unloading the speech library, which would crash a transcription under way.
  _exit(outcome == "success" ? 0 : 1)
}

let arguments = CommandLine.arguments
if arguments.count > 1, arguments[1] == "say" {
  guard let problem = Say.send(arguments.dropFirst(2).joined(separator: " ")) else { exit(0) }
  FileHandle.standardError.write(Data("\(problem)\n".utf8))
  exit(1)
}
guard arguments.count > 7 else { end("failure", "usage: whiteboard <model> <detector> <voice> <words> <manual|auto> <folder> <delivery command>...") }
signal(SIGPIPE, SIG_IGN)
NSApplication.shared.setActivationPolicy(.accessory)

let screen = CGRequestScreenCaptureAccess()
let accessibility = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
let missing = [screen ? nil : "Screen Recording", accessibility ? nil : "Accessibility"].compactMap { $0 }
guard missing.isEmpty else {
  end("failure", "Allow \(missing.joined(separator: " and ")) in System Settings > Privacy & Security, then try again")
}

var whiteboard: Whiteboard?

@MainActor func close(_ outcome: String, _ summary: String) {
  guard let whiteboard else { end(outcome, summary) }
  whiteboard.close { problem in
    if let problem { end("failure", "Not sent: \(problem)") }
    end(outcome, summary)
  }
}

let terminated = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signal(SIGTERM, SIG_IGN)
terminated.setEventHandler {
  MainActor.assumeIsolated { close("success", "Stopped") }
}
terminated.resume()

// Loads while the window is picked.
let speech = Speech(
  model: arguments[1], detector: arguments[2],
  vocabulary: arguments[4].split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
  automatic: arguments[5] == "auto")

var picker: Picker?
MainActor.assumeIsolated {
  picker = Picker { target in
    guard let target else { end("success", "Cancelled") }
    let agent = Settings.agentSpeaks ? Agent(voice: arguments[3], detector: arguments[2]) : nil
    let outbox = Outbox(
      folder: URL(fileURLWithPath: arguments[6]), command: Array(arguments.dropFirst(7)),
      introduction: agent == nil || Settings.isIntroduced ? nil : Say.introduction)
    whiteboard = Whiteboard(target: target, speech: speech, agent: agent, outbox: outbox) { close($0, $1) }
    whiteboard?.openMicrophone()
  }
}
NSApplication.shared.run()
