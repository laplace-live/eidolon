// A phone can't hold a desktop model's textures. One 110 MB VRM carries 52 of 3024 by 3024, which
// decode to 1.9 GB, and Android's low-memory killer took the WebView at 2.2 GB. Here each is
// decoded at no more than MAX_SIDE on its longer side, a few at a time.

/** 52 textures of this side are 208 MiB; at 2048 they would be 832. */
export const MAX_SIDE = 1024;
/** Every texture of a model is asked for at once, and each decodes at full size before it shrinks. */
const AT_ONCE = 2;

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

function jpegSize(bytes: Uint8Array): ImageSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    // Any number of 0xff fill bytes may come before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // A frame header: every SOF but the three of that range that are tables.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

function webpSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 30) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = String.fromCharCode(...bytes.subarray(12, 16));
  if (kind === "VP8X") {
    const side = (at: number) => 1 + (view.getUint16(at, true) | ((bytes[at + 2] ?? 0) << 16));
    return { width: side(24), height: side(27) };
  }
  if (kind === "VP8L") {
    const bits = view.getUint32(21, true);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  if (kind === "VP8 ") {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  return null;
}

/** A PNG, JPEG or WebP file's size by its header; null for anything else. */
export function imageSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) === 0x89504e47) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes);
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) return webpSize(bytes);
  return null;
}

/** The size `size` is decoded at: its own, or shrunk until its longer side is `max`. */
export function limited(size: ImageSize, max = MAX_SIDE): ImageSize {
  const longer = Math.max(size.width, size.height);
  if (longer <= max) return size;
  return {
    width: Math.max(1, Math.round((size.width * max) / longer)),
    height: Math.max(1, Math.round((size.height * max) / longer)),
  };
}

let running = 0;
const waiting: (() => void)[] = [];

/** `createImageBitmap` for a model's texture, whose file `bytes` are. */
export async function textureBitmap(
  bytes: Uint8Array,
  blob: Blob,
  options: ImageBitmapOptions,
): Promise<ImageBitmap> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    const size = imageSize(bytes);
    const fit = size === null ? null : limited(size);
    if (size === null || fit === size) return await createImageBitmap(blob, options);
    return await createImageBitmap(blob, {
      ...options,
      resizeWidth: fit?.width,
      resizeHeight: fit?.height,
      resizeQuality: "high",
    });
  } finally {
    // A waiter takes the place over as it is: the count only drops when no one waits.
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}
