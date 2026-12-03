// Sends keyboard events to the app in front (the game), as if typed. Built by tools/lib/mac.js.
// Reads commands from standard input, one per line:
//   d <keycode>         key down
//   u <keycode>         key up
//   t <keycode> [ms]    tap: down, wait (default 80 ms), up
//   q                   quit
// Prints "ready trusted=1" first (or trusted=0: macOS has not allowed this terminal to control the
// computer, System Settings → Privacy & Security → Accessibility, and the keys would go nowhere).
import Foundation
import CoreGraphics
import ApplicationServices

setvbuf(stdout, nil, _IONBF, 0)
let source = CGEventSource(stateID: .hidSystemState)
func post(_ code: CGKeyCode, _ down: Bool) {
  guard let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { return }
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
  case "q": exit(0)
  default: break
  }
}
