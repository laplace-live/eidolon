/** Above this many arguments Hermes refuses a call. */
const PIECE = 0x8000;

/** `bytes` as base64 text: what crosses into a WebView, which takes strings only. */
export function base64Of(bytes: Uint8Array): string {
  // Both steps run in the engine's own code: a loop over the bytes here takes Hermes 70 ms a megabyte.
  let binary = "";
  for (let at = 0; at < bytes.length; at += PIECE) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(at, at + PIECE) as unknown as number[],
    );
  }
  return btoa(binary);
}

/** The bytes base64 `text` stands for; throws on text that isn't base64. */
export function bytesOfBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
