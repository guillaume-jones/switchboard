import Foundation

/// Turns speech, and the marks drawn during it, into text with each mark as [n] where its drawing began.
///
/// Transcribing takes long enough to miss a pause, so it has a queue of its own and listening never waits for it.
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

  /// The silence that ends a phrase, or one whose sentence has no end yet.
  private static let pause = sampleRate * 2
  private static let unfinished = sampleRate * 4
  /// Quiet too short to say anything about sending.
  private static let breath = sampleRate * 2 / 5
  /// The quiet that ends a command, and how much of its last word can be missing from the audio it was found in.
  private static let commandPause = sampleRate / 4
  private static let commandTail = sampleRate / 4
  /// How often to look for speech, and how far back.
  private static let check = sampleRate / 5
  private static let tail = sampleRate * 2
  /// How often to transcribe what is being said, as each run fills the GPU for half a second.
  private static let preview = sampleRate * 2
  /// How much speech the first words wait for, even if a pause comes sooner: from less, Whisper guesses.
  private static let opening = sampleRate / 2
  /// How much quiet after a word Whisper needs to finish it.
  private static let padding = sampleRate / 5
  /// Whisper only applies the vocabulary to its first 30 s, so longer speech is cut before that, at its quietest point.
  private static let window = sampleRate * 28
  private static let earliestCut = sampleRate * 18
  /// Less speech than this is no command, and not worth filling the GPU for.
  private static let shortestCommand = sampleRate * 2 / 5
  /// How long to wait for a pause before looking for a command in what is said while muted.
  private static let longestAside = sampleRate * 10

  private struct Mark {
    let number: Int
    var at: Int
    /// The text heard before it, once known.
    var before: String?
  }

  /// A stretch of audio with its marks.
  private final class Take {
    /// The text before it, or nil until the take before it is finished.
    var text: String?
    var pcm: [Float] = []
    var marks: [Mark] = []
    /// What was said up to `wordsTo`.
    var words = ""
    var wordsTo = 0
    var heard = false
    var checked = 0
    var quietFrom = 0
    var spokenTo = 0
    /// Given the result of a take that ended, returns the text the next one starts with.
    var finish: ((String) -> String)?

    init(text: String?) { self.text = text }

    /// Whether something was said that `words` lacks.
    var stale: Bool { heard && wordsTo < min(pcm.count, spokenTo + Speech.padding) }
    var ready: Bool { text != nil && !stale && marks.allSatisfy { $0.before != nil } }
    /// A mark whose place is not known yet goes last.
    var result: String {
      let waiting = marks.filter { $0.before == nil }.map { "[\($0.number)]" }
      let placed = Speech.place(marks.compactMap { mark in mark.before.map { (mark.number, $0) } }, in: words)
      return ([text ?? "", placed] + waiting).spaced
    }
  }

  /// Whether a pause ends a phrase, rather than only `end`.
  private(set) var automatic: Bool
  private var onEvent: @MainActor (Event) -> Void = { _ in }
  private let queue = DispatchQueue(label: "speech", qos: .userInitiated)
  private let transcribing = DispatchQueue(label: "transcribing", qos: .userInitiated)
  private var whisper: Whisper!
  private var detector: Detector!
  private var busy = false
  private var take = Take(text: "")
  /// What is said while muted, only to find commands in it.
  private var aside = Take(text: "")
  /// Takes that ended, oldest first, each waiting for its last words.
  private var finishing: [Take] = []
  private var held = false
  private var due: Int?
  private var failure: String?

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

  // MARK: What happens, in order

  func hear(_ samples: [Float]) {
    perform { [self] in
      // However long it is muted, only enough silence to finish the last word.
      if held && take.pcm.count - take.spokenTo >= sampleRate && samples.allSatisfy({ $0 == 0 }) { return }
      take.pcm += samples
      if take.pcm.count - take.checked >= Self.check || due.map({ take.pcm.count >= $0 }) ?? false { try listen() }
    }
  }

  /// Looks for commands in what is said while muted.
  func overhear(_ samples: [Float]) {
    perform { [self] in
      aside.pcm += samples
      guard aside.pcm.count - aside.checked >= Self.check else { return }
      try detect(in: aside)
      if !aside.heard, aside.pcm.count > Self.tail {
        aside.pcm.removeFirst(aside.pcm.count - sampleRate / 2)
        aside.checked = aside.pcm.count
      } else if aside.heard, aside.pcm.count - aside.spokenTo >= Self.breath || aside.pcm.count >= Self.longestAside {
        let (pcm, spoken) = (aside.pcm, aside.spokenTo - aside.wordsTo)
        aside = Take(text: "")
        if spoken >= Self.shortestCommand { findCommand(in: pcm, before: aside) }
      }
    }
  }

  private func findCommand(in pcm: [Float], before since: Take) {
    transcribing.async { [self] in
      let result = Result { try whisper.transcribe(pcm[...]) }
      perform { [self] in
        let text = try result.get()
        guard let last = Command.last(in: text) else { return }
        let start = last.command == .start ? last : Command.last(in: last.before).flatMap { $0.command == .start ? $0 : nil }
        // What followed at once is already part of the message.
        if let start, since === aside {
          let rest = last.after.isEmpty || last.command == .start ? "" : text.dropFirst(last.before.count).trimmingCharacters(in: .whitespaces)
          close { [$0, start.after, rest].spaced }
          take.pcm = since.pcm
          aside = Take(text: "")
        }
        if start != nil { emit(.command(.start)) }
        if last.command != .start && last.after.isEmpty { emit(.command(last.command)) }
      }
    }
  }

  func mark(_ number: Int) {
    perform { [self] in
      try detect(in: take)
      take.marks.append(Mark(number: number, at: take.pcm.count, before: take.stale ? nil : take.words))
      if take.text != nil { emit(.preview(take.result)) }
      work()
    }
  }

  /// Takes back a mark with its clause and all after it, or everything.
  func undo(_ number: Int?) {
    perform { [self] in
      if let index = take.marks.firstIndex(where: { $0.number == number }) {
        // Only what was said before the mark matters, which is usually known already.
        let mark = take.marks[index]
        take.pcm.removeSubrange(mark.at...)
        take.marks.removeSubrange((index + 1)...)
        (take.words, take.wordsTo) = (mark.before ?? "", mark.at)
      } else if number == nil {
        (take.marks, take.words, take.heard) = ([], "", false)
      }
      close { [self] text in
        let left = number.map { Self.takeBack($0, from: text) } ?? ""
        emit(.undone(left))
        return left
      }
    }
  }

  /// Nothing ends by itself while held.
  func hold(_ hold: Bool) {
    perform { [self] in
      held = hold
      aside = Take(text: "")
      take.quietFrom = take.pcm.count
      decide()
    }
  }

  func setAutomatic(_ automatic: Bool) {
    perform { [self] in
      self.automatic = automatic
      take.quietFrom = take.pcm.count
      decide()
    }
  }

  /// Ends the phrase now.
  func end() { perform { [self] in endPhrase() } }

  // MARK: Listening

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

  /// Notices speech in what was just heard.
  private func detect(in take: Take) throws {
    take.checked = take.pcm.count
    // Coughs and clicks must not start a phrase, but any sound like speech shows that one is not over.
    let speech = try detector.speech(in: take.pcm.suffix(Self.tail)) { params in
      if take.heard { params.min_speech_ms = 100 } else { (params.min_speech_ms, params.threshold) = (250, 0.65) }
    }
    guard let first = speech.first, let last = speech.last else { return }
    take.spokenTo = last.upperBound
    take.quietFrom = max(take.quietFrom, take.spokenTo)
    if !take.heard {
      take.heard = true
      take.wordsTo = first.lowerBound
      if take === self.take { emit(.hearing(true)) }
    }
  }

  private func listen() throws {
    try detect(in: take)
    if !take.heard, let text = take.text, text.isEmpty || !automatic, take.pcm.count > Self.tail {
      let rest = Take(text: text)
      rest.pcm = take.pcm.suffix(sampleRate / 2)
      rest.marks = take.marks.map { Mark(number: $0.number, at: 0, before: "") }
      take = rest
    } else if take.heard && take.pcm.count >= Self.window {
      cut()
    }
    work()
    decide()
  }

  /// Splits the take at its quietest point. Both parts are new, so a transcription of the whole under way is ignored.
  private func cut() {
    let old = take, size = sampleRate * 3 / 10
    let level = { (start: Int) in old.pcm[start..<start + size].reduce(0) { $0 + $1 * $1 } }
    let at = stride(from: Self.earliestCut, to: Self.window - size, by: size).min { level($0) < level($1) }! + size / 2
    let (first, rest) = (Take(text: old.text), Take(text: nil))
    (first.heard, rest.heard) = (true, old.spokenTo > at)
    (first.pcm, rest.pcm) = (Array(old.pcm[..<at]), Array(old.pcm[at...]))
    first.marks = old.marks.filter { $0.at <= at }
    rest.marks = old.marks.filter { $0.at > at }.map { Mark(number: $0.number, at: $0.at - at) }
    first.spokenTo = at
    (rest.checked, rest.quietFrom, rest.spokenTo) = (rest.pcm.count, max(0, old.quietFrom - at), max(0, old.spokenTo - at))
    take = first
    close(followedBy: rest) { $0 }
  }

  /// Ends the phrase after enough quiet, and tells when that will be. Unfinished until its last words are known.
  private func decide() {
    if !held, obeyed() { return }
    var next: Int?
    if take.heard || take.text?.isEmpty == false, !held, take.pcm.count - take.spokenTo >= Self.breath {
      let words = Self.withoutMarks(take.result)
      if take.ready && words.isEmpty {
        // Only marks: they wait for words.
        if take.heard { emit(.hearing(false)) }
        take.heard = false
      } else if automatic {
        next = take.quietFrom + (take.ready && Self.isFinished(words) ? Self.pause : Self.unfinished)
        if take.ready && take.pcm.count >= next! { return endPhrase() }
      }
    }
    if next != due {
      due = next
      emit(.ending(next.map { Double(max(0, $0 - take.pcm.count)) / Double(sampleRate) }))
    }
  }

  /// Takes out a command that was just said, without waiting for a transcription of all its audio.
  private func obeyed() -> Bool {
    guard take.heard, take.text != nil, take.marks.allSatisfy({ $0.before != nil }), take.pcm.count - take.spokenTo >= Self.commandPause,
      take.spokenTo - take.wordsTo < Self.commandTail, let found = Command.last(in: take.result), Self.withoutMarks(found.after).isEmpty
    else { return false }
    take.wordsTo = take.pcm.count
    close { [self] _ in
      let left = [found.before, found.after].spaced
      emit(.undone(left))
      emit(.command(found.command))
      return left
    }
    return true
  }

  private func endPhrase() {
    close { [self] text in
      emit(.phrase(text))
      return ""
    }
  }

  private func close(followedBy next: Take = Take(text: nil), _ finish: @escaping (String) -> String) {
    take.finish = finish
    finishing.append(take)
    take = next
    due = nil
    settle()
  }

  private func settle() {
    while let done = finishing.first, done.ready {
      finishing.removeFirst()
      (finishing.first ?? take).text = done.finish!(done.result)
      if finishing.isEmpty && !take.result.isEmpty { emit(.preview(take.result)) }
    }
    work()
  }

  /// Starts the most useful transcription, if there is none.
  private func work() {
    guard !busy else { return }
    for take in finishing + [take] {
      if let index = take.marks.firstIndex(where: { $0.before == nil }) {
        return transcribe(take, to: take.marks[index].at, mark: take.marks[index].number)
      }
      let isFirst = take.words.isEmpty
      let paused = !isFirst && take.pcm.count - take.spokenTo >= Self.padding
      let enough = take.pcm.count - take.wordsTo >= (isFirst ? Self.opening : Self.preview)
      if take.stale && (take.finish != nil || paused || enough) { return transcribe(take, to: take.pcm.count) }
    }
  }

  private func transcribe(_ take: Take, to end: Int, mark: Int? = nil) {
    busy = true
    let pcm = take.pcm[..<end]
    transcribing.async { [self] in
      let result = Result { try whisper.transcribe(pcm) }
      perform { [self] in
        busy = false
        let text = try result.get()
        if let index = take.marks.firstIndex(where: { $0.number == mark }) { take.marks[index].before = text }
        if end >= take.wordsTo { (take.words, take.wordsTo) = (text, end) }
        if take === self.take && take.text != nil { emit(.preview(take.result)) }
        settle()
        decide()
      }
    }
  }

  // MARK: Text

  static func withoutMarks(_ text: String) -> String {
    text.replacing(#/\s*\[\d+\]/#, with: "").trimmingCharacters(in: .whitespaces)
  }

  /// Whether text ends like a sentence, and not with an ellipsis.
  private static func isFinished(_ text: String) -> Bool {
    text.range(of: #"(?<!\.)(?<!\. )[.?!]["')]*$"#, options: .regularExpression) != nil
  }

  /// Puts each mark after the words most like those heard before it.
  private static func place(_ marks: [(number: Int, before: String)], in text: String) -> String {
    let bare = { (text: String) in text.split(whereSeparator: \.isWhitespace).map { $0.lowercased().filter { $0.isLetter || $0.isNumber } } }
    var parts = text.split(whereSeparator: \.isWhitespace).map(String.init)
    let words = bare(text)
    var last = 0
    for (index, mark) in marks.enumerated() {
      // How many words to change to get from what was heard to each beginning of the text.
      var changes = Array(0...words.count)
      for heard in bare(mark.before) {
        var before = changes[0]
        changes[0] += 1
        for (i, word) in words.enumerated() {
          (before, changes[i + 1]) = (changes[i + 1], min(before + (word == heard ? 0 : 1), changes[i] + 1, changes[i + 1] + 1))
        }
      }
      last = max(last, changes.firstIndex(of: changes.min()!)!)
      parts.insert("[\(mark.number)]", at: last + index)
    }
    return parts.joined(separator: " ")
  }

  /// Text without a mark, its clause and all after it.
  static func takeBack(_ number: Int, from text: String) -> String {
    guard let mark = text.range(of: "[\(number)]")?.lowerBound else { return text }
    let start = text[..<mark].lastIndex(of: "]").map(text.index(after:)) ?? text.startIndex
    let clause = text[start..<mark].matches(of: #/[.,;?!]\s+|\s+(?=(and|then|also|plus|but|now)\b)/#.ignoresCase()).last?.range.lowerBound
    var left = text[..<(clause ?? (start == text.startIndex ? start : mark))]
    if let clause, ".?!".contains(text[clause]) { left = text[...clause] }
    return String(left).replacing(#/[\s,;]+$/#, with: "").replacing(#/(\s+(and|then|also|plus|but|now))+$/#.ignoresCase(), with: "")
  }
}
