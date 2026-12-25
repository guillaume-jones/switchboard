import AVFoundation

/// Listens to the default microphone, whichever that is.
@MainActor final class Microphone {
  private var engine: AVAudioEngine?
  private let onSound: @MainActor ([Float]) -> Void
  /// Told what is wrong, or nil once it works.
  private let onChange: @MainActor (String?) -> Void

  init(onSound: @escaping @MainActor ([Float]) -> Void, onChange: @escaping @MainActor (String?) -> Void) {
    (self.onSound, self.onChange) = (onSound, onChange)
    AVCaptureDevice.requestAccess(for: .audio) { granted in
      DispatchQueue.main.async { [self] in
        guard granted else { return onChange("Allow Microphone in System Settings > Privacy & Security") }
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { [weak self] change in
          let changed = change.object as? AVAudioEngine
          MainActor.assumeIsolated { if let self, self.engine === changed { self.open() } }
        }
        open()
      }
    }
  }

  private func open() {
    engine?.stop()
    engine = AVAudioEngine()
    do {
      try start(engine!)
      onChange(nil)
    } catch {
      engine = nil
      onChange("Microphone failed: \(error.localizedDescription)")
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.open() }
    }
  }

  private func start(_ engine: AVAudioEngine) throws {
    let source = engine.inputNode.outputFormat(forBus: 0)
    let wanted = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1, interleaved: false)!
    guard source.sampleRate > 0, let converter = AVAudioConverter(from: source, to: wanted) else { throw Failure("none is connected") }
    engine.inputNode.installTap(onBus: 0, bufferSize: 4800, format: source) { [onSound] buffer, _ in
      let capacity = AVAudioFrameCount(Double(buffer.frameLength) * wanted.sampleRate / source.sampleRate) + 16
      guard let converted = AVAudioPCMBuffer(pcmFormat: wanted, frameCapacity: capacity) else { return }
      var given = false
      converter.convert(to: converted, error: nil) { _, status in
        status.pointee = given ? .noDataNow : .haveData
        defer { given = true }
        return given ? nil : buffer
      }
      let samples = Array(UnsafeBufferPointer(start: converted.floatChannelData![0], count: Int(converted.frameLength)))
      DispatchQueue.main.async { MainActor.assumeIsolated { onSound(samples) } }
    }
    try engine.start()
  }
}
