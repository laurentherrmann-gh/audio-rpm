// Writes the game window's picture to standard output, as long as it runs: one record per new frame,
// [capture time, seconds since 1970, float64 LE][length, uint32 LE][JPEG]. Only part of the window,
// to keep it small: the HUD's instrument cluster sits in its lower right corner. Built by
// tools/lib/mac.js; used by npm run record --frames. Needs Screen Recording for the app it runs from.
//   frames [APP] [X Y W H] [SCALE] [FPS]
//     APP      part of the window's app name or title (default dirtrally2)
//     X Y W H  the part of the window, as fractions of it (default 0.72 0.5 0.28 0.5)
//     SCALE    pixels per point in the pictures (default 1: half of a Retina screen's)
//     FPS      most frames a second (default 30)
import Foundation
import ScreenCaptureKit
import CoreImage
import CoreMedia

setvbuf(stdout, nil, _IONBF, 0)
func fail(_ s: String) -> Never { FileHandle.standardError.write((s + "\n").data(using: .utf8)!); exit(1) }

let args = CommandLine.arguments
let appName = args.count > 1 ? args[1].lowercased() : "dirtrally2"
let part = args.count > 5 ? (2...5).map { Double(args[$0]) ?? 0 } : [0.72, 0.5, 0.28, 0.5]
let scale = args.count > 6 ? Double(args[6]) ?? 1 : 1
let fps = args.count > 7 ? Int32(args[7]) ?? 30 : 30

final class Out: NSObject, SCStreamOutput, SCStreamDelegate {
  let ci = CIContext()
  let cs = CGColorSpace(name: CGColorSpace.sRGB)!
  let lock = NSLock()
  func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, sb.isValid, let px = sb.imageBuffer else { return }
    // only new pictures: an idle frame repeats the last one
    if let att = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
       let raw = att[.status] as? Int, let status = SCFrameStatus(rawValue: raw), status != .complete { return }
    // its time on the host clock, made a wall-clock time
    let pts = CMSampleBufferGetPresentationTimeStamp(sb).seconds
    let host = CMClockGetTime(CMClockGetHostTimeClock()).seconds
    let at = Date().timeIntervalSince1970 - (host - pts)
    guard let jpeg = ci.jpegRepresentation(of: CIImage(cvPixelBuffer: px), colorSpace: cs, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.85]) else { return }
    var head = Data(count: 12)
    head.withUnsafeMutableBytes { p in
      p.storeBytes(of: at.bitPattern.littleEndian, toByteOffset: 0, as: UInt64.self)
      p.storeBytes(of: UInt32(jpeg.count).littleEndian, toByteOffset: 8, as: UInt32.self)
    }
    lock.lock(); FileHandle.standardOutput.write(head + jpeg); lock.unlock()
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) { fail("frames: the capture stopped: \(error.localizedDescription)") }
}

let out = Out()
var stream: SCStream?
Task {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let wins = content.windows.filter { w in
      let app = w.owningApplication?.applicationName.lowercased() ?? "", title = w.title?.lowercased() ?? ""
      return (app.contains(appName) || title == appName || (appName == "dirtrally2" && title == "dirt rally 2.0")) && w.frame.width > 200
    }
    guard let win = wins.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else { fail("frames: no window of \(appName) on screen") }
    let f = win.frame
    let cfg = SCStreamConfiguration()
    let rect = CGRect(x: part[0] * f.width, y: part[1] * f.height, width: part[2] * f.width, height: part[3] * f.height)
    cfg.sourceRect = rect
    cfg.width = Int(rect.width * scale); cfg.height = Int(rect.height * scale)
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: fps)
    cfg.pixelFormat = kCVPixelFormatType_32BGRA
    cfg.showsCursor = false
    cfg.queueDepth = 6
    let s = SCStream(filter: SCContentFilter(desktopIndependentWindow: win), configuration: cfg, delegate: out)
    try s.addStreamOutput(out, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames"))
    try await s.startCapture()
    stream = s
    FileHandle.standardError.write("frames: \(win.title ?? "?") \(Int(f.width))×\(Int(f.height)) pt, part \(Int(rect.width))×\(Int(rect.height)) at \(scale)×, \(fps) fps\n".data(using: .utf8)!)
  } catch { fail("frames: \(error.localizedDescription) (Screen Recording allowed for this app?)") }
}
signal(SIGINT) { _ in exit(0) }
signal(SIGTERM) { _ in exit(0) }
RunLoop.main.run()
