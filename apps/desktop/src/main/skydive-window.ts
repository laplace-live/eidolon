// Skydive's window on Electron: one transparent window over the display the pointer is on, above
// everything, that lets every click through but those on its island. Its page holds the Skydive
// session, draws Skydive's cursor and shows the island; main hands it the display to capture, and
// Skydive's shortcut while it is on.
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  app,
  BrowserWindow,
  type Display,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  systemPreferences,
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
/** A loaded page that hasn't asked for its screen by then isn't Skydive's: no server answered. */
const ASK_MS = 10_000;
/** The longest a quit waits for the server to end Skydive's session: it answers in a few ms. */
const QUIT_MS = 1000;

export interface SkydiveWindow {
  readonly on: () => boolean;
  /** On over the display the pointer is on. */
  setOn(on: boolean): void;
  /** Off for a quit, once the server has heard: one this app didn't start runs on after it. */
  quit(): Promise<void>;
  contents(): WebContents | null;
}

export interface SkydiveDeps {
  /** Skydive went on or off: the menus' checkbox follows. */
  readonly changed: () => void;
  /** The window is gone, however it went: the backend ends the session its page held. */
  readonly closed: () => Promise<void>;
}

/** The capture source for `display`: the screen source of its id. */
async function sourceOf(display: Display): Promise<string | null> {
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 0, height: 0 },
  });
  return sources.find((source) => source.display_id === String(display.id))?.id ?? null;
}

export function skydiveWindow(deps: SkydiveDeps): SkydiveWindow {
  let win: BrowserWindow | null = null;
  let display: Display | null = null;
  /** Skydive's page asked for its screen: until then, what the window loaded may be the waiting page. */
  let asked = false;
  /** The last window's end, as the server hears of it. */
  let ended: Promise<void> = Promise.resolve();
  const current = (): BrowserWindow | null => (win !== null && !win.isDestroyed() ? win : null);

  function open(): void {
    if (current() !== null) return;
    display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    asked = false;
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
      setTimeout(() => {
        if (win !== w || asked) return;
        mainLog.warn("Eidolon: Skydive's page never came up; Skydive goes off");
        w.destroy();
      }, ASK_MS);
    });
    // Dead over its island, it would take every click on the display.
    contents.on("render-process-gone", () => {
      if (win === w) w.destroy();
    });
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (win === w && isMainFrame && code !== ERR_ABORTED) {
        mainLog.warn(`Eidolon: Skydive's page failed: ${description} (${code}) ${loggedUrl(url)}`);
      }
    });
    screen.on("display-removed", displaysChanged);
    screen.on("display-metrics-changed", displaysChanged);
    w.on("closed", () => {
      if (win !== w) return;
      win = null;
      screen.off("display-removed", displaysChanged);
      screen.off("display-metrics-changed", displaysChanged);
      globalShortcut.unregister(SKYDIVE_SHORTCUT);
      deps.changed();
      ended = deps.closed();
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

  /** Its display went, moved or changed size: Skydive's clicks would land in the wrong places. */
  function displaysChanged(): void {
    const was = display;
    if (was === null || current() === null) return;
    const now = screen.getAllDisplays().find((each) => each.id === was.id)?.bounds;
    const { x, y, width, height } = was.bounds;
    if (now?.x === x && now.y === y && now.width === width && now.height === height) return;
    mainLog.info("Eidolon: Skydive's display changed; Skydive goes off");
    close();
  }

  ipcMain.handle(BRIDGE.skydiveScreen, async (event): Promise<SkydiveScreen> => {
    if (!accepts(BRIDGE.skydiveScreen, ipcSender(event)) || display === null) {
      throw new Error("Only Skydive's page asks for its screen");
    }
    if (!asked) {
      asked = true;
      current()?.showInactive();
    }
    const { bounds, workArea } = display;
    // Asked for even where macOS says no: the first time, that is what makes it ask the owner.
    const source = await sourceOf(display).catch((error: unknown) => {
      mainLog.warn(`Eidolon: no screen for Skydive to watch: ${String(error)}`);
      return null;
    });
    const { x, y, width, height } = bounds;
    return {
      source,
      recording: systemPreferences.getMediaAccessStatus("screen") === "granted",
      display: { x, y, width, height },
      menuBar: Math.max(0, workArea.y - y),
      shortcut: SHORTCUT_LABEL,
    };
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
    async quit() {
      const w = current();
      if (w === null) return;
      const gone = new Promise<void>((resolve) => w.once("closed", () => resolve()));
      w.destroy();
      await gone;
      await Promise.race([ended, delay(QUIT_MS)]);
    },
    contents: () => current()?.webContents ?? null,
  };
}
