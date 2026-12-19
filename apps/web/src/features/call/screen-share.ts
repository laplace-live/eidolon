// The screen the viewer shares on a chat's call: looked at every SAMPLE_MS, and sent as a JPEG,
// MAX_EDGE on its longest side, each time it changed, for her to see as she answers. A screen that
// stays the same sends nothing.

const SAMPLE_MS = 1500;
/** A frame's longest side: a 1440-point screen's text stays readable to a vision model. */
export const MAX_EDGE = 1280;
const QUALITY = 0.8;
/**
 * The size the screen is compared at: one pixel stands for about a typed character, so one typed in
 * a dark terminal counts as a change, at 1x and on Retina. At 64×36 a typed word went unseen.
 */
const THUMB_WIDTH = 128;
const THUMB_HEIGHT = 72;
/** How far a thumbnail pixel's grey must move for the screen to count as changed. */
const CHANGE = 12;

/** A frame grabbed from the shared screen, to draw once. */
interface Frame {
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  release(): void;
}

/** Chromium's ImageCapture, which grabs a track's frame while the page is hidden too. */
type FrameGrabber = new (track: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> };

/** The browser can share a screen: a desktop browser, or the desktop app. */
export function canShareScreen(): boolean {
  return typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

/** `width` by `height` scaled down, never up, so its longest side is at most MAX_EDGE. */
export function fitted(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function greys(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) {
    const at = i * 4;
    out[i] = ((rgba[at] ?? 0) * 77 + (rgba[at + 1] ?? 0) * 150 + (rgba[at + 2] ?? 0) * 29) >> 8;
  }
  return out;
}

/** Whether any grey of `next` moved past CHANGE from `last`'s; a first frame always has. */
export function changed(last: Uint8Array | null, next: Uint8Array): boolean {
  if (last === null) return true;
  for (let i = 0; i < next.length; i++) {
    if (Math.abs((next[i] ?? 0) - (last[i] ?? 0)) > CHANGE) return true;
  }
  return false;
}

/** Grabs frames of `track`, from ImageCapture where the browser has it, else a muted video. */
function framesOf(
  track: MediaStreamTrack,
  stream: MediaStream,
): { grab(): Promise<Frame | null>; dispose(): void } {
  const Capture = (globalThis as { ImageCapture?: FrameGrabber }).ImageCapture;
  if (Capture !== undefined) {
    const capture = new Capture(track);
    return {
      async grab() {
        const bitmap = await capture.grabFrame();
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close(),
        };
      },
      dispose() {},
    };
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  void video.play().catch(() => undefined);
  return {
    async grab() {
      if (video.videoWidth === 0) return null;
      return {
        source: video,
        width: video.videoWidth,
        height: video.videoHeight,
        release() {},
      };
    },
    dispose() {
      video.srcObject = null;
    },
  };
}

function jpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
}

/**
 * Asks the viewer for a screen to share, then hands `send` a frame each time it changed: a frame
 * `send` says didn't arrive is sent again at the next look. `onEnded` runs when the browser's own
 * Stop Sharing ends it. Resolves to what stops looking and lets the screen go; rejects as
 * getDisplayMedia does.
 */
export async function shareScreen(
  media: MediaDevices,
  send: (frame: Blob) => Promise<boolean>,
  onEnded: () => void,
): Promise<() => void> {
  const stream = await media.getDisplayMedia({
    video: { frameRate: { ideal: 5, max: 10 } },
    audio: false,
  });
  const track = stream.getVideoTracks()[0];
  if (track === undefined) {
    for (const each of stream.getTracks()) each.stop();
    throw new DOMException("No screen to share", "NotFoundError");
  }
  const frames = framesOf(track, stream);
  const thumb = document.createElement("canvas");
  thumb.width = THUMB_WIDTH;
  thumb.height = THUMB_HEIGHT;
  const small = thumb.getContext("2d", { willReadFrequently: true });
  const full = document.createElement("canvas");
  const draw = full.getContext("2d");
  let last: Uint8Array | null = null;
  let looking = false;
  let stopped = false;

  const look = async (): Promise<void> => {
    if (looking || stopped || small === null || draw === null) return;
    looking = true;
    let frame: Frame | null = null;
    try {
      frame = await frames.grab();
      if (frame === null || stopped) return;
      small.drawImage(frame.source, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
      const next = greys(small.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data);
      if (!changed(last, next)) return;
      const size = fitted(frame.width, frame.height);
      full.width = size.width;
      full.height = size.height;
      // Chromium's default "low" aliases small text as it scales a screen down; "high" kept half as
      // far from a true area average. Resizing the canvas set it back to "low".
      draw.imageSmoothingQuality = "high";
      draw.drawImage(frame.source, 0, 0, size.width, size.height);
      const blob = await jpeg(full);
      if (blob !== null && !stopped && (await send(blob))) last = next;
    } catch {
      // A frame that couldn't be grabbed or drawn, as the share ends: the next look tries again.
    } finally {
      frame?.release();
      looking = false;
    }
  };

  const timer = setInterval(() => void look(), SAMPLE_MS);
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    track.removeEventListener("ended", ended);
    for (const each of stream.getTracks()) each.stop();
    frames.dispose();
  };
  const ended = (): void => {
    stop();
    onEnded();
  };
  track.addEventListener("ended", ended);
  void look();
  return stop;
}

/** Why the viewer's screen isn't shared: it couldn't be, or her model on the call is shown none. */
export type ScreenProblem = "failed" | "unseen";

/** What getDisplayMedia's refusal means: null when the viewer closed the picker. */
export function screenProblemOf(error: unknown): ScreenProblem | null {
  if (!(error instanceof DOMException)) return "failed";
  if (error.name === "AbortError") return null;
  // Chromium says "by system" when macOS refuses it; the viewer's own No says less.
  if (error.name === "NotAllowedError" && !/system/i.test(error.message)) return null;
  return "failed";
}
