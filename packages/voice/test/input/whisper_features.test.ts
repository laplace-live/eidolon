// Copyright (c) 2024-2026, Daily
// Copyright (c) 2026, pipedog contributors
// SPDX-License-Identifier: BSD-2-Clause
//
// Ported from pipedog packages/core/test/test_local_smart_turn_v3_features.test.ts@ce8f8bc
//
// Upstream compares against transformers' WhisperFeatureExtractor, which has no JS counterpart, so
// only the shape checks those comparisons made are ported.
import { expect, test } from "vitest";
import {
  computeWhisperLogMelFeatures,
  WHISPER_NUM_FRAMES,
  WHISPER_NUM_MELS,
} from "../../src/input/whisper_features.ts";

const N_SAMPLES = 128_000; // 8 seconds at 16 kHz

function silence(): Float32Array {
  return new Float32Array(N_SAMPLES);
}

function sweep(): Float32Array {
  const out = new Float32Array(N_SAMPLES);
  for (let i = 0; i < N_SAMPLES; i++) {
    const t = Math.fround((8 * i) / N_SAMPLES);
    out[i] = 0.5 * Math.sin(2 * Math.PI * (200 + ((4000 - 200) * t) / 8) * t);
  }
  return out;
}

// Silence has no variance to divide by, and no energy to take the logarithm of.
test.each([
  ["silence, normalized", silence, true],
  ["a sweep, normalized", sweep, true],
  ["a sweep as it is", sweep, false],
] as const)("features are a finite (80, 800) float32 matrix: %s", (_, audio, doNormalize) => {
  const got = computeWhisperLogMelFeatures(audio(), { doNormalize });
  expect(got).toBeInstanceOf(Float32Array);
  expect(got.length).toBe(WHISPER_NUM_MELS * WHISPER_NUM_FRAMES);
  expect(got.every(Number.isFinite)).toBe(true);
});
