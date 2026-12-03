// Writes what an audio input hears to standard output: mono 32-bit float PCM at 48 kHz, as long as it
// runs. Built by tools/lib/mac.js; used by npm run record on the Mac in place of ffmpeg, whose
// avfoundation input lost about a tenth of the sound (0.90 s of sound per second, in short holes).
//   capture ["BlackHole 2ch"]     the input device by name (default: the system's default input)
import Foundation
import AVFoundation
import CoreAudio

setvbuf(stdout, nil, _IONBF, 0)
func fail(_ s: String) -> Never { FileHandle.standardError.write((s + "\n").data(using: .utf8)!); exit(1) }

func deviceID(named name: String) -> AudioDeviceID? {
  var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr else { return nil }
  var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
  guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return nil }
  for id in ids {
    var nameAddr = AudioObjectPropertyAddress(mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var cf: Unmanaged<CFString>? = nil
    var s = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    if AudioObjectGetPropertyData(id, &nameAddr, 0, nil, &s, &cf) == noErr, let n = cf?.takeRetainedValue() as String?, n == name { return id }
  }
  return nil
}

let engine = AVAudioEngine()
let input = engine.inputNode
if CommandLine.arguments.count > 1 {
  let name = CommandLine.arguments[1]
  guard var id = deviceID(named: name) else { fail("no audio device named \(name)") }
  guard let unit = input.audioUnit, AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &id, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr else { fail("could not use \(name)") }
}
let format = input.inputFormat(forBus: 0)
if format.sampleRate != 48000 { fail("the input runs at \(format.sampleRate) Hz, not 48000: set it to 48 kHz in Audio MIDI Setup") }
let out = FileHandle.standardOutput
input.installTap(onBus: 0, bufferSize: 2048, format: format) { buf, _ in
  let n = Int(buf.frameLength), ch = Int(buf.format.channelCount)
  guard let data = buf.floatChannelData else { return }
  var mono = [Float](repeating: 0, count: n)
  for c in 0..<ch { let p = data[c]; for i in 0..<n { mono[i] += p[i] } }
  if ch > 1 { let k = 1 / Float(ch); for i in 0..<n { mono[i] *= k } }
  mono.withUnsafeBufferPointer { out.write(Data(buffer: $0)) }
}
signal(SIGPIPE, SIG_IGN)
for s in [SIGINT, SIGTERM] { signal(s) { _ in exit(0) } }
do { try engine.start() } catch { fail("could not start the input: \(error)") }
dispatchMain()
