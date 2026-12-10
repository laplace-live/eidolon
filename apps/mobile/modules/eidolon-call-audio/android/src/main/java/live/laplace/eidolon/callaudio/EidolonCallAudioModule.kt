package live.laplace.eidolon.callaudio

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class EidolonCallAudioModule : Module() {
  /** Whether `begin` started the call's service: `end` after a refused microphone starts nothing. */
  private var began = false

  private val audio: AudioManager?
    get() = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  override fun definition() = ModuleDefinition {
    Name("EidolonCallAudio")

    Function("setSpeaker") { on: Boolean ->
      val manager = audio ?: return@Function Unit
      // The earpiece and echo cancellation only exist in the communication mode.
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val type =
          if (on) AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
        val device = manager.availableCommunicationDevices.firstOrNull { it.type == type }
        if (device != null) manager.setCommunicationDevice(device)
      } else {
        @Suppress("DEPRECATION")
        manager.isSpeakerphoneOn = on
      }
      Unit
    }

    Function("begin") { title: String, text: String, channel: String ->
      appContext.reactContext?.let {
        CallService.start(it, title, text, channel)
        began = true
      }
      Unit
    }

    Function("end") {
      if (began) {
        began = false
        appContext.reactContext?.let { CallService.stop(it) }
      }
      val manager = audio ?: return@Function Unit
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        manager.clearCommunicationDevice()
      } else {
        @Suppress("DEPRECATION")
        manager.isSpeakerphoneOn = false
      }
      manager.mode = AudioManager.MODE_NORMAL
      Unit
    }
  }
}
