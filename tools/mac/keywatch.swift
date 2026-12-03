// Prints every key press and release on the Mac, listen only (it changes nothing), one JSON line each:
// {"t": seconds since start, "kind": "down"|"up"|"mod", "code": virtual key code, "flags": modifier flags}.
// Built by tools/lib/mac.js. Needs the terminal allowed to monitor input (Privacy & Security).
//   keywatch [seconds]   stops by itself after that many (default: runs until stopped)
import Foundation
import CoreGraphics
setvbuf(stdout, nil, _IONBF, 0)
let t0 = Date()
let mask = (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.keyUp.rawValue) | (1 << CGEventType.flagsChanged.rawValue)
guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
  eventsOfInterest: CGEventMask(mask), callback: { _, type, e, _ in
    if type == .keyDown && e.getIntegerValueField(.keyboardEventAutorepeat) != 0 { return Unmanaged.passUnretained(e) }
    let kind = type == .keyDown ? "down" : type == .keyUp ? "up" : "mod"
    print("{\"t\":\(String(format: "%.3f", Date().timeIntervalSince(t0))),\"kind\":\"\(kind)\",\"code\":\(e.getIntegerValueField(.keyboardEventKeycode)),\"flags\":\(e.flags.rawValue)}")
    return Unmanaged.passUnretained(e)
  }, userInfo: nil) else { FileHandle.standardError.write("no event tap: allow Input Monitoring for the terminal\n".data(using: .utf8)!); exit(1) }
CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)
if CommandLine.arguments.count > 1, let s = Double(CommandLine.arguments[1]) { DispatchQueue.main.asyncAfter(deadline: .now() + s) { exit(0) } }
signal(SIGINT) { _ in exit(0) }
signal(SIGTERM) { _ in exit(0) }
print("{\"ready\":true}")
CFRunLoopRun()
