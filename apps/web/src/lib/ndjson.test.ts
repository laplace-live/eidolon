import { describe, expect, test } from "vitest";
import { LineSplitter, readNdjson } from "./ndjson";

const encode = (text: string) => new TextEncoder().encode(text);

describe("LineSplitter", () => {
  test("cuts the same lines whatever size the chunks are, inside a multi-byte character too", () => {
    const events = [
      { type: "item", item: "2026-01-02 直播回放 🎤.m4a", status: "done" },
      { type: "stage", stage: "transcribe", status: "start" },
      { type: "summary", ok: true, counts: { 成功: 2 } },
    ];
    const payload = encode(events.map((event) => `${JSON.stringify(event)}\n`).join(""));
    const ends = [...payload.entries()].flatMap(([at, byte]) => (byte === 0x0a ? [at + 1] : []));
    for (let size = 1; size <= payload.length; size += 1) {
      const splitter = new LineSplitter();
      const lines = [];
      for (let at = 0; at < payload.length; at += size) {
        lines.push(...splitter.push(payload.subarray(at, at + size)));
      }
      expect(lines.map((line) => JSON.parse(line.text))).toEqual(events);
      expect(lines.map((line) => line.offset)).toEqual(ends);
    }
  });

  test("drops a CR before the newline, and skips blank lines while counting their bytes", () => {
    expect(new LineSplitter().push(encode('{"a":1}\r\n\n  \n{"b":2}\n'))).toEqual([
      { text: '{"a":1}', offset: 9 },
      { text: '{"b":2}', offset: 21 },
    ]);
  });

  test("a chunk the caller reuses doesn't change a held line", () => {
    const splitter = new LineSplitter();
    const chunk = encode('{"a":');
    splitter.push(chunk);
    chunk.fill(0x20);
    expect(splitter.push(encode("1}\n"))).toEqual([{ text: '{"a":1}', offset: 8 }]);
  });
});

describe("readNdjson", () => {
  /** A body that sends `chunks` and then stays open, and whether it was cancelled. */
  function open(...chunks: string[]) {
    const seen = { cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encode(chunk));
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    return { body, seen };
  }

  async function drain<T>(records: AsyncIterable<T>): Promise<T[]> {
    const drained: T[] = [];
    for await (const record of records) drained.push(record);
    return drained;
  }

  test("yields each value with the offset past it, but never a last line without its newline", async () => {
    const body = new Response('{"a":1}\n{"b":2}\n{"c":3}').body as ReadableStream<Uint8Array>;
    // 40 is where the stream was resumed.
    expect(await drain(readNdjson(body, 40))).toEqual([
      { value: { a: 1 }, offset: 48 },
      { value: { b: 2 }, offset: 56 },
    ]);
  });

  test("returning early cancels the body", async () => {
    const { body, seen } = open("{}\n");
    for await (const _ of readNdjson(body)) break;
    expect(seen.cancelled).toBe(true);
  });

  test("a line that isn't JSON fails the read", async () => {
    const { body } = open("{}\nnot json\n");
    await expect(drain(readNdjson(body))).rejects.toThrow(SyntaxError);
  });

  test("a signal aborted already cancels the body unread", async () => {
    const { body, seen } = open("{}\n");
    expect(await drain(readNdjson(body, 0, AbortSignal.abort()))).toEqual([]);
    expect(seen.cancelled).toBe(true);
  });

  test("an abort between two lines hands on no more of them, and cancels the body", async () => {
    const { body, seen } = open('{"a":1}\n{"a":2}\n');
    const controller = new AbortController();
    const values = [];
    for await (const { value } of readNdjson(body, 0, controller.signal)) {
      values.push(value);
      controller.abort();
    }
    expect(values).toEqual([{ a: 1 }]);
    expect(seen.cancelled).toBe(true);
  });

  test("an abort ends a read that waits for the next chunk, and cancels the body", async () => {
    const { body, seen } = open('{"a":1}\n');
    const controller = new AbortController();
    const values = [];
    for await (const { value } of readNdjson(body, 0, controller.signal)) {
      values.push(value);
      setTimeout(() => controller.abort(), 5);
    }
    expect(values).toEqual([{ a: 1 }]);
    expect(seen.cancelled).toBe(true);
  });
});
