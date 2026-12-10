import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class EidolonUiModule extends NativeModule {
  attachScrollEdgeElements(
    containerTag: number,
    scrollViewTag: number,
    edge: "top" | "bottom",
  ): Promise<void>;
}

/** Null on Android, which has no such module. */
const native = requireOptionalNativeModule<EidolonUiModule>("EidolonUi");

/**
 * Makes the view with `containerTag`, a bar of the app's own drawn over that edge of the scroll
 * view with `scrollViewTag` (or the one inside it), shape iOS 26's blur there as UIKit's bars do:
 * the lines under it soften rather than show through.
 */
export function attachScrollEdgeElements(
  containerTag: number,
  scrollViewTag: number,
  edge: "top" | "bottom",
): void {
  native?.attachScrollEdgeElements(containerTag, scrollViewTag, edge).catch(() => {});
}
