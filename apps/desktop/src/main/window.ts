// The app's main window: no system title bar, its bounds kept across launches, closed only by
// a quit. Main keeps whether it shows itself: Electron reports an occluded window as hidden. In
// background mode main keeps that state alone, and never puts the window on screen.
import { release } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, nativeTheme, screen } from "electron";
import { GLASS_SWITCH } from "../shared/bridge.ts";
import { backgroundWindowOptions, showCalls } from "./background.ts";
import { background } from "./instance.ts";
import { mainLog } from "./log.ts";
import { loggedUrl } from "./policy.ts";
import {
  BOUNDS_FILE,
  backgroundColor,
  chromeOptions,
  hasWindowGlass,
  keptMaximized,
  MIN_SIZE,
  placement,
  readBounds,
  workAreas,
  writeBounds,
} from "./window-options.ts";

const SAVE_AFTER_MS = 500;
/** did-fail-load's code for a load that another replaced, such as main's own next page. */
export const ERR_ABORTED = -3;

let window: BrowserWindow | null = null;
/**
 * Whether the window shows, as main left it: hidden by a close, shown by a launch or a click. Only
 * main's own calls move it: on macOS Electron fires show and hide as fullscreen comes and goes.
 */
let shown = false;
/** Its first page has painted. Until then it stays hidden, whatever asks to show it. */
let painted = false;
/** The saved maximized state, for the window's first showing, which a hidden start puts off. */
let maximizeAtFirstShow = false;
/** onWindowShows' listener, and what it last heard. */
let showsListener: ((shows: boolean) => void) | null = null;
let reportedShows = false;

/** Moves main's shown state; each change to what the window is goes to main.log, for the smokes. */
function setShown(next: { readonly shown?: boolean; readonly painted?: boolean }): void {
  const before = shown && painted;
  shown = next.shown ?? shown;
  painted = next.painted ?? painted;
  const after = shown && painted;
  if (after !== before) mainLog.info(`Eidolon: the window is ${after ? "shown" : "hidden"}`);
  reportShows();
}

/** The window, while it exists: a page's window.close() destroys it, and a launch makes another. */
export function mainWindow(): BrowserWindow | null {
  return window !== null && !window.isDestroyed() ? window : null;
}

/** Whether the window shows as main left it, painted and not minimized. */
export function windowShows(): boolean {
  const win = mainWindow();
  return win !== null && shown && painted && !win.isMinimized();
}

/**
 * Called with windowShows() at each change: setShown's, the window's minimize and restore, and its
 * close. One listener, kept here.
 */
export function onWindowShows(listener: (shows: boolean) => void): void {
  showsListener = listener;
}

function reportShows(): void {
  const shows = windowShows();
  if (shows === reportedShows) return;
  reportedShows = shows;
  showsListener?.(shows);
}

function boundsFile(): string {
  return join(app.getPath("userData"), BOUNDS_FILE);
}

function saveBounds(win: BrowserWindow, maximized: boolean): void {
  if (win.isDestroyed()) return;
  try {
    writeBounds(boundsFile(), { ...win.getNormalBounds(), maximized });
  } catch (error) {
    mainLog.warn(`Eidolon: couldn't keep the window's bounds: ${String(error)}`);
  }
}

/** What a new window does besides showing: the rest of main hooks it up here. */
export interface WindowHooks {
  /** Before its first load, so nothing on the page runs unguarded. */
  readonly created: (win: BrowserWindow) => void;
  /** Whether a close hides the window instead: always, but once a quit is under way. */
  readonly hidesOnClose: () => boolean;
  /** After a close hid it. */
  readonly hidOnClose: () => void;
  /** A page gone wrong: a load other than an abort, the preload, or the renderer. */
  readonly failed: (detail: string) => void;
}

/**
 * Hidden until its first page is ready to paint, at the bounds it had last; with `hidden`, until
 * something shows it. A hidden window still hears Windows' session end, which a missing one wouldn't.
 */
