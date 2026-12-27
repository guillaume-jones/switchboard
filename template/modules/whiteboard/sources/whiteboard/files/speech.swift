import Foundation

/// Turns speech, and the marks drawn during it, into text with each mark as [n] where its drawing began.
///
/// Audio is gathered in a take. It ends with the phrase, a command or an undo, or when it gets too long, and the next one
/// starts at once, while the last words of those that ended are still being transcribed.
///
/// All state belongs to `queue`. Transcribing takes long enough to miss a pause, so it has a queue of its own and listening
/// never waits for it.
final class Speech: @unchecked Sendable {
  enum Event {
    case ready
    /// Whether someone started to talk, or it turned out to be no words.
    case hearing(Bool)
    /// The text so far, as it is spoken.
    case preview(String)
    /// The text left after taking some back.
    case undone(String)
    /// In how many seconds the phrase ends if it stays quiet, or nil if it no longer will.
    case ending(Double?)
    case phrase(String)
    /// Already taken out of the text.
    case command(Command)
    case failed(String)
  }

  private let hasCommands = Settings.hasVoiceCommands

  // All in samples.

  /// The silence that ends a phrase, or one whose sentence has no end yet.
  private static let pause = sampleRate * 2
  private static let unfinishedPause = sampleRate * 4
  /// Quiet too short to say anything about sending.
  private static let breath = sampleRate * 2 / 5
  /// The quiet that ends a command, and how much of its last word can be missing from the audio it was found in.
  private static let commandPause = sampleRate / 4
  private static let commandTail = sampleRate / 4
  /// How often to look for speech, and how far back.
  private static let searchInterval = sampleRate / 5
  private static let searchLength = sampleRate * 2
  /// The sound kept from before someone talks, as the start of a word can go unnoticed.
  private static let leadIn = sampleRate / 2
  /// How often to transcribe what is being said, as each run fills the GPU for half a second.
  private static let previewInterval = sampleRate * 2
  /// How much speech the first words wait for, even if a pause comes sooner: from less, Whisper guesses.
  private static let opening = sampleRate / 2
  /// Whisper only applies the vocabulary to its first 30 s, so longer speech is cut before that, at its quietest point.
  private static let longestTake = sampleRate * 28
  private static let earliestCut = sampleRate * 18
  /// Less speech than this is no command, and not worth filling the GPU for.
  private static let shortestCommand = sampleRate * 2 / 5
  /// How long to wait for a pause before looking for a command in what is said while muted.
  private static let longestAside = sampleRate * 10

  /// Whether a pause ends a phrase, rather than only `end`.
  private(set) var automatic: Bool
  private var onEvent: @MainActor (Event) -> Void = { _ in }
  private let queue = DispatchQueue(label: "speech", qos: .userInitiated)
  private let transcribing = DispatchQueue(label: "transcribing", qos: .userInitiated)
  private var whisper: Whisper!
  private var detector: Detector!
  private var isTranscribing = false
  private var failure: String?

  private var take = Take(earlier: "")
  /// Takes that ended, oldest first, each waiting for its last words.
  private var ended: [Take] = []
  /// What is said while muted, only to find commands in it.
  private var aside = Take(earlier: "")
  private var isHeld = false
  /// Where in the take the phrase ends if it stays quiet.
  private var phraseEnd: Int?

  /// Loads the models, which takes about a second. What happens meanwhile waits its turn.
  init(model: String, detector path: String, vocabulary: [String], automatic: Bool) {
    self.automatic = automatic
    perform { [self] in
      detector = try Detector(model: path)
      whisper = try Whisper(model: model, detector: path, vocabulary: vocabulary)
    }
  }

  func start(onEvent: @escaping @MainActor (Event) -> Void) {
    queue.async { [self] in
      self.onEvent = onEvent
      emit(failure.map(Event.failed) ?? .ready)
    }
  }

  private func perform(_ step: @escaping () throws -> Void) {
    queue.async { [self] in
      guard failure == nil else { return }
      do { try step() } catch {
        failure = "Dictation failed: \(error.localizedDescription)"
        emit(.failed(failure!))
      }
    }
  }

  private func emit(_ event: Event) {
    DispatchQueue.main.async { [onEvent] in MainActor.assumeIsolated { onEvent(event) } }
  }

  // MARK: What happens, in order

  func hear(_ samples: [Float]) {
    perform { [self] in
      // However long it is muted, only enough silence to finish the last word.
      if isHeld && take.quiet >= sampleRate && samples.allSatisfy({ $0 == 0 }) { return }
      take.pcm += samples
      let isPhraseOver = phraseEnd.map { take.pcm.count >= $0 } ?? false
      if take.pcm.count - take.searchedTo >= Self.searchInterval || isPhraseOver { try listen() }
    }
  }

