// Wire messages between the main-thread stage proxy and its dedicated OffscreenCanvas worker.
import type { Bounds, View } from "./framing.ts";
import type {
  AvatarErrorCode,
  CharacterModelKind,
  ModelInventory,
  ModelOutfitLike,
  ParameterHold,
  ViewportSize,
} from "./model.ts";

export interface StagePlayCommand {
  readonly clip: string | null;
  readonly layer: 0 | 1 | 2;
  readonly loop?: boolean;
  readonly priority?: number;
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
      readonly mouth: number;
      readonly lookAt: readonly [number, number];
      readonly ops?: readonly StageTimelineOp[];
      readonly pixelRatio: number;
      readonly view: View;
      readonly viewport: ViewportSize;
      readonly alphaReads?: readonly StageAlphaRead[];
    }
  | {
      readonly type: "hitTest";
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly viewport: ViewportSize;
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
      readonly alphas?: readonly StageAlpha[];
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