export function createWindow(hooks: WindowHooks, hidden = false): BrowserWindow {
  const saved = placement(
    readBounds(boundsFile()),
    workAreas(screen.getPrimaryDisplay(), screen.getAllDisplays()),
  );
  const dark = nativeTheme.shouldUseDarkColors;
  const osRelease = release();
  const glass = hasWindowGlass(process.platform, osRelease);
  const win = new BrowserWindow({
    ...(saved.x === undefined ? {} : { x: saved.x, y: saved.y }),
    width: saved.width,
    height: saved.height,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: "LAPLACE Eidolon",
    backgroundColor: backgroundColor(process.platform, dark, osRelease),
    ...chromeOptions(process.platform, dark, osRelease),
    ...backgroundWindowOptions(process.platform, background),
    webPreferences: {
      preload: join(app.getAppPath(), "dist", "preload", "index.cjs"),
      ...(glass ? { additionalArguments: [GLASS_SWITCH] } : {}),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  window = win;
  // It shows once its first page paints, unless it starts hidden or a quit hides it first.
  shown = !hidden;
  painted = false;
  maximizeAtFirstShow = saved.maximized;
  win.once("ready-to-show", () => {
    setShown({ painted: true });
    // maximize() shows a hidden window at once, before anything has painted.
    if (shown) bringForward(win, takeMaximize());
  });
  // Main owns the title: the page's <title> would name the window after each page.
  win.on("page-title-updated", (event) => event.preventDefault());

  const maximized = (): boolean =>
    keptMaximized(background, {
      saved: saved.maximized,
      waiting: maximizeAtFirstShow,
      maximized: win.isMaximized(),
    });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const later = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      saveBounds(win, maximized());
    }, SAVE_AFTER_MS);
  };
  win.on("resize", later);
  win.on("move", later);
  win.on("minimize", reportShows);
  win.on("restore", reportShows);
  win.on("close", (event) => {
    if (timer !== null) clearTimeout(timer);
    saveBounds(win, maximized());
    if (!hooks.hidesOnClose()) return;
    event.preventDefault();
    hideWindow();
    hooks.hidOnClose();
  });
  win.on("closed", () => {
    if (timer !== null) clearTimeout(timer);
    if (window !== win) return;
    window = null;
    painted = false;
    mainLog.info("Eidolon: the window is closed");
    reportShows();
  });

  const contents = win.webContents;
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === ERR_ABORTED) return;
    hooks.failed(`${description} (${code}) loading ${loggedUrl(url)}`);
  });
  contents.on("preload-error", (_event, _path, error) => {
    hooks.failed(`the preload failed: ${error.message}`);
  });
  contents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    hooks.failed(`the page's renderer is gone (${details.reason})`);
  });
  contents.on("did-finish-load", () => {
    mainLog.info(`Eidolon: the window shows ${loggedUrl(contents.getURL())}`);
  });
  hooks.created(win);
  return win;
}

/** What showing the window calls on it: nothing at all in background mode (background.ts). */
function bringForward(win: BrowserWindow, maximize: boolean): void {
  for (const call of showCalls(background, { minimized: win.isMinimized(), maximize })) {
    win[call]();
  }
}

/** The saved maximized state once, for the first showing alone. */
function takeMaximize(): boolean {
  const maximize = maximizeAtFirstShow;
  maximizeAtFirstShow = false;
  return maximize;
}

/** Brings the window forward, from hidden or minimized; a new one, once it has painted. */
export function showWindow(): void {
  const win = mainWindow();
  if (win === null) return;
  setShown({ shown: true });
  if (painted) bringForward(win, takeMaximize());
}

/**
 * Hides the window, leaving fullscreen first on macOS: a hidden fullscreen window leaves a black
 * Space behind.
 */
export function hideWindow(): void {
  const win = mainWindow();
  if (win === null) return;
  setShown({ shown: false });
  if (!painted) return;
  if (process.platform === "darwin" && win.isFullScreen()) {
    win.once("leave-full-screen", () => {
      if (!win.isDestroyed() && !shown) win.hide();
    });
    win.setFullScreen(false);
    return;
  }
  win.hide();
}
