// /api/local/personas/:id/call-sound: what her calls play while they ring. Her call.sound picks a
// bundled sound, none, or her own file, which an upload writes as call-sound.<ext> by its bytes.
import "../../../../packages/config/test/isolated-guard.ts";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { personaHomeDir } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { CALL_SOUNDS, MAX_CALL_SOUND_BYTES } from "../../src/local/api.ts";
import { sniffAudio } from "../../src/local/call-sound.ts";
import { type Booted, bootFixture, cleanUpBoot } from "./harness.ts";

let booted: Booted;
const saved = new Map<string, string | undefined>();

beforeEach(async () => {
  booted = await bootFixture();
});

afterEach(async () => {
  await booted.stop();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
  cleanUpBoot();
});

const MILKY = "milky-green";
const ascii = (text: string) => [...new TextEncoder().encode(text)];
const MP3 = Uint8Array.from([...ascii("ID3"), 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64]);
const WAV = Uint8Array.from([...ascii("RIFF"), 36, 0, 0, 0, ...ascii("WAVEfmt "), 16, 0, 0, 0]);

async function call(method: string, path: string, body?: unknown, type = "application/json") {
  const response = await fetch(`${booted.base}/api/local${path}`, {
    method,
    headers: { ...booted.session, "Content-Type": type },
    body:
      body === undefined || body instanceof Uint8Array
        ? (body as BodyInit | undefined)
        : JSON.stringify(body),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  let parsed: any = bytes;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Not JSON: a sound's bytes.
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

const state = async () => (await call("GET", `/personas/${MILKY}/call-sound`)).body;
const upload = (bytes: Uint8Array) =>
  call("PUT", `/personas/${MILKY}/call-sound/file`, bytes, "audio/mpeg");
const setSound = (value: unknown) =>
  call("PUT", "/settings", { scope: "persona", persona: MILKY, values: { "call.sound": value } });
const ownSetting = () =>
  parseYaml(readFileSync(join(personaHomeDir(MILKY), "persona.yaml"), "utf8")).call;

describe("sniffAudio", () => {
  test("types a sound by its first bytes, whatever its name", () => {
    const type = (bytes: number[]) => sniffAudio(Uint8Array.from(bytes))?.type ?? null;
    expect(type([...MP3])).toBe("audio/mpeg");
    // An MPEG audio frame with no tag, and an ADTS frame, whose layer bits are 00.
    expect(type([0xff, 0xfb, 0x90, 0x64])).toBe("audio/mpeg");
    expect(type([0xff, 0xf1, 0x50, 0x80])).toBe("audio/aac");
    expect(type([0, 0, 0, 0x20, ...ascii("ftypM4A ")])).toBe("audio/mp4");
    expect(type([...ascii("OggS"), 0, 2])).toBe("audio/ogg");
    expect(type([...WAV])).toBe("audio/wav");
    expect(type([...ascii("fLaC"), 0])).toBe("audio/flac");
    expect(type([0x1a, 0x45, 0xdf, 0xa3, 0x9f])).toBe("audio/webm");
    for (const other of [ascii("<svg/>"), ascii("RIFF\x04\0\0\0WEBPVP8 "), [0x89, 0x50], []]) {
      expect(type(other)).toBeNull();
    }
  });
});

describe("her calling sound", () => {
  test("is the first bundled sound while she sets none, with no file of hers", async () => {
    expect(CALL_SOUNDS[0]).toBe("librem-5");
    expect(await state()).toEqual({ sound: "librem-5", file: null });
    const file = await call("GET", `/personas/${MILKY}/call-sound/file`);
    expect([file.status, file.body.error.code]).toEqual([404, "not-found"]);
  });

  test("PUT settings takes a bundled sound or none in any case, and her file only once she has one", async () => {
    expect((await setSound("Ocean")).status).toBe(200);
    expect(ownSetting()).toEqual({ sound: "ocean" });
    expect((await state()).sound).toBe("ocean");
    expect((await setSound("none")).status).toBe(200);
    expect((await state()).sound).toBe("none");
    for (const refused of ["own", "bell", "librem 5"]) {
      const answer = await setSound(refused);
      expect([refused, answer.status, answer.body.error.code]).toEqual([
        refused,
        400,
        "invalid-setting",
      ]);
    }
    expect((await setSound(null)).status).toBe(200);
    expect(await state()).toEqual({ sound: "librem-5", file: null });
  });

  test("an upload is kept by its bytes as her only file, served as what it is, and picked", async () => {
    const mp3 = await upload(MP3);
    expect([mp3.status, mp3.body]).toEqual([
      200,
      { sound: "own", file: { name: "call-sound.mp3", source: "own", size: MP3.length } },
    ]);
    expect(ownSetting()).toEqual({ sound: "own" });
    const served = await call("GET", `/personas/${MILKY}/call-sound/file`);
    expect(served.status).toBe(200);
    expect(Buffer.from(served.body)).toEqual(Buffer.from(MP3));
    expect({
      type: served.headers.get("content-type"),
      sniff: served.headers.get("x-content-type-options"),
      cache: served.headers.get("cache-control"),
    }).toEqual({ type: "audio/mpeg", sniff: "nosniff", cache: "no-store" });
    // Another type replaces it: one file at the root of her folder, beside persona.yaml.
    expect((await upload(WAV)).body.file.name).toBe("call-sound.wav");
    expect(readdirSync(personaHomeDir(MILKY)).sort()).toEqual(["call-sound.wav", "persona.yaml"]);
    expect((await setSound("own")).status).toBe(200);
  });

  test("a persona.yaml that doesn't read refuses an upload before her file changes", async () => {
    await upload(MP3);
    const folder = personaHomeDir(MILKY);
    writeFileSync(join(folder, "persona.yaml"), "call: [\n");
    const refused = await upload(WAV);
    expect([refused.status, refused.body.error.code]).toEqual([409, "conflict"]);
    expect(readdirSync(folder).sort()).toEqual(["call-sound.mp3", "persona.yaml"]);
    expect(readFileSync(join(folder, "call-sound.mp3"))).toEqual(Buffer.from(MP3));
  });

  test("refuses what isn't audio and past 5 MB, keeping what she has", async () => {
    await upload(MP3);
    await setSound("classic");
    const svg = await upload(Uint8Array.from(ascii("<svg/>")));
    expect([svg.status, svg.body.error.code]).toEqual([415, "unsupported-media-type"]);
    const big = new Uint8Array(MAX_CALL_SOUND_BYTES + 1);
    big.set(MP3);
    const large = await upload(big);
    expect([large.status, large.body.error.code]).toEqual([413, "payload-too-large"]);
    expect(await state()).toEqual({
      sound: "classic",
      file: { name: "call-sound.mp3", source: "own", size: MP3.length },
    });
  });

  test("DELETE takes her file, and her pick of it, so she rings with the default again", async () => {
    await upload(MP3);
    const removed = await call("DELETE", `/personas/${MILKY}/call-sound/file`);
    expect([removed.status, removed.body]).toEqual([200, { sound: "librem-5", file: null }]);
    expect(existsSync(join(personaHomeDir(MILKY), "call-sound.mp3"))).toBe(false);
    expect(ownSetting()).toBeUndefined();
    const again = await call("DELETE", `/personas/${MILKY}/call-sound/file`);
    expect([again.status, again.body.error.code]).toEqual([404, "not-found"]);
  });

  test("DELETE leaves a pick other than her file alone", async () => {
    await upload(MP3);
    await setSound("phobos");
    expect((await call("DELETE", `/personas/${MILKY}/call-sound/file`)).body).toEqual({
      sound: "phobos",
      file: null,
    });
    expect(ownSetting()).toEqual({ sound: "phobos" });
  });

  test("the environment's CALL_SOUND is the default for a persona who sets none", async () => {
    saved.set("CALL_SOUND", process.env.CALL_SOUND);
    process.env.CALL_SOUND = "minimal";
    expect((await state()).sound).toBe("minimal");
    await setSound("laplace");
    expect((await state()).sound).toBe("laplace");
    // Her own, with no file of hers, rings with the first bundled sound.
    process.env.CALL_SOUND = "own";
    await setSound(null);
    expect((await state()).sound).toBe("librem-5");
  });
});
