import { expect, test } from "vitest";
import { imageSize, limited } from "./textures";

const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part,
    ),
  );
const be32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const le32 = (n: number) => be32(n).reverse();

test("reads a PNG's size from its header", () => {
  const png = bytes([0x89], "PNG", [13, 10, 26, 10], be32(13), "IHDR", be32(3024), be32(2048));
  expect(imageSize(png)).toEqual({ width: 3024, height: 2048 });
});

test("reads a JPEG's size from its frame header, past the segments before it", () => {
  const app0 = [0xff, 0xe0, 0, 16, ...new Array(14).fill(0)];
  const tables = [0xff, 0xc4, 0, 4, 0, 0];
  const frame = [0xff, 0xc2, 0, 17, 8, 0x04, 0x00, 0x08, 0x00, 3, ...new Array(9).fill(0)];
  expect(imageSize(bytes([0xff, 0xd8], app0, tables, frame))).toEqual({
    width: 2048,
    height: 1024,
  });
});

test("reads a JPEG's size past the fill bytes before its frame header", () => {
  const app0 = [0xff, 0xe0, 0, 16, ...new Array(14).fill(0)];
  const frame = [0xff, 0xc0, 0, 17, 8, 0x0b, 0xd0, 0x0b, 0xd0, 3, ...new Array(9).fill(0)];
  expect(imageSize(bytes([0xff, 0xd8], app0, [0xff, 0xff], frame))).toEqual({
    width: 3024,
    height: 3024,
  });
});

test("reads each kind of WebP", () => {
  const riff = (chunk: string, body: number[]) =>
    bytes("RIFF", le32(body.length + 12), "WEBP", chunk, le32(body.length), body);
  const extended = [0, 0, 0, 0, 0xff, 0x0f, 0, 0xff, 0x07, 0, ...new Array(8).fill(0)];
  expect(imageSize(riff("VP8X", extended))).toEqual({ width: 4096, height: 2048 });
  const lossless = [0x2f, ...le32((4096 - 1) | ((1024 - 1) << 14)), ...new Array(8).fill(0)];
  expect(imageSize(riff("VP8L", lossless))).toEqual({ width: 4096, height: 1024 });
  const lossy = [0, 0, 0, 0x9d, 0x01, 0x2a, 0x00, 0x02, 0x00, 0x01, ...new Array(8).fill(0)];
  expect(imageSize(riff("VP8 ", lossy))).toEqual({ width: 512, height: 256 });
});

test("knows no size for other bytes", () => {
  expect(imageSize(bytes("GIF89a", new Array(30).fill(0)))).toBeNull();
  expect(imageSize(bytes([0xff, 0xd8, 0x00]))).toBeNull();
});

test("shrinks only what is over the limit, keeping its shape", () => {
  const small = { width: 690, height: 623 };
  expect(limited(small)).toBe(small);
  expect(limited({ width: 3024, height: 3024 })).toEqual({ width: 1024, height: 1024 });
  expect(limited({ width: 4096, height: 2048 })).toEqual({ width: 1024, height: 512 });
  expect(limited({ width: 1522, height: 2158 })).toEqual({ width: 722, height: 1024 });
});
