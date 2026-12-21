// Skydive's window on Electron: one transparent window over the display the pointer is on, above
// everything, that lets every click through but those on its island. Its page holds the Skydive
// session, draws Skydive's cursor and shows the island; main hands it the display to capture, and
// Skydive's shortcut while it is on.
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  type Display,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  type WebContents,
} from "electron";
import { accepts, BRIDGE, SKYDIVE_SWITCH, type SkydiveScreen } from "../shared/bridge.ts";
import { mainLog } from "./log.ts";
import { guardSkydiveNavigation } from "./navigation.ts";
import { loggedUrl, SKYDIVE_PAGE } from "./policy.ts";
import { ipcSender } from "./senders.ts";
import { ERR_ABORTED } from "./window.ts";

/** Skydive's shortcut, while it is on: talk to it, and press again to stop. */
const SKYDIVE_SHORTCUT = "Control+Alt+Space";
const SHORTCUT_LABEL = "⌃⌥Space";

export interface SkydiveWindow {
  readonly on: () => boolean;
  /** On over the display the pointer is on. */
  setOn(on: boolean): void;
  contents(): WebContents | null;
}

export interface SkydiveDeps {
  /** Skydive went on or off: the menus' checkbox follows. */
  readonly changed: () => void;
  /** The window is gone, however it went: the backend ends the session its page held. */
  readonly closed: () => void;
}

/** The capture source for `display`: the screen source of its id, or the only one there is. */
async function sourceOf(display: Display): Promise<string | null> {
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 0, height: 0 },
  });
  const own = sources.find((source) => source.display_id === String(display.id));
  return own?.id ?? (sources.length === 1 ? (sources[0]?.id ?? null) : null);
}

export function skydiveWindow(deps: SkydiveDeps): SkydiveWindow {
  let win: BrowserWindow | null = null;
  let display: Display | null = null;
  const current = (): BrowserWindow | null => (win !== null && !win.isDestroyed() ? win : null);

  function open(): void {
    if (current() !== null) return;
    display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const w = new BrowserWindow({
      ...display.bounds,
      show: false,
      title: "Skydive",
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      backgroundColor: "#00000000",
      // A panel takes the composer's typing without bringing the app forward, which would take the
      // keyboard from the app Skydive works in.
      type: "panel",
      acceptFirstMouse: true,
      hiddenInMissionControl: true,
      enableLargerThanScreen: true,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        // It holds the session and draws Skydive's cursor while the owner works elsewhere.
        backgroundThrottling: false,
        additionalArguments: [SKYDIVE_SWITCH],
        preload: join(app.getAppPath(), "dist", "preload", "index.cjs"),
      },
    });
    win = w;
    w.excludedFromShownWindowsMenu = true;
    w.setAlwaysOnTop(true, "screen-saver");
    w.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    w.setIgnoreMouseEvents(true, { forward: true });
    const contents = w.webContents;
    guardSkydiveNavigation(contents, {
      log: mainLog,
      strayed: () => {
        if (win === w) void w.loadURL(SKYDIVE_PAGE).catch(() => {});
      },
    });
    contents.on("did-finish-load", () => {
      if (win === w) w.showInactive();
    });
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (win === w && isMainFrame && code !== ERR_ABORTED) {
        mainLog.warn(`Eidolon: Skydive's page failed: ${description} (${code}) ${loggedUrl(url)}`);
      }
    });
    w.on("closed", () => {
      if (win !== w) return;
      win = null;
      globalShortcut.unregister(SKYDIVE_SHORTCUT);
      deps.changed();
      deps.closed();
    });
    const talk = (): void => current()?.webContents.send(BRIDGE.skydiveTalk);
    if (!globalShortcut.register(SKYDIVE_SHORTCUT, talk)) {
      mainLog.warn(`Eidolon: ${SKYDIVE_SHORTCUT} is taken; Skydive's composer still listens`);
    }
    void w.loadURL(SKYDIVE_PAGE).catch(() => {});
    deps.changed();
  }

  function close(): void {
    current()?.close();
  }

  ipcMain.handle(BRIDGE.skydiveScreen, async (event): Promise<SkydiveScreen> => {
    if (!accepts(BRIDGE.skydiveScreen, ipcSender(event)) || display === null) {
      throw new Error("Only Skydive's page asks for its screen");
    }
    const source = await sourceOf(display);
    if (source === null) throw new Error("No capture source is the display Skydive is on");
    const { x, y, width, height } = display.bounds;
    const menuBar = Math.max(0, display.workArea.y - y);
    return { source, display: { x, y, width, height }, menuBar, shortcut: SHORTCUT_LABEL };
  });
  ipcMain.on(BRIDGE.skydiveHit, (event, over: unknown) => {
    if (!accepts(BRIDGE.skydiveHit, ipcSender(event))) return;
    // Over its island it takes clicks; everywhere else they go through to the app beneath.
    current()?.setIgnoreMouseEvents(over !== true, over === true ? undefined : { forward: true });
  });
  ipcMain.on(BRIDGE.skydiveOff, (event) => {
    if (accepts(BRIDGE.skydiveOff, ipcSender(event))) close();
  });

  return {
    on: () => current() !== null,
    setOn(on) {
      if (on) open();
      else close();
    },
    contents: () => current()?.webContents ?? null,
  };
}
