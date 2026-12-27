import AVFoundation

/// Shows what the agent says at once, and speaks it when nobody else does.
///
/// What the microphone hears meanwhile is left out by its time, so that listening resumes with the very end of the sound.
@MainActor final class Agent {
  /// How long nobody must talk first, to not take a breath for a pause.
  private static let lull = sampleRate * 4 / 5
  private static let searchInterval = sampleRate / 10
  /// After so many seconds without a pause it is only shown, as it would come too late.
  private static let patience = 20.0
  /// How many seconds it can still be read after that or after it was spoken.
  private static let reading = 8.0

  let caption = Caption(of: .agent)
  private let voice: Voice
  private let detectorPath: String
  private var detector: Detector?
  private let searching = DispatchQueue(label: "lull", qos: .userInitiated)
  private var isSearching = false
  private var port: CFMessagePort?
  private var onSpeaking: () -> Void = {}
  private var onProblem: (String) -> Void = { _ in }

  /// What to say, with the sentences of its sound made so far that do not play yet.
  private struct Message {
    let text: String
    let since: Double
    var sound: [AVAudioPCMBuffer] = []
    var isComplete = false
  }
  private var next: Message?
  private var spoken: Message?
  /// The last that was heard while it did not speak, up to the length of a lull, and how much of it is new.
  private var recent: [Float] = []
  private var unsearched = 0

  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  /// How many sentences were given to the player and are not over.
  private var playing = 0
  var isSpeaking: Bool { engine != nil }
  /// When it last spoke, by `CACurrentMediaTime`.
  private var began = 0.0
  private var ended = 0.0
  private var expectedEnd = 0.0
  /// How long it is shown.
  private var shownTo = 0.0

  init(voice folder: String, detector: String) { (voice, detectorPath) = (Voice(folder: folder), detector) }

  /// Takes what `whiteboard say` sends. `onSpeaking` is called when it starts and stops to speak.
  func start(onSpeaking: @escaping () -> Void, onProblem: @escaping (String) -> Void) {
    (self.onSpeaking, self.onProblem) = (onSpeaking, onProblem)
    var context = CFMessagePortContext()
    context.info = Unmanaged.passUnretained(self).toOpaque()
    port = CFMessagePortCreateLocal(nil, Say.port, { _, _, data, info in
      guard let data, let info else { return nil }
      let (text, agent) = (String(decoding: data as Data, as: UTF8.self), Unmanaged<Agent>.fromOpaque(info).takeUnretainedValue())
      MainActor.assumeIsolated { agent.say(text) }
      return nil
    }, &context, nil)
    CFMessagePortSetDispatchQueue(port, .main)
  }

  func close() {
    if let port { CFMessagePortInvalidate(port) }
    next = nil
    engine?.stop()
    (engine, player, spoken) = (nil, nil, nil)
  }

  /// Called when it may soon have something to say.
  func prepare() { voice.prepare() }

  private func say(_ text: String) {
    let since = CACurrentMediaTime()
    next = Message(text: text, since: since)
    if !isSpeaking { caption.say(text) }
    voice.speak(text) { [weak self] sound in
      guard let self else { return }
      if spoken?.since == since { return play(sound) }
      guard next?.since == since else { return }
      next!.sound.append(sound)
      lookForPause()
    } done: { [weak self] error in
      guard let self else { return }
      if let error, next?.since == since { return fail(error) }
      if next?.since == since { next!.isComplete = true }
      if spoken?.since == since {
        spoken!.isComplete = true
        finishIfOver(at: CACurrentMediaTime())
      }
    }
  }

  private func fail(_ error: Error) {
    next = nil
    onProblem("The agent has no voice: \(error.localizedDescription)")
  }

  /// Called often, to notice what takes too long.
  func tick(isVisible: Bool) {
    let now = CACurrentMediaTime()
    // Playing can stop without telling, like when headphones are unplugged.
    if isSpeaking, now > expectedEnd { finish(at: now) }
    if let next, now - next.since > Self.patience { self.next = nil }
    if next != nil || isSpeaking || !isVisible { shownTo = now + Self.reading } else if now > shownTo { caption.clear() }
  }

  // MARK: Listening

  /// Leaves out what was heard while the agent spoke.
  func hush(_ samples: [Float], from start: Double) -> [Float] {
    let place = { (time: Double) in Int(min(max(0, (time - start) * Double(sampleRate)), Double(samples.count))) }
    let spoken = place(began)..<place(ended)
    var rest = samples
    rest.replaceSubrange(spoken, with: repeatElement(0, count: spoken.count))
    return rest
  }

  /// Kept even with nothing to say, to know at once if it is quiet.
  func hear(_ samples: [Float]) {
    guard !isSpeaking else { return }
    recent = (recent + samples).suffix(Self.lull)
    unsearched += samples.count
    if unsearched >= Self.searchInterval { lookForPause() }
  }

  /// Speaks if nobody does.
  private func lookForPause() {
    guard next?.sound.isEmpty == false, !isSpeaking, recent.count == Self.lull, !isSearching else { return }
    (isSearching, unsearched) = (true, 0)
    searching.async { [self, recent, detectorPath, detector] in
      let result = Result {
        let detector = try detector ?? Detector(model: detectorPath)
        return (detector, try detector.speech(in: recent[...]) { $0.min_speech_ms = 100 }.isEmpty)
      }
      DispatchQueue.main.async { MainActor.assumeIsolated { self.searched(result) } }
    }
  }

  private func searched(_ result: Result<(Detector, Bool), Error>) {
    isSearching = false
    do {
      let (detector, isQuiet) = try result.get()
      self.detector = detector
      if isQuiet, !isSpeaking, let next { try speak(next) }
    } catch { fail(error) }
  }

  // MARK: Speaking

  private func speak(_ message: Message) throws {
    let (engine, player) = (AVAudioEngine(), AVAudioPlayerNode())
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: message.sound[0].format)
    engine.mainMixerNode.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self] buffer, _ in
      let samples = UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))
      let level = loudness(of: samples)
      DispatchQueue.main.async { MainActor.assumeIsolated { if self?.engine === engine { self?.caption.hear(level) } } }
    }
    try engine.start()
    (next, spoken, self.engine, self.player, playing) = (nil, message, engine, player, 0)
    (began, ended) = (CACurrentMediaTime(), .infinity)
    // Leaves it time to make the next sentence.
    expectedEnd = began + 2
    message.sound.forEach(play)
    player.play()
    onSpeaking()
  }

  /// Plays a sentence after those before it.
  private func play(_ sound: AVAudioPCMBuffer) {
    guard let player else { return }
    playing += 1
    expectedEnd = max(expectedEnd, CACurrentMediaTime() + 2) + Double(sound.frameLength) / sound.format.sampleRate
    player.scheduleBuffer(sound, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      let now = CACurrentMediaTime()
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, self.player === player else { return }
          self.playing -= 1
          self.finishIfOver(at: now)
        }
      }
    }
  }

  private func finishIfOver(at time: Double) {
    if isSpeaking, playing == 0, spoken?.isComplete == true { finish(at: time) }
  }

  private func finish(at time: Double) {
    engine?.stop()
    (engine, player, spoken, ended, recent) = (nil, nil, nil, time, [])
    caption.hear(0)
    if let next { caption.say(next.text) }
    onSpeaking()
  }
}
