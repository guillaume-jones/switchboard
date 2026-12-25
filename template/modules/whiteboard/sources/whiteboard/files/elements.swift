import AppKit
import ApplicationServices

/// Reads what is under a point of an app's window through macOS accessibility.
final class Elements {
  struct Found {
    var elements: [String] = []
    /// The nearest named element around them all.
    var container: String?
    var url: String?
  }

  /// How many elements to list for a mark, and how many at each end of a longer run of alike ones, like the rows of a table.
  private static let most = 12
  private static let ends = 3
  /// How far apart to look along a line, which is less than a row, and how often at most.
  private static let step: CGFloat = 15
  private static let steps: CGFloat = 80
  private static let lists: Set = ["AXList", "AXTable", "AXOutline", "AXGrid"]
  /// Say more than the text or icon inside them.
  private static let controls: Set = [
    "AXLink", "AXButton", "AXMenuButton", "AXPopUpButton", "AXMenuItem", "AXCheckBox", "AXRadioButton", "AXComboBox", "AXTextField",
    "AXTextArea", "AXHeading",
  ]

  /// Nil for a whole screen, where it depends on the point.
  private let pid: pid_t?
  private let queue = DispatchQueue(label: "elements")
  /// The apps asked to expose their elements, and whether they already did.
  private var apps: [pid_t: (app: AXUIElement, wasEnhanced: Bool)] = [:]
  private let lock = NSLock()
  private var windows: (list: [Target], at: Date) = ([], .distantPast)
  /// What was found under the mark being drawn.
  private var found: [(point: CGPoint, element: AXUIElement)] = []
  @MainActor private var isLooking = false

  init(pid: pid_t?) {
    self.pid = pid
    // For every element, where setting it on the app would only be for the app itself.
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
  }

  /// The app, which Chrome needs to be asked for before it exposes its page's elements, about two seconds later.
  private func app(_ pid: pid_t) -> AXUIElement {
    if let known = lock.withLock({ apps[pid] }) { return known.app }
    let app = AXUIElementCreateApplication(pid)
    let wasEnhanced = attribute(app, "AXEnhancedUserInterface") as? Bool ?? false
    lock.withLock { apps[pid] = (app, wasEnhanced) }
    AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    return app
  }

  private func app(at point: CGPoint) -> AXUIElement? {
    if let pid { return app(pid) }
    if Date().timeIntervalSince(windows.at) > 0.3 { windows = (Target.onScreen, Date()) }
    return windows.list.first { $0.frame.contains(point) }.map { app($0.pid) }
  }

  /// Has the app in front on a screen expose its elements, before they are needed.
  func prepare(screen frame: CGRect) {
    queue.async { [self] in
      if let front = Target.front(in: frame) { _ = app(front.pid) }
    }
  }

  /// Brings the window to the front.
  func open(window frame: CGRect) {
    guard let pid else { return prepare(screen: frame) }
    queue.async { [self] in
      let app = app(pid)
      for window in attribute(app, "AXWindows") as? [AXUIElement] ?? [] where bounds(window) == frame {
        AXUIElementPerformAction(window, "AXRaise" as CFString)
      }
      // Unlike NSRunningApplication.activate, macOS never ignores this.
      AXUIElementSetAttributeValue(app, "AXFrontmost" as CFString, kCFBooleanTrue)
      let asked = Date()
      let center = CGPoint(x: frame.midX, y: frame.midY)
      while Date().timeIntervalSince(asked) < 4, hit(center).map(role) ?? "AXScrollArea" == "AXScrollArea" { usleep(50_000) }
    }
  }

