import { expect, test } from "vitest";
import { deviceProblemOf, micProblemOf, probeMic } from "./media";

const named = (name: string) => Object.assign(new Error(name), { name });

test("the browser's error names what is wrong with the mic, or nothing it knows", () => {
  for (const [error, problem] of [
    [named("NotAllowedError"), "denied"],
    [named("SecurityError"), "denied"],
    [named("NotReadableError"), "busy"],
    [named("NotFoundError"), "missing"],
    [named("OverconstrainedError"), "missing"],
    [named("AbortError"), "unknown"],
    ["NotAllowedError", "unknown"],
    [null, "unknown"],
  ] as const) {
    expect([error, micProblemOf(error)]).toEqual([error, problem]);
  }
});

test("mid-call, the error the media manager attached comes before its own type", () => {
  const caused = (type: string, cause: string) => ({
    type,
    details: { sourceError: named(cause) },
  });
  expect(deviceProblemOf(caused("unknown", "NotAllowedError"))).toBe("denied");
  expect(deviceProblemOf(caused("permissions", "NotReadableError"))).toBe("busy");
  expect(deviceProblemOf(caused("constraints", "X"))).toBe("missing");
  expect(deviceProblemOf({ type: "in-use" })).toBe("busy");
  expect(deviceProblemOf({ type: "undefined-mediadevices" })).toBe("insecure");
  expect(deviceProblemOf({ type: "unknown" })).toBe("unknown");
});

test("the mic is opened once and released; a refusal says why, and an insecure page has none", async () => {
  const requests: unknown[] = [];
  let stopped = 0;
  const media = {
    getUserMedia: async (constraints?: MediaStreamConstraints) => {
      requests.push(constraints);
      return { getTracks: () => [{ stop: () => stopped++ }] } as unknown as MediaStream;
    },
  };
  expect(await probeMic(media)).toBeNull();
  expect([requests, stopped]).toEqual([[{ audio: true }], 1]);
  const refused = { getUserMedia: () => Promise.reject(named("NotReadableError")) };
  expect(await probeMic(refused)).toBe("busy");
  expect(await probeMic(undefined)).toBe("insecure");
});
