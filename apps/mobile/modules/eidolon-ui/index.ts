import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class EidolonUiModule extends NativeModule {
  hideScrollEdgeEffects(tag: number): Promise<void>;
}

/** Null on Android, and in native builds made before the module existed. */
const native = requireOptionalNativeModule<EidolonUiModule>("EidolonUi");

/**
 * Turns off iOS 26's blur at the edges of the scroll view with this native tag (the view itself
 * or one inside it). A list drawn upside down needs it: the blur meant for the edge by the
 * keyboard falls on the other end, over the lines being read.
 */
export function hideScrollEdgeEffects(tag: number): void {
  native?.hideScrollEdgeEffects(tag).catch(() => {});
}
