import Foundation

let sampleRate = 16000

struct Failure: LocalizedError {
  let errorDescription: String?
  init(_ description: String) { errorDescription = description }
}

private func check(_ status: Int32) throws {
  if status != TRANSCRIBE_OK { throw Failure(String(cString: transcribe_status_string(status))) }
}

private func load(_ path: String) throws -> OpaquePointer {
  var model: OpaquePointer?
  try check(transcribe_model_load_file(path, nil, &model))
  return model!
}

/// Finds speech in 16 kHz audio. One at a time per detector.
final class Detector {
  private var session: OpaquePointer?

  init(model: String) throws { try check(transcribe_vad_session_init(load(model), nil, &session)) }

  func speech(in pcm: ArraySlice<Float>, _ adjust: (inout transcribe_vad_params) -> Void) throws -> [Range<Int>] {
    guard !pcm.isEmpty else { return [] }
    var params = transcribe_vad_params()
    transcribe_vad_params_init(&params)
    adjust(&params)
    try check(pcm.withUnsafeBufferPointer { transcribe_vad_run(session, $0.baseAddress, Int32($0.count), &params) })
    var result = transcribe_vad_result()
    transcribe_vad_result_init(&result)
    try check(transcribe_vad_get_result(session, &result))
    return try (0..<result.n_segments).map { index in
      var segment = transcribe_vad_segment()
      transcribe_vad_segment_init(&segment)
      try check(transcribe_vad_get_segment(session, index, &segment))
      return pcm.startIndex + Int(segment.start_sample)..<pcm.startIndex + Int(segment.end_sample)
    }
  }
}

/// Turns speech into text, with the library and models that dictation installed (voice.install). A run takes about half a
/// second however short the speech is.
final class Whisper {
  private static let label = "Glossary:"
  private static let promptTokens = 223

  private let detector: Detector
  private var session: OpaquePointer?
  private var prompt = ""
  private var params = transcribe_run_params()
  private let options = UnsafeMutablePointer<transcribe_whisper_run_ext>.allocate(capacity: 1)

  init(model path: String, detector: String, vocabulary: [String]) throws {
    // A newer library could lay out its structures differently from whisper.h.
    let version = String(cString: transcribe_version())
    guard version == TRANSCRIBE_VERSION else { throw Failure("whisper.h is for version \(TRANSCRIBE_VERSION), not \(version)") }
    self.detector = try Detector(model: detector)
    let model = try load(path)
    try check(transcribe_session_init(model, nil, &session))

    // Without the closing full stop, Whisper copies the list's style and stops punctuating.
    var terms = vocabulary
    while !terms.isEmpty {
      prompt = "\(Self.label) \(terms.joined(separator: ", "))."
      if transcribe_tokenize(model, " \(prompt)", nil, 0).magnitude <= Self.promptTokens { break }
      terms.removeLast()
    }
    if terms.isEmpty { prompt = "" }
    transcribe_whisper_run_ext_init(options)
    if !prompt.isEmpty { options.pointee.initial_prompt = UnsafePointer(strdup(" \(prompt)")) }
    transcribe_run_params_init(&params)
    params.timestamps = 0
    params.language = UnsafePointer(strdup("en"))
    params.family = UnsafeRawPointer(options).assumingMemoryBound(to: transcribe_ext.self)
    // The first run is slower.
    _ = try run([Float](repeating: 0, count: sampleRate))
  }

  func transcribe(_ pcm: ArraySlice<Float>) throws -> String {
    // Whisper invents words for silence and noise, so it only gets the speech.
    let speech = try detector.speech(in: pcm) { ($0.min_silence_ms, $0.speech_pad_ms) = (1000, 200) }.flatMap { pcm[$0] }
    guard !speech.isEmpty else { return "" }
    var text = try run(speech)
    // Whisper sometimes copies the start of the prompt.
    while !prompt.isEmpty, let start = text.range(of: Self.label)?.lowerBound {
      let copied = text[start...].commonPrefix(with: prompt).count
      text.removeSubrange(start..<text.index(start, offsetBy: copied))
    }
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func run(_ speech: [Float]) throws -> String {
    let status = transcribe_run(session, speech, Int32(speech.count), &params)
    // It gave up part way, but keeps what it had.
    if ![TRANSCRIBE_ERR_OUTPUT_TRUNCATED, TRANSCRIBE_ERR_OUTPUT_REPETITION].map({ Int32($0) }).contains(status) { try check(status) }
    return String(cString: transcribe_full_text(session))
  }
}
