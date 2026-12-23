// Stand-in programs, as sh scripts: each a link to stand-in.sh, which runs the body beside the link,
// since a Mac takes 0.3 s to start a script it hasn't seen.
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Puts a program at `path` that runs `body` with its arguments; called again, it changes the body. */
export function standIn(path: string, body: string): string {
  writeFileSync(`${path}.body`, `${body}\n`);
  if (!existsSync(path)) symlinkSync(join(import.meta.dirname, "stand-in.sh"), path);
  return path;
}

/** A stand-in login shell: `body` plays the rc files, then the dump runs under /bin/sh. */
export function loginShell(path: string, body: string): string {
  return standIn(path, `[ "$1" = -ilc ] || exit 64\n${body}\nexec /bin/sh -c "$2"`);
}

/** A stand-in powershell.exe, which checks it was given an encoded script, keeps it and runs `body`. */
export function powershell(
  path: string,
  body: string,
): { readonly path: string; readonly script: () => string } {
  standIn(
    path,
    [
      '[ "$1 $2 $3 $4 $5" = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand" ] || exit 64',
      'printf %s "$6" > "$0.script"',
      body,
    ].join("\n"),
  );
  return {
    path,
    script: () => Buffer.from(readFileSync(`${path}.script`, "utf8"), "base64").toString("utf16le"),
  };
}
