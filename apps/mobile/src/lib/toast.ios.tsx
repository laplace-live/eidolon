import { useEffect } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "~/components/ui/Text";
import { createStore, memoryStorage, useStore } from "~/lib/store";

const SHOWN_MS = 3500;

const toastStore = createStore<{ text: string | null; at: number }>(
  "toast",
  { text: null, at: 0 },
  memoryStorage,
);

/** A line shown for a moment, such as why a request failed. */
export function toast(text: string): void {
  toastStore.set({ text, at: Date.now() });
}

/** iOS has no toast of its own: a line under the status bar that leaves by itself. */
export function ToastHost() {
  const insets = useSafeAreaInsets();
  const text = useStore(toastStore, (toast) => toast.text);
  const at = useStore(toastStore, (toast) => toast.at);
  useEffect(() => {
    if (text === null) return;
    const timer = setTimeout(() => {
      if (toastStore.get().at === at) toastStore.set({ text: null, at });
    }, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [text, at]);
  if (text === null) return null;
  return (
    <View
      pointerEvents="none"
      className="absolute inset-x-4 items-center"
      style={{ top: insets.top + 8 }}
    >
      <View className="rounded-2xl bg-inverse-surface px-4 py-3">
        <Text tone="none" variant="subhead" className="text-inverse-on-surface" testID="toast">
          {text}
        </Text>
      </View>
    </View>
  );
}
