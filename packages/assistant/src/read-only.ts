// The commands that only look, which a task runs at every permission level with nothing asked or
// reviewed: `ls`, `cat`, `grep` and their like, joined by pipes, `&&`, `||` and `;`. The shell's
// grammar is read strictly. An expansion, a redirection to a file, a program or an option not listed
// here, or a path to the owner's keys leaves the command to the task's level, so what this misses
// costs a review or a question, never a change nobody saw. git isn't one of them: a repository's own
// config can have `git status` run a program (core.fsmonitor), as a downloaded one's may.
import { access, constants, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { FolderPolicy } from "./policy.ts";

interface Word {
  /** As the program gets it: its quotes gone, and a `~` opening it made home. */
  readonly text: string;
  /** Where its first unquoted `*`, `?` or `[` is; -1 when it has none. */
  readonly glob: number;
}

type Join = "&&" | "||" | "|" | ";";

interface Command {
  readonly words: Word[];
  /** What joins it to the command before it. */
  readonly after: Join;
  /** Joined to a neighbor by a pipe, so it runs in a shell of its own. */
  piped: boolean;
}

/** `line`'s simple commands; null when it does anything but join them. */
function commandsOf(line: string, home: string): Command[] | null {
  // bash takes any other space as part of a word, where a path's lookup takes it for a plain one.
  if (/[^\S \t\n]/.test(line)) return null;
  const commands: Command[] = [];
  let command: Command = { words: [], after: ";", piped: false };
  let text: string | null = null;
  let glob = -1;
  const add = (more: string) => {
    text = (text ?? "") + more;
  };
  const endWord = () => {
    if (text !== null) command.words.push({ text, glob });
    text = null;
    glob = -1;
  };
  const endCommand = (join: Join) => {
    endWord();
    // A newline after `&&`, `||` or `|` only carries the line on.
    if (command.words.length === 0) return;
    if (join === "|") command.piped = true;
    commands.push(command);
    command = { words: [], after: join, piped: join === "|" };
  };
  for (let i = 0; i < line.length; i++) {
    const char = line[i] as string;
    const next = line[i + 1];
    switch (char) {
      case "'": {
        const end = line.indexOf("'", i + 1);
        if (end === -1) return null;
        add(line.slice(i + 1, end));
        i = end;
        break;
      }
      case '"':
        add("");
        for (i++; line[i] !== '"'; i++) {
          const inner = line[i];
          if (inner === undefined || inner === "$" || inner === "`") return null;
          if (inner === "\\" && /[$`"\\\n]/.test(line[i + 1] ?? "")) {
            i++;
            if (line[i] !== "\n") add(line[i] as string);
          } else {
            add(inner);
          }
        }
        break;
      case "\\":
        if (next === undefined) return null;
        if (next !== "\n") add(next);
        i++;
        break;
      case "~":
        if (text !== null) {
          add(char);
          break;
        }
        // `~name` is someone else's home, and `~+` and `~-` the shell's own folders.
        if (next !== undefined && !/[\s/;|&>]/.test(next)) return null;
        add(home);
        break;
      case " ":
      case "\t":
        endWord();
        break;
      case "\n":
      case ";":
        endCommand(";");
        break;
      case "|":
        if (next === "&") return null;
        endCommand(next === "|" ? "||" : "|");
        if (next === "|") i++;
        break;
      case "&":
        if (next === ">") break;
        if (next !== "&") return null;
        i++;
        endCommand("&&");
        break;
      case ">": {
        // `2>` names a stream; `file2>` is a word, then stdout's.
        if (text === "1" || text === "2") text = null;
        endWord();
        // Alone it is a command as well, which the ones it is joined to would depend on.
        if (command.words.length === 0) return null;
        const at = next === ">" ? i + 2 : i + 1;
        const target = /^(?:&[12]|[ \t]*\/dev\/null)(?=[\s;|&]|$)/.exec(line.slice(at))?.[0];
        if (target === undefined) return null;
        i = at + target.length - 1;
        break;
      }
      case "#":
        if (text !== null) {
          add(char);
          break;
        }
        while (line[i + 1] !== undefined && line[i + 1] !== "\n") i++;
        break;
      case "*":
      case "?":
      case "[":
        if (glob === -1) glob = (text ?? "").length;
        add(char);
        break;
      case "<":
      case "(":
      case ")":
      case "{":
      case "}":
      case "$":
      case "`":
        return null;
      default:
        add(char);
    }
  }
  endCommand(";");
  return commands;
}

interface Reader {
  /** Whether it only looks with these arguments, whose texts are `args`; any do when absent. */
  readonly allows?: (args: readonly string[], words: readonly Word[]) => boolean;
  /** False when it opens none of its arguments. */
  readonly opens?: false;
  /**
   * It reads whatever is inside a folder it is given; with an option that matches, wherever the links
   * in there lead too.
   */
  readonly deep?: RegExp;
  /** Whether it also reads whatever is inside the folder it runs in. */
  readonly here?: (args: readonly string[]) => boolean;
}

const has = (args: readonly string[], pattern: RegExp) => args.some((arg) => pattern.test(arg));

/** One that only looks unless an argument matches `pattern`. */
const unless = (pattern: RegExp): Reader => ({ allows: (args) => !has(args, pattern) });

/**
 * Whether a search names no folder, so it may read the one it runs in: it has nothing after its
 * pattern, or an option not in `flags`, whose value could pass for either.
 */
function unnamed(args: readonly string[], flags: RegExp): boolean {
  const operands = args.filter((arg) => !arg.startsWith("-"));
  return operands.length < 2 || args.some((arg) => arg.startsWith("-") && !flags.test(arg));
}

// Most programs here take a long option by any start of its name that no other has, so each
// pattern below has the shortest such start: `sort --o=x` writes x.

const GREP: Reader = {
  deep: /^(?:-(?!-)\w*[RS]|--deref)/,
  here: (args) =>
    has(args, /^(?:-(?!-).*[rRd]|--(?:rec|de|di))/) &&
    unnamed(args, /^(?:-[acEFGhHiIlLnoPqrRsUvwx]+|-[ABCm]\d+|--[a-z-]+=.*)$/),
};

const names = (list: string, reader: Reader) =>
  list.split(" ").map((name): [string, Reader] => [name, reader]);

const READERS: ReadonlyMap<string, Reader> = new Map<string, Reader>([
  ...names(
    "cat cksum cmp column comm cut date df du fold groups head id ls md5 md5sum mdfind nl od paste " +
      "pgrep readlink realpath rev sha256sum shasum stat sum sw_vers tac tail tr uname uptime wc " +
      "whoami",
    {},
  ),
  ...names(": basename dirname echo pwd seq sleep true type which", { opens: false }),
  // Bash runs the command in a subscript these are given: `[ -v 'a[$(rm x)]' ]`.
  ...names("[ test", { opens: false, ...unless(/^-[vR]$/) }),
  ["printf", { opens: false, allows: ([option = ""]) => !option.startsWith("-v") }],
  ...names("egrep fgrep grep", GREP),
  ["command", { opens: false, allows: ([option]) => option === "-v" || option === "-V" }],
  // Not any program's: pnpm, yarn and rustup's cargo run the version the folder's own files name.
  ...names("bun deno git node npm python python3 ruby", {
    opens: false,
    allows: (args) => args.length === 1 && args[0] === "--version",
  }),
  ["diff", { deep: /^(?:-(?!-)\w*r|--rec)/ }],
  // -C writes a compiled magic file; a magic file that isn't one is printed as its errors.
  ["file", unless(/^(?:-\w*[CmM]|--(?:co|ma))/)],
  ["find", unless(/^-(?:exec|ok|delete|fprint|fls)/)],
  // -plist names the file it writes.
  ["mdls", unless(/^--?p/)],
  // A program can import a file's JSON from anywhere.
  ["jq", unless(/^(?:-\w*[fL]|--(?:from|lib))|\b(?:import|include)\b/)],
  // `ps e`, `ps auxE` and `ps -E` print each process's environment, with the keys in it.
  ["ps", { opens: false, ...unless(/^[a-zA-Z]*e|^-?[a-zA-Z]*E|env/) }],
  [
    "rg",
    {
      deep: /^(?:-(?!-)\w*L|--fol)/,
      // --pre and --hostname-bin run a program.
      ...unless(/^--(?:pre|hostname-bin)/),
      here: (args) => unnamed(args, /^(?:-[acFHIiLlNnoPSsUuvwx]+|-[ABCm]\d+|--[a-z-]+=.*)$/),
    },
  ],
  // Only a range of lines: sed's scripts can write files and run commands.
  [
    "sed",
    {
      allows: ([option, script = "", ...files]) =>
        option === "-n" && /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(script) && !has(files, /^-/),
    },
  ],
  // --compress-program runs one.
  ["sort", unless(/^(?:-\w*[oT]|--(?:o|co|fil|t))/)],
  // A second file is where it writes, and a pattern may find two.
  [
    "uniq",
    {
      allows: (args, words) =>
        args.filter((arg) => !/^-[cdiu]+$/.test(arg)).length < 2 &&
        words.every(({ glob }) => glob === -1),
    },
  ],
]);

const LOCALE = /^(?:TZ|LANG|LC_[A-Z]+)=/;

/** Where `text`, an argument, leads from the folder `cwd`. */
const placed = (text: string, cwd: string) => (isAbsolute(text) ? text : join(cwd, text));

/** The paths an argument may name: itself, or a value an option carries (`--file=x`, `-nfx`). */
function pathsIn(text: string): string[] {
  if (!text.startsWith("-")) return [text];
  if (text.startsWith("--")) return text.includes("=") ? [text.slice(text.indexOf("=") + 1)] : [];
  return Array.from(text.slice(2), (_, at) => text.slice(at + 2));
}

/** Whether a command run in `cwd`, a realpath, may open what `word` names. */
async function openable(
  word: Word,
  cwd: string,
  policy: FolderPolicy,
  deep: boolean,
): Promise<boolean> {
  const glob = word.text.startsWith("-") ? -1 : word.glob;
  for (const path of pathsIn(word.text)) {
    // The kernel follows a link before the `..` after it, which the text alone can't.
    if (/(?:^|\/)\.\.(?:\/|$)/.test(path.replace(/^(?:\.\.(?:\/|$))+/, ""))) return false;
    // What a pattern matches lies in the folder before it, as many folders down as it goes on.
    const start = glob === -1 ? path : path.slice(0, path.lastIndexOf("/", glob) + 1);
    const place = placed(start, cwd);
    await policy.resolve(place, "read");
    if (deep && (await policy.mayHoldKeys(place))) return false;
    if (glob !== -1) {
      const pattern = path.slice(start.length);
      // Before 5.2, bash finds `..` with `.*`, `.?` and their like.
      if (/(?:^|\/)\.{1,2}[*?[]/.test(pattern)) return false;
      const down = pattern.split("/").length;
      // A search goes on through what the pattern finds.
      if (await policy.mayHoldKeys(place, deep ? down + 1 : down)) return false;
    }
  }
  return true;
}

/** Whether a pattern among `words` may find a file in one of `cwds` that is named as an option is. */
async function findsOption(words: readonly Word[], cwds: ReadonlySet<string>): Promise<boolean> {
  if (!words.some(({ text, glob }) => glob === 0 || (glob > 0 && text.startsWith("-"))))
    return false;
  const names = await Promise.all(Array.from(cwds, (cwd) => readdir(cwd)));
  return names.flat().some((name) => name.startsWith("-"));
}

/** Whether `program`, run on `words` in any of the folders `cwds`, only looks. */
async function onlyLooks(
  program: string,
  words: readonly Word[],
  cwds: ReadonlySet<string>,
  policy: FolderPolicy,
): Promise<boolean> {
  const name = program.replace(/^\/(?:usr\/)?bin\//, "");
  const args = words.map(({ text }) => text);
  const reader = READERS.get(name);
  if (reader === undefined || reader.allows?.(args, words) === false) return false;
  if (reader.deep !== undefined && has(args, reader.deep)) return false;
  // `sort *` writes x where a file is called `--output=x`.
  if ((reader.allows ?? reader.deep) !== undefined && (await findsOption(words, cwds)))
    return false;
  if (reader.opens === false) return true;
  for (const cwd of cwds) {
    if (reader.here?.(args) === true && (await policy.mayHoldKeys(cwd))) return false;
    for (const word of words) {
      if (!(await openable(word, cwd, policy, reader.deep !== undefined))) return false;
    }
  }
  return true;
}

/** Whether `line`, a bash command line run in the task's folder, only looks. */
export async function isReadOnlyCommand(line: string, policy: FolderPolicy): Promise<boolean> {
  const commands = commandsOf(line, policy.home);
  if (commands === null || commands.length === 0) return false;
  try {
    // The folders the shell may be in, where the last command worked and where it failed: any may do
    // either, but a `cd` to a folder that is there works. What follows `&&` or `||` may not run.
    let worked = new Set([await realpath(policy.folder)]);
    let failed = new Set<string>();
    // bash's `cd ..` goes back through the link it came by, unlike a path's `..`.
    let linked = false;
    for (const { words, after, piped } of commands) {
      while (words[0] !== undefined && LOCALE.test(words[0].text)) words.shift();
      const [first, ...rest] = words;
      if (first === undefined || (first.glob !== -1 && first.text !== "[")) return false;
      const from =
        after === "&&" ? worked : after === "||" && failed.size > 0 ? failed : worked.union(failed);
      let to = from;
      let lost = from;
      if (first.text === "cd") {
        const target = rest[0] ?? { text: policy.home, glob: -1 };
        if (piped || rest.length > 1 || target.glob !== -1 || target.text.startsWith("-")) {
          return false;
        }
        if (linked && target.text.startsWith("..")) return false;
        to = new Set();
        for (const cwd of from) {
          if (!(await openable(target, cwd, policy, false))) return false;
          const named = placed(target.text, cwd);
          const folder = await realpath(named);
          await access(folder, constants.X_OK);
          if (!(await stat(folder)).isDirectory()) return false;
          linked ||= folder !== named;
          to.add(folder);
        }
        lost = new Set();
      } else if (!(await onlyLooks(first.text, rest, from, policy))) {
        return false;
      }
      worked = after === "||" ? worked.union(to) : to;
      failed = after === "&&" ? failed.union(lost) : lost;
    }
    return true;
  } catch {
    // It names a place no task may read, or one that can't be looked up.
    return false;
  }
}
