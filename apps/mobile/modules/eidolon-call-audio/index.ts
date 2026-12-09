import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class EidolonCallAudioModule extends NativeModule {
  /** Android's alone. */
  begin?(title: string, text: string, channel: string): void;
  setSpeaker(on: boolean): void;
  end(): void;
}

/** Null in native builds made before the module existed. */
const native = requireOptionalNativeModule<EidolonCallAudioModule>("EidolonCallAudio");

/** Plays the call through the speaker, or through the earpiece. */
export function setSpeaker(on: boolean): void {
  try {
    native?.setSpeaker(on);
  } catch {
    // No audio session yet: the call sets it again once it connects.
  }
}

/**
 * Keeps the call going with the app behind another or the screen off. Android needs a notice on
 * screen for as long as it lasts: `title` and `text` are its words, `channel` what Settings calls
 * the kind. iOS keeps a call's audio going by itself.
 */
export function beginCall(title: string, text: string, channel: string): void {
  try {
    native?.begin?.(title, text, channel);
  } catch {
    // The call still works while the app stays in front.
  }
}

/** Ends what `beginCall` started, and gives the phone's audio back as it was before the call. */
export function endCallAudio(): void {
  native?.end();
}
