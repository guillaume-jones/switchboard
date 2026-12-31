import Foundation

/// The module's settings, as whiteboard.start passes them.
enum Settings {
  private static let values = ProcessInfo.processInfo.environment
  static let hasVoiceCommands = values["WHITEBOARD_VOICE_COMMANDS"] != "off"
  /// Whether the agent is told how to speak, and may.
  static let agentSpeaks = values["WHITEBOARD_TEXT_TO_SPEECH"] != "off"
  /// Whether an earlier drawing for the chat told the agent how to speak.
  static let isIntroduced = values["WHITEBOARD_INTRODUCED"] == "on"
  /// Whether to listen to the others in a Zoom meeting too.
  static let hearsZoom = values["WHITEBOARD_ZOOM"] == "on"
  /// What the agent runs to speak.
  static let say = values["WHITEBOARD_SAY"] ?? "say"
}
