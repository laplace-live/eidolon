import { ToastAndroid } from "react-native";

/** A line shown for a moment, such as why a request failed. */
export function toast(text: string): void {
  ToastAndroid.show(text, ToastAndroid.LONG);
}

/** Android shows its toasts itself (toast.ios.tsx). */
export function ToastHost() {
  return null;
}
