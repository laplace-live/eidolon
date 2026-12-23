// The Opus seam: the offer's bitrate on every encoder a peer makes.
import { describe, expect, test } from "vitest";
import {
  libopusWasmCodec,
  type OpusCodec,
  type OpusDecoder,
  type OpusDecoderOptions,
  opusCodecAtBitrate,
} from "../src/opus.ts";

describe("opusCodecAtBitrate", () => {
  test("decoders pass through untouched", async () => {
    const asked: OpusDecoderOptions[] = [];
    const made = { sampleRate: 48000, channels: 2 } as OpusDecoder;
    const base: OpusCodec = {
      ...libopusWasmCodec,
      async createDecoder(options) {
        asked.push(options);
        return made;
      },
    };
    const options = { sampleRate: 48000, channels: 2 };
    expect(await opusCodecAtBitrate(base, 8000).createDecoder(options)).toBe(made);
    expect(asked).toEqual([options]);
  });

  test("the bitrate reaches libopus", async () => {
    let seed = 1;
    const noise = new Int16Array(480).map(() => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return (seed % 20000) - 10000;
    });
    const packetBytes = async (bps: number) => {
      const encoder = await opusCodecAtBitrate(libopusWasmCodec, bps).createEncoder({
        sampleRate: 24000,
        channels: 1,
        bitrate: 96000,
      });
      try {
        let packet: Uint8Array = new Uint8Array(0);
        for (let i = 0; i < 5; i++) packet = encoder.encode(noise.slice());
        return packet.length;
      } finally {
        encoder.free();
      }
    };
    const low = await packetBytes(8000);
    const high = await packetBytes(192000);
    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThan(high);
  });
});
