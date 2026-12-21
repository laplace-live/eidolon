// What the preload hands each page, apart from Electron so the tests can drive it with a fake IPC.
import {
  BRIDGE,
  commandChangeOf,
  commandStateOf,
  companionCursorOf,
  companionDragOf,
  companionMenuStateOf,
  companionPickOf,
  companionShapeOf,
  companionStateOf,
  type DesktopVersions,
  type EidolonCompanion,
  type EidolonDesktop,
  type EidolonShell,
  type EidolonSkydive,
  folderOf,
  isCommandAction,
  isCompanionCallPick,
  isCompanionChange,
  isCompanionDrawn,
  isCompanionPlace,
  isLanguage,
  isLocalNetworkTestRequest,
  isModelRef,
  isPermissionId,
  isThemeSetting,
  localNetworkTestResultOf,
  loginItemStateOf,
  pageAt,
  permissionRequestResultOf,
  permissionsStateOf,
  skydiveScreenOf,
  updateCheckOutcomeOf,
  updateStateOf,
  type WindowKind,
  windowSizeOf,
} from "../shared/bridge.ts";
import { parseReleaseNotes } from "../shared/release-notes.ts";

/** The part of `ipcRenderer` the bridges use. */
export interface PreloadIpc {
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  sendSync(channel: string, ...args: unknown[]): unknown;
}

/**
 * The bridge a page gets, if any: only a main frame's; at the app's address the companion's in her
 * window, Skydive's in its own, and the app's in the main one, and at the shell's address the
 * shell's, in the main window.
 */
export function bridgeFor(
  url: string,
  mainFrame: boolean,
  kind: WindowKind,
): "app" | "companion" | "skydive" | "shell" | null {
  if (!mainFrame) return null;
  const page = pageAt(url);
  if (page === "app") return kind === "main" ? "app" : kind;
  return page === "shell" && kind === "main" ? "shell" : null;
}

/**
 * `window.eidolonDesktop`. It sends only values main takes, hands the page no IPC event, and gives
 * it main's answers only in the shapes it declares.
 */
export function desktopBridge(
  ipc: PreloadIpc,
  platform: string,
  versions: DesktopVersions,
): EidolonDesktop {
  return {
    platform,
    version: versions.version,
    serverVersion: versions.serverVersion,
    setTheme: (setting) => {
      if (isThemeSetting(setting)) ipc.send(BRIDGE.theme, setting);
    },
    setLanguage: (language) => {
      if (isLanguage(language)) ipc.send(BRIDGE.language, language);
    },
    onCommand: (callback) => {
      ipc.on(BRIDGE.command, (_event, command) => {
        if (typeof command === "string") callback(command);
      });
      ipc.send(BRIDGE.takesCommands);
    },
    chooseFolder: () => ipc.invoke(BRIDGE.chooseFolder).then(folderOf),
    loginItem: () => ipc.invoke(BRIDGE.loginItem).then(loginItemStateOf),
    setLoginItem: (on) => ipc.invoke(BRIDGE.setLoginItem, on === true).then(loginItemStateOf),
    terminalCommand: () => ipc.invoke(BRIDGE.terminalCommand).then(commandStateOf),
    setTerminalCommand: (action) =>
      isCommandAction(action)
        ? ipc.invoke(BRIDGE.setTerminalCommand, action).then(commandChangeOf)
        : Promise.reject(new Error("the terminal command takes install or remove")),
    unsaved: (held) => {
      if (typeof held === "boolean") ipc.send(BRIDGE.unsaved, held);
    },
    companion: () => ipc.invoke(BRIDGE.companion).then(companionStateOf),
    setCompanion: (change) =>
      isCompanionChange(change)
        ? ipc.invoke(BRIDGE.setCompanion, change).then(companionStateOf)
        : Promise.reject(new Error("the desktop companion takes on or showAtLogin")),
    popOut: () => ipc.invoke(BRIDGE.popOut).then(companionStateOf),
    resetCompanionPlace: () => ipc.invoke(BRIDGE.resetCompanionPlace).then(companionStateOf),
    revealModel: (model) =>
      isModelRef(model)
        ? ipc
            .invoke(BRIDGE.revealModel, { persona: model.persona, model: model.model })
            .then((shown) => shown === true)
        : Promise.reject(new Error("a model is a persona's id and a model's id")),
    linkCompanion: () => ipc.send(BRIDGE.linkCompanion),
    feedingCompanion: (feeding) => ipc.send(BRIDGE.feedingCompanion, feeding === true),
    onCompanionPick: (callback) => {
      ipc.on(BRIDGE.companionPick, (_event, pick) => {
        if (isCompanionCallPick(pick)) callback(pick);
      });
    },
    onWindowShows: (callback) => {
      callback(ipc.sendSync(BRIDGE.windowShows) !== false);
      ipc.on(BRIDGE.windowShows, (_event, shows) => {
        if (typeof shows === "boolean") callback(shows);
      });
    },
    onUpdateState: (callback) => {
      callback(updateStateOf(ipc.sendSync(BRIDGE.updateState), parseReleaseNotes));
      ipc.on(BRIDGE.updateState, (_event, state) => {
        callback(updateStateOf(state, parseReleaseNotes));
      });
    },
    updateCheck: () => ipc.invoke(BRIDGE.updateCheck).then(updateCheckOutcomeOf),
    updateDownload: () => ipc.invoke(BRIDGE.updateDownload).then(() => undefined),
    updateInstall: () => ipc.invoke(BRIDGE.updateInstall).then(() => undefined),
    updateSkip: () => ipc.invoke(BRIDGE.updateSkip).then(() => undefined),
    permissions: () => ipc.invoke(BRIDGE.permissions).then(permissionsStateOf),
    requestPermission: (id) =>
      isPermissionId(id)
        ? ipc
            .invoke(BRIDGE.requestPermission, id)
            .then((answer) => permissionRequestResultOf(answer, id))
        : Promise.reject(new Error("a permission must be a known permission id")),
    openPermissionSettings: (id) =>
      isPermissionId(id)
        ? ipc.invoke(BRIDGE.openPermissionSettings, id).then((opened) => opened === true)
        : Promise.reject(new Error("a permission must be a known permission id")),
    testLocalNetwork: (target) =>
      isLocalNetworkTestRequest(target)
        ? ipc
            .invoke(BRIDGE.testLocalNetwork, { host: target.host, port: target.port })
            .then(localNetworkTestResultOf)
        : Promise.reject(new Error("a local network test takes a host and port")),
  };
}