  func mark(_ number: Int) {
    perform { [self] in
      try findSpeech(in: take)
      take.marks.append(Take.Mark(number: number, at: take.pcm.count, before: take.isTranscribed ? take.words : nil))
      preview()
      transcribeNext()
    }
  }

  /// Takes back a mark with its clause and all after it, or everything.
  func undo(_ number: Int?) {
    perform { [self] in
      if let index = take.marks.firstIndex(where: { $0.number == number }) {
        take.cut(after: index)
      } else if number == nil {
        (take.marks, take.words, take.hasSpeech) = ([], "", false)
      }
      endTake { [self] text in
        let left = number.map { Transcript.takeBack($0, from: text) } ?? ""
        emit(.undone(left))
        return left
      }
    }
  }

  /// Nothing ends by itself while held.
  func hold(_ hold: Bool) {
    perform { [self] in
      isHeld = hold
      aside = Take(earlier: "")
      restartPause()
    }
  }

  func setAutomatic(_ automatic: Bool) {
    perform { [self] in
      self.automatic = automatic
      restartPause()
    }
  }

  /// Ends the phrase now.
  func end() { perform { [self] in endPhrase() } }

  // MARK: Listening

  private func listen() throws {
    try findSpeech(in: take)
    if take.hasSpeech {
      if take.pcm.count >= Self.longestTake { splitTake() }
    } else if let earlier = take.earlier, earlier.isEmpty || !automatic, take.pcm.count > Self.searchLength {
      // With text to send after a pause, the silence is what counts.
      take = take.trimmed(to: Self.leadIn)
    }
    transcribeNext()
    checkPause()
  }

  /// Notices speech in what was just heard.
  private func findSpeech(in take: Take) throws {
    take.searchedTo = take.pcm.count
    // Coughs and clicks must not start a phrase, but any sound like speech shows that one is not over.
    let speech = try detector.speech(in: take.pcm.suffix(Self.searchLength)) { params in
      if take.hasSpeech { params.min_speech_ms = 100 } else { (params.min_speech_ms, params.threshold) = (250, 0.65) }
    }
    guard let first = speech.first, let last = speech.last else { return }
    take.spokenTo = last.upperBound
    take.pausedFrom = max(take.pausedFrom, take.spokenTo)
    if !take.hasSpeech {
      take.hasSpeech = true
      take.transcribedTo = first.lowerBound
      if take === self.take { emit(.hearing(true)) }
    }
  }

  private func restartPause() {
    take.pausedFrom = take.pcm.count
    checkPause()
  }

  /// Obeys a command or ends the phrase after enough quiet, and tells when that will be.
  private func checkPause() {
    if isHeld { return expectPhraseEnd(at: nil) }
    if obeyCommand() { return }
    guard take.hasSpeech || take.earlier?.isEmpty == false, take.quiet >= Self.breath else { return expectPhraseEnd(at: nil) }

    let words = Transcript.withoutMarks(take.text)
    if take.isComplete && words.isEmpty {
      // Only marks: they wait for words.
      if take.hasSpeech { emit(.hearing(false)) }
      take.hasSpeech = false
      return expectPhraseEnd(at: nil)
    }
    guard automatic else { return expectPhraseEnd(at: nil) }
    // Unfinished until its last words are known.
    let isFinished = take.isComplete && Transcript.isFinished(words)
    let end = take.pausedFrom + (isFinished ? Self.pause : Self.unfinishedPause)
    if take.isComplete && take.pcm.count >= end { endPhrase() } else { expectPhraseEnd(at: end) }
  }

  private func expectPhraseEnd(at end: Int?) {
    guard end != phraseEnd else { return }
    phraseEnd = end
    emit(.ending(end.map { Double(max(0, $0 - take.pcm.count)) / Double(sampleRate) }))
  }

  /// Takes out a command that was just said, without waiting for a transcription of all its audio. Returns whether there was
  /// one.
  private func obeyCommand() -> Bool {
    guard hasCommands, take.hasSpeech, take.earlier != nil, take.hasPlacedMarks,
      take.quiet >= Self.commandPause, take.untranscribedSpeech < Self.commandTail,
      let found = Command.last(in: take.text), Transcript.withoutMarks(found.after).isEmpty
    else { return false }
    take.transcribedTo = take.pcm.count
    endTake { [self] _ in
      let left = [found.before, found.after].spaced
      emit(.undone(left))
      emit(.command(found.command))
      return left
    }
    return true
  }

