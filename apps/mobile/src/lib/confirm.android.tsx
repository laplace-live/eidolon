import { AlertDialog, Button, Host, Text, TextButton } from "@expo/ui/jetpack-compose";
import { useLingui } from "@lingui/react/macro";
import { useLocked } from "~/components/LockGate";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { createStore, memoryStorage, useStore } from "~/lib/store";
import type { ConfirmOptions } from "./confirm.types";

export type { ConfirmOptions };

/** The dialog that is open: with no `confirmLabel` it only informs, under a lone OK. */
interface Asked extends Omit<ConfirmOptions, "confirmLabel"> {
  confirmLabel?: string;
  resolve(yes: boolean): void;
}

const dialogStore = createStore<{ asked: Asked | null }>("dialog", { asked: null }, memoryStorage);

/** Opens a dialog; one still open is answered as dismissed. */
function ask(asked: Asked): void {
  const previous = dialogStore.get().asked;
  dialogStore.set({ asked });
  previous?.resolve(false);
}

/** Material 3's dialog; resolves true on yes, false on cancel, back or a tap outside. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => ask({ ...options, resolve }));
}

/** Material 3's dialog with only an OK button. */
export function inform(title: string, message?: string): Promise<void> {
  return new Promise((resolve) => ask({ title, message, resolve: () => resolve() }));
}

/**
 * Draws the open dialog with Compose's AlertDialog, in a window of its own over the app. That
 * window would stand over App Lock's cover too: under the lock the dialog waits, hidden.
 */
export function DialogHost() {
  const { t } = useLingui();
  const asked = useStore(dialogStore, (state) => state.asked);
  const locked = useLocked();
  const scheme = useColorScheme();
  const colors = useColors();
  if (!asked || locked) return null;

  const answer = (yes: boolean) => {
    if (dialogStore.get().asked !== asked) return;
    dialogStore.set({ asked: null });
    asked.resolve(yes);
  };
  return (
    <Host matchContents colorScheme={scheme} style={{ position: "absolute" }}>
      <AlertDialog
        onDismissRequest={() => answer(false)}
        colors={{
          containerColor: colors.surfaceContainerHigh,
          titleContentColor: colors.onSurface,
          textContentColor: colors.onSurfaceVariant,
        }}
      >
        <AlertDialog.Title>
          <Text style={{ typography: "headlineSmall" }}>{asked.title}</Text>
        </AlertDialog.Title>
        {asked.message ? (
          <AlertDialog.Text>
            <Text style={{ typography: "bodyMedium" }}>{asked.message}</Text>
          </AlertDialog.Text>
        ) : null}
        <AlertDialog.ConfirmButton>
          <Button
            onClick={() => answer(true)}
            colors={
              asked.destructive
                ? { containerColor: colors.error, contentColor: colors.onError }
                : { containerColor: colors.primary, contentColor: colors.onPrimary }
            }
          >
            <Text style={{ typography: "labelLarge" }}>{asked.confirmLabel ?? t`OK`}</Text>
          </Button>
        </AlertDialog.ConfirmButton>
        {asked.confirmLabel ? (
          <AlertDialog.DismissButton>
            <TextButton onClick={() => answer(false)} colors={{ contentColor: colors.primary }}>
              <Text style={{ typography: "labelLarge" }}>{asked.cancelLabel ?? t`Cancel`}</Text>
            </TextButton>
          </AlertDialog.DismissButton>
        ) : null}
      </AlertDialog>
    </Host>
  );
}
