import AVFoundation

/// How loud a voice is, from 0 to 1.
func loudness(of samples: UnsafeBufferPointer<Float>) -> Float {
  let power = samples.reduce(0) { $0 + $1 * $1 } / Float(max(samples.count, 1))
  return min(1, max(0, (10 * log10(power + 1e-9) + 50) / 42))
}

/// Listens to the default microphone, whichever that is.
@MainActor final class Microphone {
  private var engine: AVAudioEngine?
  /// Given sound with when it began, by `CACurrentMediaTime`.
  private let onSound: @MainActor ([Float], Double) -> Void
  /// Told what is wrong, or nil once it works.
  private let onChange: @MainActor (String?) -> Void

  init(onSound: @escaping @MainActor ([Float], Double) -> Void, onChange: @escaping @MainActor (String?) -> Void) {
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
    engine.inputNode.installTap(onBus: 0, bufferSize: 4800, format: source) { [onSound] buffer, time in
      let capacity = AVAudioFrameCount(Double(buffer.frameLength) * wanted.sampleRate / source.sampleRate) + 16
      guard let converted = AVAudioPCMBuffer(pcmFormat: wanted, frameCapacity: capacity) else { return }
      var given = false
      converter.convert(to: converted, error: nil) { _, status in
        status.pointee = given ? .noDataNow : .haveData
        defer { given = true }
        return given ? nil : buffer
      }
      let samples = Array(UnsafeBufferPointer(start: converted.floatChannelData![0], count: Int(converted.frameLength)))
      DispatchQueue.main.async { MainActor.assumeIsolated { onSound(samples, AVAudioTime.seconds(forHostTime: time.hostTime)) } }
    }
    try engine.start()
  }
}
