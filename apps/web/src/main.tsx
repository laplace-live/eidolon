import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { connectDesktop, subscribeWindowShows, windowShows } from "@/lib/desktop";
import { createQueryClient } from "@/lib/query";
import { takeSafeMode } from "@/lib/safe-mode";
import { exchangeLinkCode, takeLinkCode } from "@/lib/session";
import { initTheme } from "@/lib/theme";
import { initUiLayout } from "@/lib/ui-layout";
import { initUiTheme } from "@/lib/ui-theme";
import { checkForUpdates } from "@/lib/update-check";
import { dynamicActivate, initialLang } from "@/locales/i18n";
import { createRouter } from "@/router";
import "@/index.css";

initTheme();
initUiTheme();
initUiLayout();

/** The tab's session storage, which a browser can refuse a page. */
function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

// Before the router reads the address bar, so the code never enters its history.
const code = takeLinkCode(window.location, window.history);
takeSafeMode(window.location, window.history, sessionStorageOrNull());
const exchanged = code ? exchangeLinkCode(code) : Promise.resolve(null);

let router: ReturnType<typeof createRouter> | undefined;
const queryClient = createQueryClient(() => void router?.revalidate());
router = createRouter({ queryClient, exchanged });

let resolveMounted!: () => void;
const mounted = new Promise<void>((resolve) => {
  resolveMounted = resolve;
});

function MarkMounted() {
  useEffect(() => {
    resolveMounted();
  }, []);
  return null;
}

// Wait for locale activation and <Toaster /> mount before firing check-updates so toasts are localized and visible.
connectDesktop(
  (to) => void router?.navigate(to),
  () => void mounted.then(checkForUpdates),
);
// Hidden while it feeds the desktop companion, the desktop app's window still runs this page, and
// an animation running would keep it drawing: index.css pauses them under the mark.
const markWindowShows = () => {
  document.documentElement.toggleAttribute("data-window-hidden", !windowShows());
};
subscribeWindowShows(markWindowShows);
// A page loaded while the window is hidden heard so before it listened.
markWindowShows();

// Rendered once a language is active: the viewer's, else English.
void dynamicActivate(initialLang()).then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            {router.element}
            <Toaster />
            <MarkMounted />
          </TooltipProvider>
        </QueryClientProvider>
      </I18nProvider>
    </StrictMode>,
  );
});
