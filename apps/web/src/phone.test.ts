// The phone app (apps/mobile) bundles some of these modules from source, and no check builds that
// bundle: a component, a stylesheet or a browser-only package one of them started to import would
// break the phone alone. Not seen here: a browser global used without an import, and an import()
// of a computed path.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, test } from "vitest";

const WEB = import.meta.dirname;
const ROOT = resolve(WEB, "../../..");
const MOBILE = join(ROOT, "apps/mobile");

const metro = readFileSync(join(MOBILE, "metro.config.js"), "utf8");
/** The modules Metro replaces with the phone's own, as its SWAPS writes them: leaves here. */
const SWAPS = [...metro.matchAll(/path\.join\(web, "([^"]+)"\)/g)].map((match) =>
  join(WEB, match[1] as string),
);
/** A bundler config's aliases, each written `"@scope/name": …`. */
const aliases = (config: string) =>
  [...config.matchAll(/^\s*"(@[^"]+)":/gm)].map((match) => match[1] as string);
const PACKAGES = new Set(
  Object.keys(
    (
      JSON.parse(readFileSync(join(MOBILE, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      }
    ).dependencies,
  ),
);

interface Bundle {
  readonly name: string;
  /** Its sources, under apps/mobile. */
  readonly dir: string;
  /** The specifiers its bundler resolves itself. */
  readonly aliases: readonly string[];
}

const BUNDLES: readonly Bundle[] = [
  { name: "app", dir: "src", aliases: aliases(metro) },
  // mobile.yml builds this one for real; this is the earlier notice, in the web app's own tests.
  {
    name: "avatar stage page",
    dir: "stage",
    aliases: aliases(readFileSync(join(MOBILE, "scripts/build-stage.mts"), "utf8")),
  },
];

interface AstNode {
  readonly type?: string;
  readonly source?: { readonly value?: unknown } | null;
  readonly importKind?: string;
  readonly exportKind?: string;
  readonly specifiers?: readonly AstNode[];
}

const DECLARATIONS = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportAllDeclaration",
]);
const isType = (node: AstNode) => (node.importKind ?? node.exportKind) === "type";

/**
 * What `source` loads when it runs: its imports, re-exports and literal import()s, less those of
 * types alone, which Babel drops from the phone's bundle.
 */
function runtimeImports(source: string, jsx = false): string[] {
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const { type = "", source: from, specifiers = [] } = node as AstNode;
    if (typeof from?.value === "string") {
      const erased = isType(node as AstNode) || (specifiers.length > 0 && specifiers.every(isType));
      const loads = type === "ImportExpression" || (DECLARATIONS.has(type) && !erased);
      if (loads) found.push(from.value);
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(
    parse(source, { sourceType: "module", plugins: jsx ? ["typescript", "jsx"] : ["typescript"] })
      .program,
  );
  return found;
}

const importsOf = (file: string) => runtimeImports(readFileSync(file, "utf8"), file.endsWith("x"));

/** A bundle's own modules: no test, no declaration file. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|d)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The file a relative or `@/` specifier names, or the path it spells when no file is there;
 * undefined for a package's specifier.
 */
function fileOf(specifier: string, importer: string): string | undefined {
  if (!specifier.startsWith("@/") && !specifier.startsWith(".")) return undefined;
  const path = specifier.startsWith("@/")
    ? join(WEB, specifier.slice(2))
    : resolve(dirname(importer), specifier);
  const candidates = [path, `${path}.ts`, `${path}.tsx`, join(path, "index.ts")];
  return candidates.find(isFile) ?? path;
}

const packageOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/** How many of this app's modules the bundle imports itself, and what their closure may not hold. */
function closure(bundle: Bundle): { entries: number; problems: string[] } {
  const problems: string[] = [];
  /** A module → the one that first imported it. */
  const importer = new Map<string, string>();
  const queue: string[] = [];
  const reach = (file: string, from: string): void => {
    if (importer.has(file)) return;
    importer.set(file, from);
    queue.push(file);
  };
  const trail = (file: string): string => {
    const steps = [file];
    for (let from = importer.get(file); from !== undefined; from = importer.get(from)) {
      steps.unshift(from);
    }
    return steps.map((step) => relative(ROOT, step)).join(" → ");
  };

  for (const file of sources(join(MOBILE, bundle.dir))) {
    for (const specifier of importsOf(file)) {
      const to = fileOf(specifier, file);
      if (to?.startsWith(WEB + sep)) reach(to, file);
    }
  }
  const entries = queue.length;

  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (SWAPS.includes(file)) continue;
    const wrong = !file.startsWith(WEB + sep)
      ? "outside apps/web/src, which the phone doesn't bundle"
      : file.endsWith(".tsx")
        ? "a component, which a phone can't draw"
        : file.endsWith(".ts")
          ? null
          : "no TypeScript module";
    if (wrong !== null) {
      problems.push(`${trail(file)}: ${wrong}`);
      continue;
    }
    for (const specifier of importsOf(file)) {
      const to = fileOf(specifier, file);
      if (to !== undefined) reach(to, file);
      else if (!bundle.aliases.includes(specifier) && !PACKAGES.has(packageOf(specifier))) {
        problems.push(`${trail(file)} → "${specifier}": a package the phone doesn't have`);
      }
    }
  }
  return { entries, problems };
}

describe("what the phone app bundles of the web app", () => {
  test("an import, a re-export and an import() count; a type's doesn't", () => {
    const source = `
      import type { A } from "./type";
      import { type B, type C } from "./types";
      export type { D } from "./type";
      import e, { type F } from "./value";
      import "./style.css";
      export * from "./all";
      export { g } from "./named";
      const lazy = () => import("./lazy");
      const view = <T,>(props: T) => import(\`./\${props}\`);
    `;
    expect(runtimeImports(source)).toEqual([
      "./value",
      "./style.css",
      "./all",
      "./named",
      "./lazy",
    ]);
  });

  test.each(BUNDLES)("the $name loads no component, asset or package a phone lacks", (bundle) => {
    const { entries, problems } = closure(bundle);
    expect(entries).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});
