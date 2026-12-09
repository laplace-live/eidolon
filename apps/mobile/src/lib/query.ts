import { focusManager, onlineManager, QueryClient } from "@tanstack/react-query";
import { AppState } from "react-native";
import { linkStore } from "~/lib/subspace/hosts";
import { ApiError } from "~/web/api";

// A query runs while the app is in front and the tunnel is up: one made before then waits for
// both, and each comes back with its queries read again.
focusManager.setEventListener((setFocused) => {
  const subscription = AppState.addEventListener("change", (state) =>
    setFocused(state === "active"),
  );
  return () => subscription.remove();
});
onlineManager.setEventListener((setOnline) => {
  const tell = () => setOnline(linkStore.get().status === "connected");
  tell();
  return linkStore.subscribe(tell);
});

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // What the host refused it would refuse again.
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400) && count < 2,
      staleTime: 2_000,
    },
  },
});
