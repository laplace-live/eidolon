// What the windows may do: where a link opens and a navigation goes, which
// permissions a page gets, and whether a packaged app may start with a debugging switch.
// Electron-free: navigation.ts and permissions.ts apply it.
import { pageAt, SCHEME } from "../shared/bridge.ts";

/** The desktop companion's one page. */
export const COMPANION_PAGE = `${SCHEME}://app/companion`;
/** Skydive's one page, over the display it works on. */
export const SKYDIVE_PAGE = `${SCHEME}://app/skydive`;

/** What a link the page opens in a new window becomes; no window ever opens. */
export type OpenAction = "browser" | "download" | "deny";

/** What a navigation the page starts becomes. */
export type NavigationAction = "allow" | "browser" | "deny";

/** What main does with a permission request from the page. */
export type RequestAction =
  /** Granted as asked: a clipboard write. */
  | "grant"
  /** The microphone: granted once the OS's own access allows it. */
  | "microphone"
  | "deny";

/** How macOS's microphone access goes on a granted request. */
export type MicrophoneStep = "grant" | "ask" | "explain";

/** The switches that open CDP, which no fuse covers. */
export const DEBUGGING_SWITCHES = ["remote-debugging-port", "remote-debugging-pipe"] as const;

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isWeb(url: string): boolean {
  const protocol = parse(url)?.protocol;
  return protocol === "https:" || protocol === "http:";
}

/**
 * eidolon-app://app as Chromium serializes an origin: with or without the trailing slash, and with
 * no credentials, path, query or fragment. A sandboxed document's opaque origin is "null".
 */
export function isAppOrigin(origin: string | null | undefined): boolean {
  const url = origin ? parse(origin) : null;
  return (
    url !== null &&
    url.protocol === `${SCHEME}:` &&
    url.host === "app" &&
    url.username === "" &&
    url.password === "" &&
    (url.pathname === "" || url.pathname === "/") &&
    url.search === "" &&
    url.hash === ""
  );
}

/**
 * A link to the web goes to the default browser. One to the app's own address, such as a chat's
 * attachment, saves as a download, which carries no initiator and so gets the Bearer like main's
 * own loads; the window has no tabs to open it in. Anything else, file: included, goes nowhere.
 */
export function openAction(url: string): OpenAction {
  if (isWeb(url)) return "browser";
  return pageAt(url) === "app" ? "download" : "deny";
}

/** The page stays on the app's address; a link out to the web opens in the default browser. */
export function navigationAction(url: string): NavigationAction {
  if (pageAt(url) === "app") return "allow";
  return isWeb(url) ? "browser" : "deny";
}

/** A redirect, during the page's navigation or main's own load, stays on the app's address. */
export function mayRedirect(url: string): boolean {
  return pageAt(url) === "app";
}

/**
 * Whether the window's main frame committed a page off eidolon-app://. Chromium runs no navigation
 * throttle for about:blank or about:srcdoc, so Electron emits no will-navigate to cancel them.
 */
export function leftTheApp(url: string): boolean {
  return pageAt(url) === null;
}

/**
 * Exactly her page: no other path, query, fragment or credentials. Node's URL keeps a custom
 * scheme's host as written, and Chromium lowercases the registered scheme's, so main sees `app`.
 */
export function isCompanionPage(url: string): boolean {
  return parse(url)?.href === COMPANION_PAGE;
}

export function isSkydivePage(url: string): boolean {
  return parse(url)?.href === SKYDIVE_PAGE;
}

/** `url` for main.log: no user name, password, query or fragment, which can hold secrets. */
export function loggedUrl(url: string): string {
  const parsed = parse(url);
  if (parsed === null) return "an unreadable URL";
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.href;
}

/** `text` for main.log, each web URL in it as loggedUrl gives it, the sentence's punctuation kept. */
export function loggedText(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (match) => {
    const [, url = match, tail = ""] = /^(.*?)([.,;:!?)\]]*)$/.exec(match) ?? [];
    return loggedUrl(url) + tail;
  });
}

/** Who asked for a permission, as the request handler sees it. */
export interface PermissionAsker {
  /** Whether the request came from the app window's webContents. */
  readonly window: boolean;
  /** Whether it came from Skydive's window instead, at its one page. */
  readonly skydive?: boolean;
  readonly mainFrame: boolean;
  /** For `media`: what it asks for. */
  readonly mediaTypes?: readonly string[];
  /** For `media`: the requesting frame's origin. */
  readonly securityOrigin?: string;
  /** The main frame's origin, for a request that carries no origin of its own. */
  readonly frameOrigin: string | null;
}

/**
 * The microphone goes only to the app window's main frame at eidolon-app://app, audio alone; so
 * does a screen to share, its video alone, which the display media handler then picks; clipboard
 * writes go only to that frame too. Skydive's window gets the microphone, and the display main
 * handed it, video alone: getUserMedia asks for a desktopCapturer source as display-capture.
 * Everything else, the camera included, is denied.
 */
export function requestAction(permission: string, asker: PermissionAsker): RequestAction {
  if (!(asker.window || asker.skydive) || !asker.mainFrame) return "deny";
  if (permission === "media") return asksOnly(asker, "audio") ? "microphone" : "deny";
  if (permission === "display-capture") return asksOnly(asker, "video") ? "grant" : "deny";
  if (permission === "clipboard-sanitized-write") {
    return asker.window && isAppOrigin(asker.frameOrigin) ? "grant" : "deny";
  }
  return "deny";
}

/** Whether `asker` asks for `type` alone, from the app's origin. */
function asksOnly(asker: PermissionAsker, type: "audio" | "video"): boolean {
  const types = asker.mediaTypes ?? [];
  return types.length === 1 && types[0] === type && isAppOrigin(asker.securityOrigin);
}

/** Most web APIs check before they request: the same two permissions pass, for the same origin. */
export function checkAllows(
  permission: string,
  requestingOrigin: string,
  details: { readonly window: boolean; readonly skydive?: boolean; readonly mediaType?: string },
): boolean {
  if (details.skydive === true && isAppOrigin(requestingOrigin) && permission === "media") {
    return details.mediaType === "audio" || details.mediaType === "video";
  }
  if (!details.window || !isAppOrigin(requestingOrigin)) return false;
  if (permission === "media") return details.mediaType === "audio";
  return permission === "clipboard-sanitized-write";
}

/**
 * After the page's request passes: Windows has no per-app prompt, and macOS asks once. Once the
 * owner has denied it, macOS never asks again, so the owner hears where to turn it on.
 */
export function microphoneStep(platform: NodeJS.Platform, status: string): MicrophoneStep {
  if (platform !== "darwin" || status === "granted") return "grant";
  return status === "denied" || status === "restricted" ? "explain" : "ask";
}

/** A packaged app started with a switch that opens CDP exits: a deterrent, as persona's is. */
export function refusesDebugging(packaged: boolean, hasSwitch: (name: string) => boolean): boolean {
  return packaged && DEBUGGING_SWITCHES.some((name) => hasSwitch(name));
}
