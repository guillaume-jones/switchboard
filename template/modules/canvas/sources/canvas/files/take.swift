import Foundation

/// A stretch of audio with the marks drawn during it, and what is known of its text. Places in it are counted in samples.
final class Take {
  struct Mark {
    let number: Int
    let at: Int
    /// The text of the take up to the mark, once known.
    var before: String?
  }

  /// How much quiet after a word Whisper needs to finish it.
  static let padding = sampleRate / 5

  /// The text of the takes before it, or nil until they are finished.
  var earlier: String?
  var pcm: [Float] = []
  var marks: [Mark] = []

  /// What was said up to `transcribedTo`.
  var words = ""
  var transcribedTo = 0

  var hasSpeech = false
  /// How far it was searched for speech, and where the last speech found ends.
  var searchedTo = 0
  var spokenTo = 0
  /// Since when the pause that may end the phrase lasts.
  var pausedFrom = 0

  /// Set once it ended. Given its whole text, returns the text that the next take starts with.
  var finish: ((String) -> String)?

  init(earlier: String?) { self.earlier = earlier }

  var quiet: Int { pcm.count - spokenTo }
  var untranscribedSpeech: Int { spokenTo - transcribedTo }
  var isTranscribed: Bool { !hasSpeech || transcribedTo >= min(pcm.count, spokenTo + Self.padding) }
  var hasPlacedMarks: Bool { marks.allSatisfy { $0.before != nil } }
  /// Whether `text` is all there is to know.
  var isComplete: Bool { earlier != nil && isTranscribed && hasPlacedMarks }

  /// The text so far, with that of the takes before it. A mark whose place is not known yet goes last.
  var text: String {
    let placed = marks.compactMap { mark in mark.before.map { (mark.number, $0) } }
    let waiting = marks.filter { $0.before == nil }.map { Transcript.tag($0.number) }
    return ([earlier ?? "", Transcript.place(placed, in: words)] + waiting).spaced
  }

  /// Keeps only the end, in which nothing was said yet.
  func trimmed(to length: Int) -> Take {
    let rest = Take(earlier: earlier)
    rest.pcm = pcm.suffix(length)
    rest.marks = marks.map { Mark(number: $0.number, at: 0, before: "") }
    return rest
  }

  /// Splits it in two at its quietest point within a range. Both parts are new, so a transcription of the whole under way is
  /// ignored.
  func split(within range: Range<Int>) -> (first: Take, rest: Take) {
    let size = sampleRate * 3 / 10
    let loudness = { (start: Int) in self.pcm[start..<start + size].reduce(0) { $0 + $1 * $1 } }
    let quietest = stride(from: range.lowerBound, to: range.upperBound - size, by: size).min { loudness($0) < loudness($1) }!
    let cut = quietest + size / 2

    let first = Take(earlier: earlier)
    first.pcm = Array(pcm[..<cut])
    first.marks = marks.filter { $0.at <= cut }
    first.hasSpeech = true
    first.spokenTo = cut

    let rest = Take(earlier: nil)
    rest.pcm = Array(pcm[cut...])
    rest.marks = marks.filter { $0.at > cut }.map { Mark(number: $0.number, at: $0.at - cut) }
    rest.hasSpeech = spokenTo > cut
    rest.searchedTo = rest.pcm.count
    rest.spokenTo = max(0, spokenTo - cut)
    rest.pausedFrom = max(0, pausedFrom - cut)
    return (first, rest)
  }

  /// Leaves out a mark's words and all after it, but not yet the words of its clause before it.
  func cut(after index: Int) {
    let mark = marks[index]
    pcm.removeSubrange(mark.at...)
    marks.removeSubrange((index + 1)...)
    // Only what was said before the mark matters, which is usually known already.
    (words, transcribedTo) = (mark.before ?? "", mark.at)
  }
}
