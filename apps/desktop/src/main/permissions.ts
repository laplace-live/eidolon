// The page's permissions, on the session before its first load: with no handlers,
// Electron grants every request and passes every check. policy.ts decides; this asks macOS for the
// microphone and says where to turn it on once it's been denied, but never in background mode,
// and picks the screen a call shares where macOS's own picker can't.
import {
  app,
  BrowserWindow,
  type DesktopCapturerSource,
  desktopCapturer,
  type Session,
  screen,
  systemPreferences,
  type WebContents,
  webContents,
} from "electron";
import { backgroundMicrophone, FAKE_MEDIA_DEVICE } from "./background.ts";
import { background } from "./instance.ts";
import { mainLog } from "./log.ts";
import { native } from "./native.ts";
import { checkAllows, isAppOrigin, microphoneStep, requestAction } from "./policy.ts";
import type { Strings } from "./strings.ts";

export interface PermissionContext {
  /** Whether `contents` is the app window's. */
  readonly isWindow: (contents: WebContents | null) => boolean;
  /** Whether `contents` is Skydive's window's. */
  readonly isSkydive: (contents: WebContents | null) => boolean;
  readonly strings: () => Strings;
}

async function microphone({ text, label }: Strings): Promise<boolean> {
  if (background) {
    return backgroundMicrophone(app.commandLine.hasSwitch(FAKE_MEDIA_DEVICE), mainLog);
  }
  const step = microphoneStep(
    process.platform,
    process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("microphone") : "",
  );
  if (step === "grant") return true;
  if (step === "ask") return systemPreferences.askForMediaAccess("microphone");
  // No owner window: the box stands on its own, whatever the page does meanwhile.
  await native.messageBox({
    type: "warning",
    title: "LAPLACE Eidolon",
    message: text.microphoneTitle,
    detail: text.microphone,
    buttons: [label.ok],
    noLink: true,
  });
  return false;
}

/** The screen the app window is on, as getDisplayMedia shares it. */
async function windowScreen(contents: WebContents): Promise<DesktopCapturerSource | null> {
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 0, height: 0 },
  });
  const window = BrowserWindow.fromWebContents(contents);
  const display =
    window === null ? screen.getPrimaryDisplay() : screen.getDisplayMatching(window.getBounds());
  return sources.find((source) => source.display_id === String(display.id)) ?? null;
}

export function guardPermissions(session: Session, context: PermissionContext): void {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const window = context.isWindow(contents);
    const skydive = context.isSkydive(contents);
    // A screen to share would open macOS's picker or record the owner's screen, as Skydive's would.
    const action =
      background && (permission === "display-capture" || skydive)
        ? "deny"
        : requestAction(permission, {
            window,
            skydive,
            mainFrame: details.isMainFrame,
            mediaTypes: "mediaTypes" in details ? details.mediaTypes : undefined,
            securityOrigin: "securityOrigin" in details ? details.securityOrigin : undefined,
            frameOrigin: window ? contents.mainFrame.origin : null,
          });
    if (action === "grant") {
      callback(true);
      return;
    }
    if (action === "deny") {
      const types = "mediaTypes" in details ? (details.mediaTypes ?? []).join("+") : "";
      const who = skydive ? " (Skydive)" : "";
      mainLog.info(
        `Eidolon: denied the page${who} ${permission}${types === "" ? "" : ` ${types}`}`,
      );
      callback(false);
      return;
    }
    microphone(context.strings()).then(callback, (error: unknown) => {
      mainLog.warn(`Eidolon: macOS's microphone access failed: ${String(error)}`);
      callback(false);
    });
  });
  // macOS 15's own picker lets the owner choose a screen or a window, and never calls this: it
  // stands in elsewhere with the screen the app window is on.
  session.setDisplayMediaRequestHandler(
    (request, callback) => {
      const { frame } = request;
      const contents = frame === null ? undefined : webContents.fromFrame(frame);
      if (
        contents === undefined ||
        frame?.parent !== null ||
        !context.isWindow(contents) ||
        !request.videoRequested ||
        !isAppOrigin(request.securityOrigin)
      ) {
        callback(null);
        return;
      }
      windowScreen(contents).then(
        (source) => callback(source === null ? null : { video: source }),
        (error: unknown) => {
          mainLog.warn(`Eidolon: no screen to share: ${String(error)}`);
          callback(null);
        },
      );
    },
    { useSystemPicker: true },
  );
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    checkAllows(permission, requestingOrigin, {
      window: context.isWindow(contents),
      skydive: context.isSkydive(contents),
      mediaType: details.mediaType,
    }),
  );
}
