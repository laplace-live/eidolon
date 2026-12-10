import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** Whether the app is the one in front: behind, it still runs for a while with no one watching. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const app = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => app.remove();
  }, []);
  return active;
}