  // MARK: Takes

  private func endPhrase() {
    endTake { [self] text in
      emit(.phrase(text))
      return ""
    }
  }

  private func splitTake() {
    let (first, rest) = take.split(within: Self.earliestCut..<Self.longestTake)
    take = first
    endTake(followedBy: rest) { $0 }
  }

  /// Starts the next take. Once the text of this one is known, `finish` turns it into what the next one starts with.
  private func endTake(followedBy next: Take = Take(earlier: nil), _ finish: @escaping (String) -> String) {
    take.finish = finish
    ended.append(take)
    take = next
    phraseEnd = nil
    finishTakes()
  }

  private func finishTakes() {
    while let done = ended.first, done.isComplete {
      ended.removeFirst()
      (ended.first ?? take).earlier = done.finish!(done.text)
      if ended.isEmpty && !take.text.isEmpty { preview() }
    }
    transcribeNext()
  }

  private func preview() {
    if take.earlier != nil { emit(.preview(take.text)) }
  }

  // MARK: Transcribing

  /// Starts the most useful transcription, if there is none.
  private func transcribeNext() {
    guard !isTranscribing else { return }
    for take in ended + [take] {
      if let mark = take.marks.first(where: { $0.before == nil }) { return transcribe(take, to: mark.at, mark: mark.number) }
      if !take.isTranscribed && (take.finish != nil || isWorthTranscribing(take)) { return transcribe(take, to: take.pcm.count) }
    }
  }

  /// Whether there is enough new in a take that goes on.
  private func isWorthTranscribing(_ take: Take) -> Bool {
    let new = take.pcm.count - take.transcribedTo
    if take.words.isEmpty { return new >= Self.opening }
    return new >= Self.previewInterval || take.quiet >= Take.padding
  }

  /// Transcribes the start of a take, up to a mark if one is given.
  private func transcribe(_ take: Take, to end: Int, mark: Int? = nil) {
    isTranscribing = true
    let pcm = take.pcm[..<end]
    transcribing.async { [self] in
      let result = Result { try whisper.transcribe(pcm) }
      perform { [self] in
        isTranscribing = false
        let text = try result.get()
        if let index = take.marks.firstIndex(where: { $0.number == mark }) { take.marks[index].before = text }
        if end >= take.transcribedTo { (take.words, take.transcribedTo) = (text, end) }
        if take === self.take { preview() }
        finishTakes()
        checkPause()
      }
    }
  }

  // MARK: Muted

  /// Looks for commands in what is said while muted.
  func overhear(_ samples: [Float]) {
    guard hasCommands else { return }
    perform { [self] in
      aside.pcm += samples
      guard aside.pcm.count - aside.searchedTo >= Self.searchInterval else { return }
      try findSpeech(in: aside)
      if aside.hasSpeech {
        guard aside.quiet >= Self.breath || aside.pcm.count >= Self.longestAside else { return }
        let said = aside
        aside = Take(earlier: "")
        if said.untranscribedSpeech >= Self.shortestCommand { obeyCommand(in: said.pcm, followedBy: aside) }
      } else if aside.pcm.count > Self.searchLength {
        aside.pcm.removeFirst(aside.pcm.count - Self.leadIn)
        aside.searchedTo = aside.pcm.count
      }
    }
  }

  /// Obeys the last command in what was said while muted. If that includes unmuting, what follows it is part of the
  /// message.
  private func obeyCommand(in pcm: [Float], followedBy next: Take) {
    transcribing.async { [self] in
      let result = Result { try whisper.transcribe(pcm[...]) }
      perform { [self] in
        let text = try result.get()
        guard let last = Command.last(in: text) else { return }
        guard last.command != .unmute else {
          startMessage(with: last.after, followedBy: next)
          return emit(.command(.unmute))
        }
        if let unmute = Command.last(in: last.before), unmute.command == .unmute {
          // With more said after it, the last command is no command but part of the message.
          let rest = last.after.isEmpty ? "" : text.dropFirst(last.before.count).trimmingCharacters(in: .whitespaces)
          startMessage(with: [unmute.after, rest].spaced, followedBy: next)
          emit(.command(.unmute))
        }
        if last.after.isEmpty { emit(.command(last.command)) }
      }
    }
  }

  /// Adds what was said while muted to the message, unless muting ended or more was looked at since.
  private func startMessage(with text: String, followedBy next: Take) {
    guard next === aside else { return }
    endTake { [$0, text].spaced }
    take.pcm = next.pcm
    aside = Take(earlier: "")
  }
}
