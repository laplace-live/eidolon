// api.ts can't import @eidolon/assistant or @eidolon/engine, so it mirrors the task snapshot, the
// transcript entries and the trusted folders the routes send: the typecheck fails here once a
// mirror drifts.
import type { TaskEntry } from "@eidolon/engine";
import { expect, test } from "vitest";
import type { TaskSnapshot, TrustedFolder } from "../../../../packages/assistant/src/index.ts";
import type {
  TaskEntry as WireTaskEntry,
  TaskSnapshot as WireTaskSnapshot,
  TrustedFolder as WireTrustedFolder,
} from "../../src/local/api.ts";

/** Every field required, at every depth, so an optional field only one side has differs too. */
type Filled<T> = T extends object ? { [K in keyof T]-?: Filled<T[K]> } : T;

type Same<A, B> = [A, Filled<A>] extends [B, Filled<B>]
  ? [B, Filled<B>] extends [A, Filled<A>]
    ? true
    : false
  : false;

test("the wire's task snapshot, transcript entries and trusted folders are the stored ones", () => {
  const snapshot: Same<TaskSnapshot, WireTaskSnapshot> = true;
  const entry: Same<TaskEntry, WireTaskEntry> = true;
  const folder: Same<TrustedFolder, WireTrustedFolder> = true;
  expect([snapshot, entry, folder]).toEqual([true, true, true]);
});
