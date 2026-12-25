import Carbon.HIToolbox

/// Keys taken from other apps for as long as they are needed.
@MainActor final class HotKeys {
  /// Muting is not on ⌃Space, which switches the keyboard's language.
  enum Key: UInt32 {
    case undo = 1, mute, send, quit

    fileprivate var code: (key: Int, modifiers: Int) {
      switch self {
      case .undo: (kVK_Escape, 0)
      case .mute: (kVK_Space, optionKey)
      case .send: (kVK_Return, controlKey)
      // What starts it in the app, see keymap.json.
      case .quit: (kVK_Space, cmdKey | optionKey)
      }
    }
  }

  private var taken: [Key: EventHotKeyRef] = [:]
  private let onPress: (Key) -> Void

  init(onPress: @escaping (Key) -> Void) {
    self.onPress = onPress
    var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(
      GetEventDispatcherTarget(),
      { _, event, hotKeys in
        var id = EventHotKeyID()
        GetEventParameter(
          event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
        let this = Unmanaged<HotKeys>.fromOpaque(hotKeys!).takeUnretainedValue()
        if let key = Key(rawValue: id.id) { MainActor.assumeIsolated { this.onPress(key) } }
        return noErr
      }, 1, &pressed, Unmanaged.passRetained(self).toOpaque(), nil)
  }

  /// Takes a key, or gives it back.
  func take(_ key: Key, when wanted: Bool) {
    if wanted && taken[key] == nil {
      var hotKey: EventHotKeyRef?
      let id = EventHotKeyID(signature: 0x4356_4153, id: key.rawValue)
      RegisterEventHotKey(UInt32(key.code.key), UInt32(key.code.modifiers), id, GetEventDispatcherTarget(), 0, &hotKey)
      taken[key] = hotKey
    } else if !wanted, let hotKey = taken.removeValue(forKey: key) {
      UnregisterEventHotKey(hotKey)
    }
  }
}
