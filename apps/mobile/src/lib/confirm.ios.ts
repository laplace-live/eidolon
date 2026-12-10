import { msg } from "@lingui/core/macro";
import { Alert } from "react-native";
import { i18n } from "~/lib/i18n";
import type { ConfirmOptions } from "./confirm.types";

export type { ConfirmOptions };

/** The system's alert; resolves true on yes, false on cancel. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(options.title, options.message, [
      {
        text: options.cancelLabel ?? i18n._(msg`Cancel`),
        style: "cancel",
        onPress: () => resolve(false),
      },
      {
        text: options.confirmLabel,
        style: options.destructive ? "destructive" : "default",
        onPress: () => resolve(true),
      },
    ]),
  );
}

/** The system's alert with only an OK button. */
export function inform(title: string, message?: string): Promise<void> {
  return new Promise((resolve) =>
    Alert.alert(title, message, [{ text: i18n._(msg`OK`), onPress: () => resolve() }]),
  );
}

/** iOS presents its alerts itself (confirm.android.tsx). */
export function DialogHost() {
  return null;
}
