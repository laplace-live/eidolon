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
    // A change asked for while the computer is away fails now, not when the link comes back,
    // long after the page that asked for it has gone.
    mutations: { networkMode: "always" },
  },
});

// The web app's query keys don't name the computer: another one's chats, tasks and personas go
// as the tunnel moves to it, and what is on screen asks the new one, as the web's host switch does.
let answering = linkStore.get().hostId;
linkStore.subscribe(() => {
  const host = linkStore.get().hostId;
  if (host === null || host === answering) return;
  if (answering !== null) void queryClient.resetQueries();
  answering = host;
});
