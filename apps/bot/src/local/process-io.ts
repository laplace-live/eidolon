// The local server's process as boot.ts drives it: its streams, exit and signals, the browser, and
// the supervisor's channel. Apart from boot.ts, so that a child can run it without the whole app.
import { spawnProcess } from "@eidolon/config";
import type { ListeningMessage } from "./supervisor.ts";

export interface BootIo {
  /** The link line, written past the logger so no log sink ever holds a link code. */
  stdout(text: string): void;
  stderr(text: string): void;
  exit(code: number): void;
  openBrowser(url: string): void;
  /**
   * Calls `handler` on SIGINT, SIGTERM and SIGHUP, and when the supervisor goes away, or at once if
   * it went while the server started.
   */
  onShutdown(handler: () => void): void;
  /** Tells the supervisor the port, which a restart keeps so an open tab reconnects. */
  notify(message: ListeningMessage): void;
  nowSeconds(): number;
}

function openBrowser(url: string): void {
  // On Windows, as pi does: no cmd.exe, which would read the link's & and ^ as its own.
  const command: [string, ...string[]] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  try {
    spawnProcess(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
  } catch {
    // No opener on this system: the printed link works on its own.
  }
}

export const processIo: BootIo = {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  exit: (code) => process.exit(code),
  openBrowser,
  onShutdown(handler) {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, handler);
    // Killed outright, the supervisor can't forward a signal; its IPC channel just closes. That
    // can come before this runs, and the event comes only once.
    if (process.send) {
      process.on("disconnect", handler);
      if (!process.connected) handler();
    }
  },
  // A send on a closed channel is an uncaught error, a tick later, unless it has a callback; the
  // supervisor can close it while `connected` still reads true, before this side has read that.
  // The disconnect handler stops the server then.
  notify: (message) => {
    if (process.connected) process.send?.(message, undefined, {}, () => {});
  },
  nowSeconds: () => Date.now() / 1000,
};
