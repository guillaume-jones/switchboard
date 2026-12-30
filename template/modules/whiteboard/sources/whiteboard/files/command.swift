import Foundation

extension [String] {
  /// Joined with spaces, without the empty ones.
  var spaced: String { filter { !$0.isEmpty }.joined(separator: " ") }
}

/// What can be said to the whiteboard itself, however it is transcribed.
enum Command {
  case send, autosend, autodraw, undo, reset, mute, unmute, quit

  // Between its words there can be punctuation and marks.
  private static let pattern = #/
    \b (?: whit e? | wide | wire | why | right ) (?: ['’]? s )? [\s\-]? (?: board | bored | bord ) (?: ['’]? s )?
    (?: [^\w\[] | \[\d+\] )*
    (?:
      (?<unmute> (?: un | on | and ) [\s\-]? (?: mute [ds]? | moot ) )
      | (?<mute> mute [ds]? | moot )
      | (?<send> s[ea]n (?: [dt] | se ) | [ea]nd )
      | (?<autosend> (?: auto | otto ) [^\w\[]* (?: s[ea]n (?: [dt] | se ) | [ea]nd ) | autism )
      | (?<autodraw> (?: auto | otto ) [^\w\[]* draw (?: s | n | er | ing )? )
      | (?<quit> qui (?: t [es]? | et | ck | z | d ) )
      | (?<reset> re [\s\-]? set s? )
      | (?<undo> un [\s\-]? d (?: o | ue ) )
    )
    \b [^\w\[]*
  /#.ignoresCase().wordBoundaryKind(.simple)

  /// The last one in a text, with what was said before and after it. Marks within it go before.
  static func last(in text: String) -> (command: Command, before: String, after: String)? {
    guard let match = text.matches(of: pattern).last else { return nil }
    let found = match.output
    let said: [(Substring?, Command)] = [
      (found.send, .send), (found.autosend, .autosend), (found.autodraw, .autodraw), (found.quit, .quit), (found.reset, .reset),
      (found.undo, .undo), (found.mute, .mute),
    ]
    let command = said.first { $0.0 != nil }?.1 ?? .unmute
    let marks = text[match.range].matches(of: #/\[\d+\]/#).map { String($0.output) }
    let before = text[..<match.range.lowerBound].replacing(#/[\s,;:\-–—]+$/#, with: "")
    var left = String(before)
    // Said again because it was misheard at first.
    if let earlier = last(in: left), earlier.command == command, Transcript.withoutMarks(earlier.after).isEmpty {
      left = [earlier.before, earlier.after].spaced
    }
    return (command, ([left] + marks).spaced, String(text[match.range.upperBound...]))
  }
}
