import AppKit
import ScreenCaptureKit

/// Listens to what Zoom plays, which is everyone else in the meeting, whenever Zoom is open.
@MainActor final class Zoom: NSObject, SCStreamOutput, SCStreamDelegate {
  private var stream: SCStream?
  private var processes: Set<pid_t> = []
  /// Heard, but not mixed yet.
  private var waiting: [Float] = []
  private var following: Task<Void, Never>?
  /// Told what is wrong, or nil once it works.
  private let onChange: @MainActor (String?) -> Void

  init(onChange: @escaping @MainActor (String?) -> Void) {
    self.onChange = onChange
    super.init()
    following = Task { [weak self] in
      while !Task.isCancelled {
        await self?.follow()
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  func close() {
    following?.cancel()
    stop()
  }

  /// Adds what Zoom played to what the microphone heard meanwhile.
  func mix(into samples: [Float]) -> [Float] {
    // The two clocks drift apart, and the microphone can stop for a while.
    if waiting.count > samples.count + sampleRate { waiting.removeFirst(waiting.count - samples.count) }
    var mixed = samples
    let count = min(samples.count, waiting.count)
    for index in 0..<count { mixed[index] = max(-1, min(1, mixed[index] + waiting[index])) }
    waiting.removeFirst(count)
    return mixed
  }

  /// Zoom can open, quit or start a helper at any time.
  private func follow() async {
    let isZoom = { (id: String?) in id?.hasPrefix("us.zoom.") == true }
    let running = Set(NSWorkspace.shared.runningApplications.filter { isZoom($0.bundleIdentifier) }.map(\.processIdentifier))
    guard running != processes || stream == nil && !running.isEmpty else { return }
    stop()
    guard !running.isEmpty else { return }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
      let apps = content.applications.filter { isZoom($0.bundleIdentifier) }
      guard !apps.isEmpty, let display = content.displays.first, !Task.isCancelled else { return }
      let configuration = SCStreamConfiguration()
      configuration.capturesAudio = true
      configuration.sampleRate = sampleRate
      configuration.channelCount = 1
      // There is no stream without video, so as little of it as possible.
      (configuration.width, configuration.height) = (2, 2)
      configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
      let started = SCStream(filter: SCContentFilter(display: display, including: apps, exceptingWindows: []), configuration: configuration, delegate: self)
      try started.addStreamOutput(self, type: .audio, sampleHandlerQueue: .main)
      try await started.startCapture()
      guard !Task.isCancelled else { return started.stopCapture { _ in } }
      (stream, processes) = (started, running)
      onChange(nil)
    } catch {
      if !Task.isCancelled { onChange("Cannot hear Zoom: \(error.localizedDescription)") }
    }
  }

  private func stop() {
    stream?.stopCapture { _ in }
    (stream, processes, waiting) = (nil, [], [])
  }

  nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    let samples = try? buffer.withAudioBufferList { list, _ in list.first.map { Array(UnsafeBufferPointer<Float>($0)) } }
    guard let samples = samples ?? nil else { return }
    MainActor.assumeIsolated { waiting += samples }
  }

  nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
    DispatchQueue.main.async { MainActor.assumeIsolated { if self.stream === stream { self.stop() } } }
  }
}
