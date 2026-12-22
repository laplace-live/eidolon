import { sep } from "node:path";

/** `path` with `home`, the home folder, written as `~`. */
export function homed(path: string, home: string): string {
  if (path === home) return "~";
  return path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
}
