import AVFoundation
import ExpoModulesCore

public final class EidolonCallAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EidolonCallAudio")

    // WebRTC owns the audio session's category and mode; only where it plays is overridden.
    Function("setSpeaker") { (on: Bool) in
      try AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
    }

    Function("end") {
      try? AVAudioSession.sharedInstance().overrideOutputAudioPort(.none)
    }
  }
}