/** `window.eidolonShell`: each call a message with nothing in it, which main acts on. */
export function shellBridge(ipc: Pick<PreloadIpc, "send">): EidolonShell {
  return {
    retry: () => ipc.send(BRIDGE.retry),
    showLogs: () => ipc.send(BRIDGE.showLogs),
    quit: () => ipc.send(BRIDGE.quit),
  };
}

/** `window.eidolonSkydive`: sends only values main takes, and hands the page main's answers in their shapes. */
export function skydiveBridge(ipc: PreloadIpc): EidolonSkydive {
  return {
    screen: async () => {
      const screen = skydiveScreenOf(await ipc.invoke(BRIDGE.skydiveScreen));
      if (screen === null) throw new Error("main answered no screen for Skydive");
      return screen;
    },
    hit: (over) => ipc.send(BRIDGE.skydiveHit, over === true),
    off: () => ipc.send(BRIDGE.skydiveOff),
    onTalk: (callback) => {
      ipc.on(BRIDGE.skydiveTalk, () => callback());
    },
  };
}

/** `window.eidolonCompanion`: sends only values main takes, and hands the page main's answers in their shapes. */
export function companionBridge(ipc: PreloadIpc, platform: string): EidolonCompanion {
  return {
    platform,
    link: () => ipc.send(BRIDGE.linkApp),
    hit: (over) => ipc.send(BRIDGE.companionHit, over === true),
    drag: (value) => {
      const drag = companionDragOf(value);
      if (drag !== null) ipc.send(BRIDGE.companionDrag, drag);
    },
    shape: async (value) => {
      const shape = companionShapeOf(value);
      if (shape === null)
        throw new Error("her shape is her picture, or her model's aspect and room");
      const size = windowSizeOf(await ipc.invoke(BRIDGE.companionShape, shape));
      if (size === null) throw new Error("main answered no size for her window");
      return size;
    },
    drawn: (drawn) => {
      if (isCompanionDrawn(drawn)) ipc.send(BRIDGE.companionDrawn, drawn);
    },
    follow: (on) => ipc.send(BRIDGE.companionFollow, on === true),
    onCursor: (callback) => {
      ipc.on(BRIDGE.companionCursor, (_event, value) => {
        const cursor = companionCursorOf(value);
        if (cursor !== null) callback(cursor);
      });
    },
    onPlace: (callback) => {
      ipc.on(BRIDGE.companionPlace, (_event, value) => {
        if (isCompanionPlace(value)) callback(value);
      });
    },
    menu: async (value) => {
      const state = companionMenuStateOf(value);
      if (state === null) throw new Error("her menu takes the call's state and her models");
      return companionPickOf(await ipc.invoke(BRIDGE.companionMenu, state));
    },
  };
}
