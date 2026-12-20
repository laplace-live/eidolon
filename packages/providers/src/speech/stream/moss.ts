// MOSS's speech API (api.mosi.cn), streamed as raw PCM. A streamed request can't choose the format,
// which each answer's headers name: 48 kHz, in two channels from the 2.0 models and one from 1.5.
import { withoutTrailingSlashes } from "@eidolon/config";
import { errorMessageOf } from "../../http/errors.ts";
import { voiceOf } from "../../resolve.ts";
import { appendBytes } from "../wav.ts";
import { HttpUtterance, SpeechError } from "./http.ts";
import type { SpeechStream, Utterance } from "./index.ts";
import { type KeyedSelection, SpokenText } from "./shared.ts";

const SAMPLE_RATE = 48000;

/** Two channels' frames as one channel's samples, each the mean of its pair. */
async function* downmixed(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  // The start of a frame the last chunk cut off.
  let carry = new Uint8Array(0);
  for await (const chunk of body) {
    const all = appendBytes(carry, chunk);
    const frames = all.length >> 2;
    const from = new DataView(all.buffer, all.byteOffset, all.byteLength);
    const out = new Uint8Array(frames * 2);
    const to = new DataView(out.buffer);
    for (let i = 0; i < frames; i++) {
      to.setInt16(i * 2, (from.getInt16(i * 4, true) + from.getInt16(i * 4 + 2, true)) >> 1, true);
    }
    carry = all.slice(frames * 4);
    yield out;
  }
}

export class MossSpeech implements SpeechStream {
  readonly sampleRate = SAMPLE_RATE;
  readonly #selection: KeyedSelection;
  readonly #text: SpokenText;
  readonly #controller = new AbortController();
  readonly #url: string;
  readonly #voice: string | undefined;

  constructor(selection: KeyedSelection) {
    this.#selection = selection;
    this.#text = new SpokenText(selection);
    this.#url = `${withoutTrailingSlashes(selection.baseUrl as string)}/audio/speech`;
    this.#voice = voiceOf(selection);
  }

  utterance(voice: string | null): Utterance {
    return new HttpUtterance(
      this.#text,
      (text, signal) => this.#audio(text, voice ?? this.#voice, signal),
      { closed: this.#controller.signal, secret: this.#selection.apiKey },
    );
  }

  async close(): Promise<void> {
    this.#controller.abort();
    this.#text.flush();
  }

  async *#audio(
    text: string,
    voice: string | undefined,
    signal: AbortSignal,
  ): AsyncGenerator<Uint8Array> {
    const response = await fetch(this.#url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.#selection.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.#selection.model,
        input: text,
        voice_id: voice,
        stream: true,
        response_format: "pcm",
        stream_format: "audio",
      }),
      signal,
    });
    if (response.status !== 200) {
      const error = errorMessageOf(await response.text());
      throw new SpeechError(`MOSS TTS error: HTTP ${response.status}: ${error}`);
    }
    const rate = response.headers.get("x-sample-rate");
    const channels = response.headers.get("x-channels");
    const bits = response.headers.get("x-bit-depth");
    if (rate !== `${SAMPLE_RATE}` || bits !== "16" || (channels !== "1" && channels !== "2")) {
      await response.body?.cancel().catch(() => {});
      throw new SpeechError(
        `MOSS sent audio Eidolon can't play (x-sample-rate: ${rate}, x-channels: ${channels}, ` +
          `x-bit-depth: ${bits})`,
      );
    }
    if (response.body === null) return;
    yield* channels === "1" ? response.body : downmixed(response.body);
  }
}
