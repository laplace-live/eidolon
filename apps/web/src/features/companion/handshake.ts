// How the desktop companion's page tells main she is drawn, so main never shows a window that
// hasn't drawn her: her window shaped, at its size, and a frame of her on it.
import type { Box } from "@laplace.live/eidolon-sdk/avatar";
import type { CompanionDrawn, CompanionShape, WindowSize } from "@/lib/desktop";

/** The narrowest and widest framing her window takes; a box past them is letterboxed in it. */
export const MIN_ASPECT = 0.1;
export const MAX_ASPECT = 4;
/** The most room her window takes on each side of her figure, as a share of its height. */
export const MAX_ROOM = 1;
/** How long the handshake waits for her window to take the size main gave it. */
export const SIZE_WAIT_MS = 1_000;

/**
 * Her window's shape for her view: her box's width over its height, clamped into [MIN_ASPECT,
 * MAX_ASPECT], how far the box reaches above and below `standing`, all of her as she stands, and
 * how far past each side of the box `reach` from its middle takes her window, as shares of her
 * standing height within [0, MAX_ROOM]; or her picture.
 */
export function companionShape(
  view: "model" | "picture",
  box: Box | null,
  standing: Box | null,
  reach: number,
): CompanionShape {
  if (view === "picture" || box === null) return { kind: "picture" };
  const aspect = Math.min(Math.max(box.width / box.height, MIN_ASPECT), MAX_ASPECT);
  if (standing === null || !(standing.height > 0)) {
    return { kind: "model", aspect, above: 0, below: 0, side: 0 };
  }
  const { height } = standing;
  const room = (share: number) => Math.min(Math.max(share, 0), MAX_ROOM);
  return {
    kind: "model",
    aspect,
    above: room((standing.y - box.y) / height),
    below: room((box.y + box.height - (standing.y + standing.height)) / height),
    side: room(reach - box.width / 2 / height),
  };
}

export interface HandshakeSteps {
  /** bridge.shape: main sizes her window and answers the size it gave. */
  shape(shape: CompanionShape): Promise<WindowSize>;
  /** Resolves once innerWidth and innerHeight are `size` (on resize), or after SIZE_WAIT_MS. */
  sized(size: WindowSize): Promise<void>;
  /** document.hidden. */
  hidden(): boolean;
  /** One drawn frame of her model (stage.alphaAt(0, 0) answers after the next draw), or two animation frames for her picture. */
  frame(view: "model" | "picture"): Promise<void>;
  /** bridge.drawn. */
  drawn(view: CompanionDrawn): void;
}

/** Shapes her window, waits for its size and, unless hidden, a drawn frame, then says she is drawn: nothing once `signal` aborts or a step rejects. */
export async function handshake(
  shape: CompanionShape,
  steps: HandshakeSteps,
  signal: AbortSignal,
): Promise<void> {
  const view = shape.kind;
  try {
    if (signal.aborted) return;
    const size = await steps.shape(shape);
    if (signal.aborted) return;
    await steps.sized(size);
    if (signal.aborted) return;
    // A window main has hidden draws nothing until shown, and her stage resumes by itself then.
    if (!steps.hidden()) {
      await steps.frame(view);
      if (signal.aborted) return;
    }
    steps.drawn(view);
  } catch {
    // Main refused the shape, or she stopped drawing: she stays as main has her.
  }
}