  func restore() {
    for (app, wasEnhanced) in lock.withLock({ apps.values }) where !wasEnhanced {
      AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanFalse)
    }
  }

  /// How far the tabs, address, bookmarks and other toolbars at the top of a window reach down, or 0 if it has none.
  func header(of frame: CGRect, done: @escaping (CGFloat) -> Void) {
    guard let pid else { return done(0) }
    queue.async { [self] in
      var waiting = (attribute(app(pid), "AXWindows") as? [AXUIElement] ?? []).filter { bounds($0) == frame }.prefix(1).map { $0 }
      var (bars, visited) = ([CGRect](), 0)
      while visited < min(waiting.count, 300) {
        let next = waiting[visited]
        visited += 1
        let role = role(next)
        if ["AXToolbar", "AXTabGroup"].contains(role), let bar = bounds(next), bar.height < 100 {
          bars.append(bar)
        } else if role != "AXWebArea", !Self.lists.contains(role) {
          waiting += attribute(next, "AXChildren") as? [AXUIElement] ?? []
        }
      }
      // Others are further down, like those of a panel.
      let bottom = bars.sorted { $0.minY < $1.minY }.reduce(frame.minY) { $1.minY <= $0 + 12 ? max($0, $1.maxY) : $0 }
      DispatchQueue.main.async { done(bottom - frame.minY) }
    }
  }

  /// Forgets what was under the mark before.
  func startMark() { queue.async { [self] in found = [] } }

  /// Looks under a line while it is drawn, a little at a time, so that `find` has little left to do.
  @MainActor func look(under strokes: [[CGPoint]], in window: CGRect) {
    guard !isLooking else { return }
    isLooking = true
    queue.async { [self] in
      let points = points(strokes, Self.box(strokes)).points.filter(window.contains)
      for _ in 0..<3 {
        // Where the least is known, so that the rest can be guessed from close by.
        let next = points.map { point in (point, found.map { Self.distance($0.point, point) }.min() ?? .infinity) }.max { $0.1 < $1.1 }
        guard let next, next.1 > 20 else { break }
        confirm(at: next.0)
      }
      DispatchQueue.main.async { MainActor.assumeIsolated { self.isLooking = false } }
    }
  }

  private static func box(_ strokes: [[CGPoint]]) -> CGRect { strokes.joined().reduce(.null) { $0.union(CGRect(origin: $1, size: .zero)) } }

  private static func distance(_ one: CGPoint, _ other: CGPoint) -> CGFloat { hypot(one.x - other.x, one.y - other.y) }

  /// Chrome first guesses, and answers with what it really finds on its next frame. The guess is enough if that was found
  /// close by, and holds nothing else at the point.
  private func element(at point: CGPoint) -> AXUIElement? {
    guard let guess = hit(point), attribute(guess, "AXDOMClassList") != nil else { return hit(point) }
    let isNear = found.contains { $0.element == guess && Self.distance($0.point, point) < 70 }
    if isNear {
      let children = attribute(guess, "AXChildren") as? [AXUIElement] ?? []
      if children.count < 40, !children.contains(where: { bounds($0)?.contains(point) ?? false }) { return guess }
    }
    return confirm(at: point)
  }

  @discardableResult private func confirm(at point: CGPoint) -> AXUIElement? {
    _ = hit(point)
    usleep(16_000)
    guard let element = hit(point) else { return nil }
    found.append((point, element))
    return element
  }

  /// What a mark covers: the elements inside its loops, or under its lines if it has none, in global top-left coordinates.
  func find(under strokes: [[CGPoint]], in window: CGRect, done: @escaping (Found) -> Void) {
    queue.async { [self] in
      let box = Self.box(strokes)
      // An underline is below what it is about, and a long one is less even.
      let ups: [CGFloat] = box.width > 30 && box.height < max(14, min(30, box.width / 12)) ? [6, 14, 22, 0] : [0]
      let (points, isCovered, extent) = points(strokes, box)
      var (leaves, top) = ([AXUIElement](), extent.minY)
      for up in ups where !leaves.contains(where: isSpecific) {
        top = extent.minY - up
        let confirmed = up == 0 ? found.filter { isCovered($0.point) }.map(\.element) : []
        leaves = self.leaves(among: points.map { CGPoint(x: $0.x, y: $0.y - up) }.filter(window.contains).compactMap(element) + confirmed)
      }
      let found = describe(leaves, box, reaching: top...extent.maxY)
      DispatchQueue.main.async { done(found) }
    }
  }

  /// Where to look for what a mark covers, whether it covers any other point, and the area that takes.
  private func points(_ strokes: [[CGPoint]], _ box: CGRect) -> (points: [CGPoint], isCovered: (CGPoint) -> Bool, extent: CGRect) {
    let loops = strokes.filter { stroke in
      let twiceArea = zip(stroke, stroke.dropFirst() + stroke.prefix(1)).reduce(0) { $0 + $1.0.x * $1.1.y - $1.1.x * $1.0.y }
      let size = Self.box([stroke])
      return abs(twiceArea) / 2 > 0.3 * size.width * size.height && size.width * size.height > 200
    }.map { stroke in
      let path = CGMutablePath()
      path.addLines(between: stroke)
      return path
    }
    let (columns, rows) = (min(6, max(3, Int(box.width / 40))), min(24, max(3, Int(box.height / 18))))
    var inside: [CGPoint] = []
    for row in 0..<rows {
      for column in 0..<columns {
        let point = CGPoint(
          x: box.minX + box.width * (CGFloat(column) + 0.5) / CGFloat(columns), y: box.minY + box.height * (CGFloat(row) + 0.5) / CGFloat(rows))
        if loops.contains(where: { $0.contains(point) }) { inside.append(point) }
      }
    }
    if !inside.isEmpty { return (inside, { point in loops.contains { $0.contains(point) } }, loops.reduce(.null) { $0.union($1.boundingBox) }) }
    let length = strokes.reduce(0) { $0 + zip($1, $1.dropFirst()).reduce(0) { $0 + hypot($1.1.x - $1.0.x, $1.1.y - $1.0.y) } }
    let line = strokes.flatMap { Self.along($0, every: max(Self.step, length / Self.steps)) }
    return (line, { point in line.contains { Self.distance($0, point) < 8 } }, box)
  }

  /// Points evenly spread over a line, with its ends.
  private static func along(_ stroke: [CGPoint], every step: CGFloat) -> [CGPoint] {
    var (points, next) = ([stroke[0]], step)
    for (from, to) in zip(stroke, stroke.dropFirst()) {
      let length = hypot(to.x - from.x, to.y - from.y)
      while next <= length {
        points.append(CGPoint(x: from.x + (to.x - from.x) * next / length, y: from.y + (to.y - from.y) * next / length))
        next += step
      }
      next -= length
    }
    return points + [stroke.last!]
  }

  /// From top to bottom, and from left to right on a line.
  private func sorted(_ elements: [AXUIElement]) -> [AXUIElement] {
    var lines: [[(element: AXUIElement, place: CGPoint)]] = []
    for next in elements.map({ (element: $0, place: bounds($0)?.origin ?? .zero) }).sorted(by: { $0.place.y < $1.place.y }) {
      if let line = lines.last, next.place.y - line[0].place.y < 10 { lines[lines.count - 1].append(next) } else { lines.append([next]) }
    }
    return lines.flatMap { $0.sorted { $0.place.x < $1.place.x }.map(\.element) }
  }

  private func leaves(among elements: [AXUIElement]) -> [AXUIElement] {
    var seen = Set<AXUIElement>()
    return elements.map(subject).filter { seen.insert($0).inserted }
  }

  /// The control that an element is in, or what an unnamed icon belongs to.
  private func subject(_ element: AXUIElement) -> AXUIElement {
    let near = [element] + ancestors(of: element).prefix(4)
    if let control = near.first(where: { Self.controls.contains(role($0)) }) { return control }
    return near.first { role($0) != "AXImage" || label($0) != nil } ?? element
  }

  private func isSpecific(_ element: AXUIElement) -> Bool { label(element) != nil && role(element) != "AXWebArea" }

  private func describe(_ leaves: [AXUIElement], _ box: CGRect, reaching heights: ClosedRange<CGFloat>) -> Found {
    var found = Found()
    let paths = leaves.map { [$0] + ancestors(of: $0) }
    var page: URL?
    if let area = paths.lazy.compactMap({ $0.last { self.role($0) == "AXWebArea" } }).first {
      page = attribute(area, "AXURL") as? URL
      found.url = page.map(Self.withoutSection)
    }
    let covered = sorted(withoutRepeatedText(withoutBackground(listed(paths, reaching: heights), under: box)))
    found.elements = Self.summarize(covered.map { describe($0, on: page) })
    let around = covered.map { ancestors(of: $0) }
    if let path = around.first {
      let shared = path.filter { ancestor in around.allSatisfy { $0.contains(ancestor) } }
      found.container = shared.first { !names($0).isEmpty }.map { kind($0) + names($0) }
    }
    return found
  }

  /// What to list for elements, each given with its ancestors: over several items of a list or table, the items say more than
  /// what is in them.
  private func listed(_ paths: [[AXUIElement]], reaching heights: ClosedRange<CGFloat>) -> [AXUIElement] {
    let items = paths.map { path in
      zip(path, path.dropFirst()).first { Self.lists.contains(role($1)) }?.0
    }
    // Items that the mark only clips, unless it does no more to any.
    let clipped = Set(items.compactMap { $0 }).filter { item in bounds(item).map { !heights.contains($0.midY) } ?? false }
    var kept = Array(zip(paths.map { $0[0] }, items))
    if !Set(items.compactMap { $0 }).isSubset(of: clipped) { kept.removeAll { $0.1.map(clipped.contains) ?? false } }
    let several = Set(kept.compactMap(\.1)).count > 1
    var listed: [AXUIElement] = []
    for (leaf, item) in kept {
      let element = several ? item ?? leaf : leaf
      if !listed.contains(element) { listed.append(element) }
    }
    // Around others that are listed.
    let all = Set(listed)
    return listed.filter { element in
      !paths.contains { path in path.contains(element) && path.prefix { $0 != element }.contains(where: all.contains) }
    }
  }

  /// Leaves out what lies behind the rest, rather than under the mark.
  private func withoutBackground(_ elements: [AXUIElement], under box: CGRect) -> [AXUIElement] {
    let area = max(box.width * box.height, 2000)
    let inside = elements.filter { role($0) != "AXWebArea" }
    let own = inside.filter { element in
      guard let size = bounds(element)?.size else { return false }
      return size.width * size.height < area * 3 || label(element) != nil
    }
    return own.isEmpty ? inside : own
  }

  /// Leaves out the text of headings and buttons that are listed themselves, and gives other text as the element it is in.
  private func withoutRepeatedText(_ elements: [AXUIElement]) -> [AXUIElement] {
    let named = Set(elements.filter { role($0) != "AXStaticText" }.compactMap(label))
    var shown: [AXUIElement] = []
    for element in elements where role(element) != "AXStaticText" || !named.contains(label(element) ?? "") {
      let owner = role(element) == "AXStaticText" ? ancestors(of: element).first { role($0) != "AXWebArea" } ?? element : element
      if !shown.contains(owner) { shown.append(owner) }
    }
    return shown
  }

  /// Names alike elements in a row once, and leaves out the middle of many: its ends tell what it spans.
  private static func summarize(_ parts: [(name: String, detail: String)]) -> [String] {
    var runs: [(name: String, details: [String])] = []
    for (name, detail) in parts {
      if let last = runs.last, last.name == name, last.details[0].isEmpty == detail.isEmpty {
        runs[runs.count - 1].details.append(detail)
      } else {
        runs.append((name, [detail]))
      }
    }
    var lines = runs.prefix(most).map { name, details in
      if details[0].isEmpty { return details.count > 1 ? "\(name) ×\(details.count)" : name }
      let left = details.count - 2 * ends
      let shown = left > 1 ? details.prefix(ends) + ["… \(left) more …"] + details.suffix(ends) : details[...]
      return [name, shown.joined(separator: ", ")].spaced
    }
    let left = runs.dropFirst(most).reduce(0) { $0 + $1.details.count }
    if left > 0 { lines.append("and \(left) more") }
    return lines
  }

  /// The address without its `#section`, but with a `#/route`, which is the page itself in some apps.
  private static func withoutSection(_ url: URL) -> String {
    url.absoluteString.replacingOccurrences(of: "#(?!!?/).*$", with: "", options: .regularExpression)
  }

  private func attribute(_ element: AXUIElement, _ name: String) -> Any? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
  }

  private func hit(_ point: CGPoint) -> AXUIElement? {
    guard let app = app(at: point) else { return nil }
    var element: AXUIElement?
    AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &element)
    return element
  }

  private func bounds(_ element: AXUIElement) -> CGRect? {
    var frame = CGRect.zero
    guard let value = attribute(element, "AXFrame"), AXValueGetValue(value as! AXValue, .cgRect, &frame) else { return nil }
    return frame
  }

  private func role(_ element: AXUIElement) -> String { attribute(element, "AXRole") as? String ?? "" }

  private func kind(_ element: AXUIElement) -> String { String(role(element).dropFirst(2)).lowercased() }

  private func ancestors(of element: AXUIElement) -> [AXUIElement] {
    var chain: [AXUIElement] = []
    var current = element
    while chain.count < 60, role(current) != "AXWebArea", let parent = attribute(current, "AXParent") {
      current = parent as! AXUIElement
      chain.append(current)
    }
    return chain
  }

  /// `#id.class.class`, without what a build or framework generated.
  private func names(_ element: AXUIElement) -> String {
    let id = attribute(element, "AXDOMIdentifier") as? String ?? ""
    let classes = (attribute(element, "AXDOMClassList") as? [String] ?? []).compactMap { name -> String? in
      if name.range(of: "^(css|sc|jss|svelte|emotion)-?[A-Za-z0-9]+$", options: .regularExpression) != nil { return nil }
      return name.replacingOccurrences(of: "_{2,3}(?=[A-Za-z_-]*[A-Z0-9])[A-Za-z0-9_-]{4,8}$", with: "", options: .regularExpression)
    }
    let generated = id.isEmpty || id.range(of: "_R_|:|«|[0-9]{4}", options: .regularExpression) != nil
    return (generated ? "" : "#\(id)") + classes.prefix(3).map { ".\($0)" }.joined()
  }

  private func label(_ element: AXUIElement) -> String? {
    ["AXTitle", "AXDescription", "AXValue", "AXPlaceholderValue"].lazy
      .compactMap { self.attribute(element, $0) as? String }.first { !$0.isEmpty }
  }

  /// The first address inside an element.
  private func link(in element: AXUIElement) -> URL? {
    var (waiting, visited) = ([element], 0)
    while let next = waiting.popLast(), visited < 40 {
      visited += 1
      if let url = attribute(next, "AXURL") as? URL { return url }
      waiting += (attribute(next, "AXChildren") as? [AXUIElement] ?? []).reversed()
    }
    return nil
  }

  /// Where a link, image or file is: a path if it is a file or on the same site as the page.
  private func address(_ url: URL?, on page: URL?) -> String? {
    guard let url, ["http", "https", "file"].contains(url.scheme) else { return nil }
    if url.isFileURL { return (url as NSURL).filePathURL?.path }
    guard let page, url.host == page.host, url.port == page.port, url.scheme == page.scheme else { return Self.withoutSection(url) }
    return Self.withoutSection(url).replacingOccurrences(of: "^[a-z]+://[^/]+", with: "", options: .regularExpression)
  }

  /// What an element is and where it leads. What it says is on the screenshot.
  private func describe(_ element: AXUIElement, on page: URL?) -> (name: String, detail: String) {
    let isItem = attribute(element, "AXParent").map { Self.lists.contains(role($0 as! AXUIElement)) } ?? false
    let url = attribute(element, "AXURL") as? URL ?? (isItem ? link(in: element) : nil)
    return (kind(element) + names(element), address(url, on: page).map { "(\($0))" } ?? "")
  }
}
