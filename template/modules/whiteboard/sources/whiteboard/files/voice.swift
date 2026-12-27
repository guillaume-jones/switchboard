import AVFoundation

/// Turns text into speech on this Mac with Kokoro, several times faster than it is spoken.
final class Voice: @unchecked Sendable {
  /// The place of af_heart, its best American voice, in voices.bin.
  private static let heart: Int32 = 3

  /// More threads than these make it slower.
  private static let fastCores: Int32 = {
    var (count, size) = (Int32(4), MemoryLayout<Int32>.size)
    sysctlbyname("hw.perflevel0.physicalcpu", &count, &size, nil, 0)
    return min(8, count)
  }()

  private let folder: String
  private let queue = DispatchQueue(label: "voice", qos: .userInitiated)
  private var model: OpaquePointer?

  init(folder: String) { self.folder = folder }

  /// Loads its model, which takes a third of a second and 700 MB. Any problem shows once it has to speak.
  func prepare() { queue.async { [self] in _ = try? load() } }

  /// Gives the sound sentence by sentence, each as soon as it is made, then what went wrong, if anything.
  func speak(_ text: String, onSound: @escaping @MainActor (AVAudioPCMBuffer) -> Void, done: @escaping @MainActor (Error?) -> Void) {
    queue.async { [self] in
      let result = Result { try make(text) { sound in DispatchQueue.main.async { MainActor.assumeIsolated { onSound(sound) } } } }
      DispatchQueue.main.async { MainActor.assumeIsolated { if case .failure(let error) = result { done(error) } else { done(nil) } } }
    }
  }

  private func load() throws -> OpaquePointer {
    if let model { return model }
    // A newer library could lay out its structures differently from voice.h.
    let version = String(cString: SherpaOnnxGetVersionStr())
    guard version == VOICE_VERSION else { throw Failure("voice.h is for version \(VOICE_VERSION), not \(version)") }
    // The library ends the program if one is missing.
    let files = ["model.onnx", "voices.bin", "tokens.txt", "espeak-ng-data"].map { "\(folder)/\($0)" }
    guard files.allSatisfy(FileManager.default.fileExists) else { throw Failure("it is still being downloaded, or could not be") }
    let paths = files.map { UnsafePointer(strdup($0)) }
    var config = SherpaOnnxOfflineTtsConfig()
    (config.model.kokoro.model, config.model.kokoro.voices) = (paths[0], paths[1])
    (config.model.kokoro.tokens, config.model.kokoro.data_dir) = (paths[2], paths[3])
    config.model.kokoro.lang = UnsafePointer(strdup("en-us"))
    config.model.kokoro.length_scale = 1
    config.model.num_threads = Self.fastCores
    config.model.provider = UnsafePointer(strdup("cpu"))
    config.max_num_sentences = 1
    model = SherpaOnnxCreateOfflineTts(&config)
    guard let model else { throw Failure("its model could not be loaded") }
    return model
  }

  private func make(_ text: String, onSound: @escaping (AVAudioPCMBuffer) -> Void) throws {
    let model = try load()
    var options = SherpaOnnxGenerationConfig()
    (options.sid, options.speed, options.silence_scale) = (Self.heart, 1, 0.2)
    let sentences = Sentences(onSound: onSound)
    let audio = withExtendedLifetime(sentences) {
      SherpaOnnxOfflineTtsGenerateWithConfig(model, text, &options, { samples, count, progress, sentences in
        let sentences = Unmanaged<Sentences>.fromOpaque(sentences!).takeUnretainedValue()
        sentences.add(UnsafeBufferPointer(start: samples, count: Int(count)), isLast: progress >= 1)
        return 1
      }, Unmanaged.passUnretained(sentences).toOpaque())
    }
    if let audio { SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio) }
    guard sentences.count > 0 else { throw Failure("it made no sound") }
  }
}

/// Passes on sentences without the silence before the first and after the last, so the microphone is ignored no longer than
/// needed.
private final class Sentences {
  private(set) var count = 0
  private let onSound: (AVAudioPCMBuffer) -> Void
  /// Of all of Kokoro's voices.
  private let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!

  init(onSound: @escaping (AVAudioPCMBuffer) -> Void) { self.onSound = onSound }

  func add(_ samples: UnsafeBufferPointer<Float>, isLast: Bool) {
    let isSound = { (sample: Float) in abs(sample) > 0.005 }
    guard let first = samples.firstIndex(where: isSound), let last = samples.lastIndex(where: isSound) else { return }
    let part = (count == 0 ? first : 0)...(isLast ? last : samples.count - 1)
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(part.count)) else { return }
    buffer.frameLength = buffer.frameCapacity
    buffer.floatChannelData![0].update(from: samples.baseAddress! + part.lowerBound, count: part.count)
    count += 1
    onSound(buffer)
  }
}
