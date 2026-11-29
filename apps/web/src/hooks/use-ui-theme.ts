// Follows the data home's ui folder while the page shows: applies theme.json's colors as they
// change, and says once when the file stops checking out.
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { applyUiTheme, followUi, keepUiTheme } from "@/lib/ui-theme";

export function useUiTheme(): void {
  const { t } = useLingui();
  const shown = useRef<string | null>(null);

  useEffect(() => {
    let controller: AbortController | null = null;
    const follow = () => {
      // A hidden tab lets its stream go: a browser keeps six connections to a server for all of
      // its tabs together.
      if (document.visibilityState !== "visible") {
        controller?.abort();
        controller = null;
        return;
      }
      if (controller !== null) return;
      controller = new AbortController();
      void followUi(controller.signal, (state) => {
        applyUiTheme(state.theme);
        keepUiTheme(state.theme);
        if (state.themeProblem !== null && state.themeProblem !== shown.current) {
          toast.warning(t`theme.json has a problem, so the app keeps the colors it had.`, {
            description: state.themeProblem,
          });
        }
        shown.current = state.themeProblem;
      });
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      controller?.abort();
    };
  }, [t]);
}
