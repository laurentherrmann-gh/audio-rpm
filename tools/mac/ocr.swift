// Reads the text in an image with macOS's own text recognition (Vision). Built by tools/lib/mac.js.
//   ocr <image.png>
// Prints one JSON object per line: {"text", "conf", "x", "y", "w", "h"}, the box in 0..1 of the image,
// x and y from its top left.
import Foundation
import Vision
import AppKit

guard CommandLine.arguments.count > 1,
      let image = NSImage(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  FileHandle.standardError.write("ocr: cannot read the image\n".data(using: .utf8)!)
  exit(1)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
do { try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request]) } catch {
  FileHandle.standardError.write("ocr: \(error)\n".data(using: .utf8)!)
  exit(1)
}
for o in request.results ?? [] {
  guard let c = o.topCandidates(1).first else { continue }
  let b = o.boundingBox
  let row: [String: Any] = ["text": c.string, "conf": Double(c.confidence), "x": Double(b.minX), "y": Double(1 - b.maxY), "w": Double(b.width), "h": Double(b.height)]
  if let d = try? JSONSerialization.data(withJSONObject: row), let s = String(data: d, encoding: .utf8) { print(s) }
}
