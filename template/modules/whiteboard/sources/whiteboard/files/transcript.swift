import Foundation

/// Spoken text, in which each mark drawn on the window is [n] where its drawing began.
enum Transcript {
  static func tag(_ number: Int) -> String { "[\(number)]" }

  static func withoutMarks(_ text: String) -> String {
    text.replacing(#/\s*\[\d+\]/#, with: "").trimmingCharacters(in: .whitespaces)
  }

  /// Whether text ends like a sentence, and not with an ellipsis.
  static func isFinished(_ text: String) -> Bool {
    text.range(of: #"(?<!\.)(?<!\. )[.?!]["')]*$"#, options: .regularExpression) != nil
  }

  /// Puts each mark after the words most like those heard before it.
  static func place(_ marks: [(number: Int, before: String)], in text: String) -> String {
    let words = bareWords(text)
    var parts = text.split(whereSeparator: \.isWhitespace).map(String.init)
    var position = 0
    for (index, mark) in marks.enumerated() {
      position = max(position, lengthOfBeginning(of: words, mostLike: bareWords(mark.before)))
      parts.insert(tag(mark.number), at: position + index)
    }
    return parts.joined(separator: " ")
  }

  /// Text without a mark, its clause and all after it.
  static func takeBack(_ number: Int, from text: String) -> String {
    guard let mark = text.range(of: tag(number))?.lowerBound else { return text }
    let start = text[..<mark].lastIndex(of: "]").map(text.index(after:)) ?? text.startIndex
    let clauseStart = #/[.,;?!]\s+|\s+(?=(and|then|also|plus|but|now)\b)/#.ignoresCase()
    let left: Substring
    if let clause = text[start..<mark].matches(of: clauseStart).last?.range.lowerBound {
      // What ends a sentence stays with it.
      left = ".?!".contains(text[clause]) ? text[...clause] : text[..<clause]
    } else {
      left = start == text.startIndex ? "" : text[..<mark]
    }
    return String(left).replacing(#/[\s,;]+$/#, with: "").replacing(#/(\s+(and|then|also|plus|but|now))+$/#.ignoresCase(), with: "")
  }

  private static func bareWords(_ text: String) -> [String] {
    text.split(whereSeparator: \.isWhitespace).map { $0.lowercased().filter { $0.isLetter || $0.isNumber } }
  }

  /// How many of the first words are the most like others: those that take the fewest changes to get to (Levenshtein distance).
  private static func lengthOfBeginning(of words: [String], mostLike others: [String]) -> Int {
    // For each length, the changes from the others looked at so far.
    var changes = Array(0...words.count)
    for other in others {
      var diagonal = changes[0]
      changes[0] += 1
      for (i, word) in words.enumerated() {
        let replaced = diagonal + (word == other ? 0 : 1)
        diagonal = changes[i + 1]
        changes[i + 1] = min(replaced, changes[i] + 1, changes[i + 1] + 1)
      }
    }
    return changes.firstIndex(of: changes.min()!)!
  }
}
