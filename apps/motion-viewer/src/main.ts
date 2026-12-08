// Motion Viewer: play, compare and pick VRMA motions on her VRM. A local tool; nothing here ships.
//   pnpm motion-viewer [serve] [--port 7431] [--vrm <file.vrm>]   open the viewer
//   pnpm motion-viewer fetch [open-vrma|staystill|chatvrm ...]     download the sources
//   pnpm motion-viewer build                                       convert StayStill, index everything
//   pnpm motion-viewer export [--min 3]                            Keep and Love picks -> manifest, credits, export/
//   pnpm motion-viewer convert <clip.anim|folder> [out]           Unity humanoid clips as VRMA
//   pnpm motion-viewer reference add <name> <folder> [--note …] | remove <id> | list
// Every command takes --home <dir> (default <data home>/motion-viewer).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { expandUser } from "@eidolon/config";
import { isHumanoid, parseUnityAnim, unityAnimToVrma } from "@laplace.live/eidolon-sdk/avatar";
import { exportPicks } from "./export.ts";
import { fetchSources, SOURCES, type SourceName } from "./fetch.ts";
import { type ReferenceFolder, readConfig, viewerPaths } from "./home.ts";
import { buildLibrary, type Library } from "./library.ts";
import { clipFiles } from "./references.ts";
import { convertStayStill } from "./staystill.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    home: { type: "string" },
    port: { type: "string", default: "7431" },
    vrm: { type: "string" },
    min: { type: "string", default: "3" },
    note: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
const [command = "serve", ...args] = positionals;
const paths = viewerPaths(values.home);
const log = (line: string) => console.log(line);

function usage(): never {
  console.log(
    [
      "pnpm motion-viewer [serve] [--port 7431] [--vrm <file.vrm>]",
      "pnpm motion-viewer fetch [open-vrma|staystill|chatvrm ...]",
      "pnpm motion-viewer build",
      "pnpm motion-viewer export [--min 3]",
      "pnpm motion-viewer convert <clip.anim> [out.vrma] | <folder> <out folder>",
      "pnpm motion-viewer reference add <name> <folder> [--note <text>] | remove <id> | list",
      `--home <dir> (default ${viewerPaths().home})`,
    ].join("\n"),
  );
  process.exit(0);
}

function saveReferences(references: readonly ReferenceFolder[]): void {
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(paths.config, `${JSON.stringify({ references }, null, 2)}\n`);
}

async function main(): Promise<void> {
  if (values.help) usage();
  mkdirSync(paths.home, { recursive: true });
  switch (command) {
    case "serve": {
      const { serve } = await import("./server.ts");
      if (!existsSync(paths.libraryJson)) {
        log(
          `No library yet in ${paths.library}: run \`pnpm motion-viewer fetch\` and \`pnpm motion-viewer build\`.`,
        );
      }
      await serve({
        paths,
        port: Number(values.port),
        ...(values.vrm ? { vrm: values.vrm } : {}),
        log,
      });
      return;
    }
    case "fetch": {
      const unknown = args.filter((a) => !(SOURCES as readonly string[]).includes(a));
      if (unknown.length)
        throw new Error(`unknown source ${unknown.join(", ")}; pick from ${SOURCES.join(", ")}`);
      await fetchSources(paths, args.length ? (args as SourceName[]) : SOURCES, log);
      log(`Fetched into ${paths.sources}. Next: pnpm motion-viewer build`);
      return;
    }
    case "build": {
      mkdirSync(paths.library, { recursive: true });
      const staystill = join(paths.sources, "staystill");
      if (existsSync(join(staystill, "data", "freemocap"))) {
        convertStayStill(
          join(staystill, "data"),
          join(staystill, "repo", "removeParts.csv"),
          join(paths.library, "staystill"),
          log,
        );
      }
      buildLibrary(paths, log);
      return;
    }
    case "export": {
      if (!existsSync(paths.libraryJson))
        throw new Error("no library: run `pnpm motion-viewer build`");
      const library = JSON.parse(readFileSync(paths.libraryJson, "utf8")) as Library;
      const result = exportPicks(paths, library, Number(values.min));
      log(
        `${result.count} picked: ${JSON.stringify(result.bySlot)}\n${result.manifest}\n${result.credits}\n${result.copied} to import from ${result.copies}${result.untrimmed > 0 ? ` (${result.untrimmed} whole: their trim is in the manifest only)` : ""}`,
      );
      return;
    }
    case "convert": {
      const [input, output] = args;
      if (!input) usage();
      if (!statSync(input).isDirectory()) {
        const converted = unityAnimToVrma(readFileSync(input, "utf8"));
        const out = output ?? `${basename(input).replace(/\.anim$/i, "")}.vrma`;
        writeFileSync(out, converted.vrma);
        log(`${converted.name}: ${converted.duration.toFixed(2)} s → ${out}`);
        return;
      }
      // A folder: every humanoid clip under it, at the same relative path in the output folder.
      if (!output) usage();
      let written = 0;
      let skipped = 0;
      for (const file of clipFiles(input).filter((f) => /\.anim$/i.test(f))) {
        const text = readFileSync(file, "utf8");
        let humanoid = false;
        try {
          humanoid = isHumanoid(parseUnityAnim(text));
        } catch {}
        if (!humanoid) {
          skipped++;
          continue;
        }
        const out = join(output, relative(input, file)).replace(/\.anim$/i, ".vrma");
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, unityAnimToVrma(text).vrma);
        written++;
      }
      log(`${written} clips → ${output} (${skipped} without humanoid muscles skipped)`);
      return;
    }
    case "reference": {
      const [action, ...rest] = args;
      const references = [...readConfig(paths).references];
      if (action === "add") {
        const [name, folder] = rest;
        if (!name || !folder) usage();
        const id = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        // Absolute: every checkout and worktree reads this config from its own folder.
        const path = resolve(expandUser(folder));
        const next = references.filter((r) => r.id !== id);
        next.push({ id, name, path, ...(values.note ? { note: values.note } : {}) });
        saveReferences(next);
        log(`reference ${id} → ${path}`);
      } else if (action === "remove") {
        saveReferences(references.filter((r) => r.id !== rest[0]));
      } else {
        for (const r of references)
          log(`${r.id}\t${r.name}\t${r.path}${r.note ? `\t${r.note}` : ""}`);
      }
      return;
    }
    default:
      usage();
  }
}

main().catch((error: unknown) => {
  console.error(`motion-viewer: ${(error as Error).message}`);
  process.exit(1);
});
