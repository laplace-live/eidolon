import { ToastAndroid } from "react-native";

/** A line shown for a moment, such as why a request failed. */
export function toast(text: string): void {
  ToastAndroid.show(text, ToastAndroid.LONG);
}
