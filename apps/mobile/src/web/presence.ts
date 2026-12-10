// The web app's features/chats/presence.ts as this app has it: the app in front is the tab with focus.
import { AppState } from "react-native";

export function focused(): boolean {
  return AppState.currentState === "active";
}

export function shown(): boolean {
  return AppState.currentState === "active";
}
