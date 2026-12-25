import Foundation

extension [String] {
  /// Joined with spaces, without the empty ones.
  var spaced: String { filter { !$0.isEmpty }.joined(separator: " ") }
}

/// What can be said to the whiteboard itself, however it is transcribed.
enum Command {
  case send, autosend, autodraw, undo, reset, stop, start, quit

  // Between its words there can be punctuation and marks. With an article it is what someone talks about: "the whiteboard undo".
  private static let pattern = #/
    (?<article> \b (?: the | this | that | a | my | your | our ) \s+ )?
    \b (?: whit e? | wide | why | right ) (?: ['’]? s )? [\s\-]? (?: board | bored | bord ) (?: ['’]? s )?
    (?: [^\w\[] | \[\d+\] )*
    (?:
      (?<send> s[ea]n[dt] | [ea]nd )
      | (?<autosend> (?: auto | otto ) [^\w\[]* (?: s[ea]n[dt] | [ea]nd ) | autism )
      | (?<autodraw> (?: auto | otto ) [^\w\[]* draw (?: s | n | er | ing )? )
      | (?<quit> qui (?: t [es]? | et | ck | z | d ) )
      | (?<reset> re [\s\-]? set s? )
      | (?<undo> un [\s\-]? d (?: o | ue ) )
      | (?: (?<stop> stop (?: s | ped )? ) | start (?: s | ed )? )
        (?: [^\w\[] | \[\d+\] )* (?: the \s+ )? re [\s\-]? cord (?: ing s? | ed | s )?
    )
    \b [^\w\[]*
  /#.ignoresCase().wordBoundaryKind(.simple)

  /// The last one in a text, with what was said before and after it. Marks within it go before.
  static func last(in text: String) -> (command: Command, before: String, after: String)? {
    guard let match = text.matches(of: pattern).last(where: { $0.output.article == nil }) else { return nil }
    let found = match.output
    let said: [(Substring?, Command)] = [
      (found.send, .send), (found.autosend, .autosend), (found.autodraw, .autodraw), (found.quit, .quit), (found.reset, .reset),
      (found.undo, .undo), (found.stop, .stop),
    ]
    let command = said.first { $0.0 != nil }?.1 ?? .start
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
