// The keys this phone's notices are sealed with, one a paired computer, in the Keystore: the
// background task that opens a notice (task.ts) reads them with no screen up.
import * as SecureStore from "expo-secure-store";

const NAME = "eidolon.push-keys";

export type PushKeys = Readonly<Record<string, string>>;

export async function readKeys(): Promise<PushKeys> {
  try {
    const keys: unknown = JSON.parse((await SecureStore.getItemAsync(NAME)) ?? "{}");
    return typeof keys === "object" && keys !== null ? (keys as PushKeys) : {};
  } catch {
    return {};
  }
}

export async function writeKeys(keys: PushKeys): Promise<void> {
  await SecureStore.setItemAsync(NAME, JSON.stringify(keys));
}
