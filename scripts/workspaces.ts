// The root workspace's members as pnpm-workspace.yaml lists them. A folder under apps/ isn't one
// when a `!` line leaves it out: apps/mobile installs by itself, from its own lockfile.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The items under `packages:`. A Windows checkout's file ends its lines with \r\n. */
function patterns(root: string): string[] {
  const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").replace(/\r\n/g, "\n");
  const list = /^packages:\n((?:(?:[ \t].*)?\n)*)/m.exec(yaml)?.[1] ?? "";
  return [...list.matchAll(/^[ \t]*-[ \t]*["']?([^"'#\s]+)/gm)].map((match) => match[1] as string);
}

/** `apps/*` is each folder of apps/ that holds a package.json; anything else names one folder. */
function folders(root: string, pattern: string): string[] {
  if (!pattern.endsWith("/*")) return [pattern];
  const parent = pattern.slice(0, -2);
  return readdirSync(join(root, parent), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${parent}/${entry.name}`)
    .filter((dir) => existsSync(join(root, dir, "package.json")));
}

/**
 * Every member's folder, repo-relative and sorted. Reads the two shapes the file uses, a folder
 * and `folder/*`, each left out again by a `!` line.
 */
export function workspaceMembers(root: string): string[] {
  const listed = patterns(root);
  const leftOut = new Set(
    listed.filter((item) => item.startsWith("!")).flatMap((item) => folders(root, item.slice(1))),
  );
  return listed
    .filter((item) => !item.startsWith("!"))
    .flatMap((item) => folders(root, item))
    .filter((dir) => !leftOut.has(dir))
    .sort();
}
