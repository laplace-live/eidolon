// The keys this phone's notices are sealed with, one a paired computer. The notification service
// extension opens a notice with no app running, so they stay where both can read: the app group's
// defaults (targets/notification-service/NotificationService.swift reads the same name).
import { ExtensionStorage } from "@bacons/apple-targets";

export const PUSH_GROUP = "group.live.laplace.eidolon.mobile";
const NAME = "pushKeys";

const storage = new ExtensionStorage(PUSH_GROUP);

export type PushKeys = Readonly<Record<string, string>>;

export async function readKeys(): Promise<PushKeys> {
  try {
    const keys: unknown = JSON.parse(storage.get(NAME) ?? "{}");
    return typeof keys === "object" && keys !== null ? (keys as PushKeys) : {};
  } catch {
    return {};
  }
}

export async function writeKeys(keys: PushKeys): Promise<void> {
  storage.set(NAME, JSON.stringify(keys));
}
