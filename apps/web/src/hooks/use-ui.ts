// Follows the data home's ui folder while the page shows: applies theme.json's colors and
// layout.json's layout as they change, runs the mods mods.json turns on (none in safe mode), and
// says once when a file stops checking out or a mod fails in this page.
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import type { UiLayout, UiState } from "@/lib/api";
import { setModHost, stopMods, syncMods } from "@/lib/mods";
import { statusQuery } from "@/lib/query";
import { safeMode } from "@/lib/safe-mode";
import {
  confirmUiLayout,
  keepUiLayout,
  setUiLayout,
  subscribeUiLayout,
  type UiLayoutState,
  uiLayoutState,
} from "@/lib/ui-layout";
import { followUi } from "@/lib/ui-live";
import { applyUiTheme, keepUiTheme } from "@/lib/ui-theme";

/** layout.json as the page has it, and whether the server has said so since the page loaded. */
export function useUiLayoutState(): UiLayoutState {
  return useSyncExternalStore(subscribeUiLayout, uiLayoutState, uiLayoutState);
}

/** layout.json as the page has it; null for the app's own. */
export function useUiLayout(): UiLayout | null {
  return useUiLayoutState().layout;
}

export function useUiFolder(): void {
  const { t } = useLingui();
  const [, navigate] = useLocation();
  // The version alone, so the app's routes, which call this, render again only when it changes.
  const version = useQuery({ ...statusQuery, select: (status) => status.version }).data ?? "";
  /** The theme last applied, as JSON: a state that changes only the layout leaves the style be. */
  const applied = useRef<string | null>(null);
  /** The state before, whose problems the page has said. */
  const last = useRef<UiState | null>(null);

  useEffect(() => {
    setModHost({
      version,
      navigate: (path) => navigate(path),
      failed: (name, message) => {
        toast.error(t`The mod ${name} failed.`, { description: message });
      },
    });
  }, [version, navigate, t]);

  // The mods stop with the app's routes, as the session locks; a new language changes no mod.
  useEffect(() => stopMods, []);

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
        // A file that hasn't checked out since the server started leaves the page what it shows.
        const theme = JSON.stringify(state.theme);
        if ((state.theme !== null || state.themeProblem === null) && theme !== applied.current) {
          applyUiTheme(state.theme);
          keepUiTheme(state.theme);
          applied.current = theme;
        }
        if (state.layout !== null || state.layoutProblem === null) {
          setUiLayout(state.layout);
          keepUiLayout(state.layout);
        } else {
          confirmUiLayout();
        }
        const before = last.current;
        if (state.themeProblem !== null && state.themeProblem !== before?.themeProblem) {
          toast.warning(t`theme.json has a problem, so the app keeps the colors it had.`, {
            description: state.themeProblem,
          });
        }
        if (state.layoutProblem !== null && state.layoutProblem !== before?.layoutProblem) {
          toast.warning(t`layout.json has a problem, so the app keeps the layout it had.`, {
            description: state.layoutProblem,
          });
        }
        syncMods(state.mods, state.modsProblem, !safeMode());
        if (state.modsProblem !== null && state.modsProblem !== before?.modsProblem) {
          toast.warning(t`mods.json has a problem, so the app keeps the mods it had on.`, {
            description: state.modsProblem,
          });
        }
        last.current = state;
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
