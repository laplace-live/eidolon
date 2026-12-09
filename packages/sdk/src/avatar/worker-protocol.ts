// Wire messages between the main-thread stage proxy and its dedicated OffscreenCanvas worker.
import type { Bounds, View } from "./framing.ts";
import type {
  AvatarErrorCode,
  CharacterModelKind,
  ModelInventory,
  ModelOutfitLike,
  ParameterHold,
  PlayOptions,
  ViewportSize,
} from "./model.ts";

export interface StagePlayCommand extends PlayOptions {
  readonly clip: string | null;
  readonly layer: 0 | 1 | 2;
}

/** A motion the worker's model knows: its bytes when they are new to the worker, else none. */
export interface StageMotion {
  readonly id: string;
  readonly bytes?: Uint8Array;
}

export type StageTimelineOp =
  | ({ readonly op: "play" } & StagePlayCommand)
  | { readonly op: "step"; readonly dt: number }
  | { readonly op: "advance"; readonly seconds: number };

export interface StageAlphaRead {
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

export interface StageAlpha {
  readonly id: number;
  readonly alpha: number;
}

export type MainToStageWorker =
  | { readonly type: "init"; readonly canvas: OffscreenCanvas }
  | {
      readonly type: "load";
      readonly id: number;
      readonly bytes: Uint8Array;
      readonly seed?: number;
      readonly psd2liveRuntime?: WebAssembly.Module;
      readonly forceWebGL?: boolean;
      readonly viewport: ViewportSize;
    }
  | {
      readonly type: "frame";
      readonly frameId: number;
      readonly expressions?: readonly string[];
      readonly outfit?: { readonly value: ModelOutfitLike | null };
      readonly holds?: readonly ParameterHold[];
      readonly lookStrength?: { readonly strength: number; readonly sway?: number };
      /** Her lean, z and x, and her flinch, when they changed. */
      readonly lean?: readonly [number, number, number];
      readonly mouth: number;
      readonly lookAt: readonly [number, number];
      readonly ops?: readonly StageTimelineOp[];
      readonly pixelRatio: number;
      readonly view: View;
      readonly viewport: ViewportSize;
      readonly alphaReads?: readonly StageAlphaRead[];
      /** Whether frameDone carries fresh bounds: only once the main thread has read them. */
      readonly wantBounds: boolean;
    }
  | {
      readonly type: "hitTest";
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly viewport: ViewportSize;
    }
  | {
      /** The motions the model plays from now, in place of those before. */
      readonly type: "motions";
      readonly motions: readonly StageMotion[];
    }
  | { readonly type: "disposeModel" }
  | { readonly type: "dispose" };

export type StageWorkerToMain =
  | {
      readonly type: "loaded";
      readonly id: number;
      readonly kind: CharacterModelKind;
      readonly inventory: ModelInventory;
      readonly roles: Readonly<Record<string, readonly string[]>>;
      readonly fullBounds: Bounds | null;
      readonly bounds: Readonly<Record<string, Bounds | null>>;
    }
  | {
      readonly type: "loadFailed";
      readonly id: number;
      readonly code: AvatarErrorCode;
      readonly message: string;
    }
  | {
      readonly type: "frameDone";
      readonly frameId: number;
      readonly fullBounds?: Bounds | null;
      readonly bounds?: Readonly<Record<string, Bounds | null>>;
    }
  | {
      /** A frame's alpha reads, once read back: after its frameDone, so the next frame needn't wait. */
      readonly type: "alphas";
      readonly alphas: readonly StageAlpha[];
    }
  | {
      readonly type: "hitResult";
      readonly id: number;
      readonly area: string | null;
    }
  | {
      readonly type: "trap";
      readonly code: AvatarErrorCode;
      readonly message: string;
    };
