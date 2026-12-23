// The fake MCP servers of fixtures/, as the tests start them.
import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

/**
 * The server fixtures/<name>.ts, written into `folder` without its types: stripping them doubles
 * the time Node takes to start it.
 */
export function plainFixture(name: string, folder: string): string {
  const source = readFileSync(join(import.meta.dirname, `fixtures/${name}.ts`), "utf8");
  const path = join(folder, `${name}.mjs`);
  writeFileSync(path, stripTypeScriptTypes(source));
  return path;
}
