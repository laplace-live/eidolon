import { createStore, memoryStorage } from "~/lib/store";

/** The line iOS shows across the top for a moment; Android has its own toast. */
export const toastStore = createStore<{ text: string | null; at: number }>(
  "toast",
  { text: null, at: 0 },
  memoryStorage,
);
