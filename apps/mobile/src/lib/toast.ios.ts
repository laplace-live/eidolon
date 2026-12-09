import { toastStore } from "~/lib/toast-store";

/** A line shown for a moment, such as why a request failed. */
export function toast(text: string): void {
  toastStore.set({ text, at: Date.now() });
}
