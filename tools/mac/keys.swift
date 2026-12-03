// Sends keyboard events to the app in front (the game), as if typed. Built by tools/lib/mac.js.
// Reads commands from standard input, one per line:
//   d <keycode>         key down
//   u <keycode>         key up
//   t <keycode> [ms]    tap: down, wait (default 80 ms), up
//   f                   prints "front <pid> <name>": the app in front, which gets the keys
//   a <pid>             brings that app to the front
//   q                   quit
// Prints "ready trusted=1" first (or trusted=0: macOS has not allowed this terminal to control the
// computer, System Settings → Privacy & Security → Accessibility, and the keys would go nowhere).
//
// Each event carries only the modifier flags set here. Left to itself, macOS marks arrow keys with the
// Fn flag, and a posted Fn can count as a press of the Globe key, which opens the emoji picker: the
// picker then takes every key after it, and the game, no longer in front, pauses.
import Foundation
import AppKit
import CoreGraphics
import ApplicationServices

setvbuf(stdout, nil, _IONBF, 0)
let source = CGEventSource(stateID: .privateState)
let modifiers: [CGKeyCode: CGEventFlags] = [
  56: .maskShift, 60: .maskShift, 59: .maskControl, 62: .maskControl, 58: .maskAlternate, 61: .maskAlternate,
]
var held: CGEventFlags = []
func post(_ code: CGKeyCode, _ down: Bool) {
  guard let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { return }
  if let m = modifiers[code] { if down { held.insert(m) } else { held.remove(m) } }
  e.flags = held
  e.post(tap: .cghidEventTap)
}
print("ready trusted=\(AXIsProcessTrusted() ? 1 : 0)")
while let line = readLine() {
  let p = line.split(separator: " ")
  guard let cmd = p.first else { continue }
  let code = p.count > 1 ? CGKeyCode(p[1]) : nil
  switch cmd {
  case "d": if let c = code { post(c, true) }
  case "u": if let c = code { post(c, false) }
  case "t":
    if let c = code {
      post(c, true)
      usleep(useconds_t((p.count > 2 ? Int(p[2]) ?? 80 : 80) * 1000))
      post(c, false)
    }
  case "f":
    // NSWorkspace learns of a new front app on the run loop, which reading stdin never runs: without
    // this, the first answer stayed forever (and a picker coming in front went unseen)
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
    let app = NSWorkspace.shared.frontmostApplication
    print("front \(app?.processIdentifier ?? 0) \(app?.localizedName ?? app?.bundleIdentifier ?? "?")")
  case "a":
    // Through Accessibility: AppKit's activate and Launch Services refuse a background program, and
    // System Events' "set frontmost" did nothing for the game (CrossOver).
    if p.count > 1, let pid = Int32(p[1]) {
      let app = AXUIElementCreateApplication(pid)
      AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
      var wins: CFTypeRef?
      if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &wins) == .success, let w = (wins as? [AXUIElement])?.first {
        AXUIElementPerformAction(w, kAXRaiseAction as CFString)
      }
    }
  case "q": exit(0)
  default: break
  }
}
