// What a call of a task's would do that its permission level decides: a command that does more than
// look, a script, a file outside the folders it may write, an MCP call, or a page at a URL it put
// together itself, which could carry what the task knows to whoever answers there. Each comes as
// Approve for Me reviews it and as the owner is shown it, with what an OK opens to the rest of the
// task. Any other call runs at every level.
import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BASH,
  bashCommand,
  CODEMODE,
  type CommandShell,
  type FolderPolicy,
  isReadOnlyCommand,
  type McpArgument,
  type McpSession,
  type McpToolRef,
  mcpArgumentList,
  mcpStanding,
  PathRefused,
  POWERSHELL,
  type ReviewedAction,
  readMcpConfig,
  scriptCode,
  scriptHead,
  sliceHead,
  type TaskAction,
  type TaskSnapshot,
  WEB_FETCH,
  webFetchUrl,
} from "@eidolon/assistant";
import type { MindToolCall } from "@eidolon/engine";

/** An action the task's level decides, unless it is `known`. */
export interface Considered {
  readonly action: ReviewedAction;
  /** As the owner is shown it. */
  readonly shown: TaskAction;
  /** The owner always allows it: it runs at every level. */
  readonly known?: boolean;
  /** What the owner's allow opens to the rest of the task. */
  readonly opens?: { readonly grant: string } | { readonly site: string };
  /** What a write its level lets through opens: no more than that write makes. */
  readonly makes?: string;
  /** What it gives back may be anyone's words, as a program's output or an MCP server's answer is. */
  readonly outside?: boolean;
}

/** What a call is considered by. */
export interface Considering {
  readonly snapshot: TaskSnapshot;
  readonly policy: FolderPolicy;
  readonly mcp: McpSession | null;
  readonly dataHome: string;
  /** Commands are on in Settings, and scripts with them. */
  readonly commands: boolean;
  /** The texts a URL may come from: what the owner and she say, and what the web answered. */
  readonly given: readonly string[];
}

type Answered = Considered | { readonly block: string } | null;

const COMMANDS_OFF: Readonly<Record<CommandShell, string>> = {
  bash: "The owner turned commands off, so bash can't run anything now.",
  powershell: "The owner turned commands off, so PowerShell can't run anything now.",
};
const SCRIPTS_OFF = "The owner turned commands off, so codemode can't run a script now.";
const MCP_CROWDED =
  "This call has too many arguments, or names too long, to show the owner. Make it with fewer.";
/** The most an MCP call's arguments may take as JSON in its question. */
const SHOWN_ARGUMENTS_BYTES = 12 * 1024;

/** What `call`, its arguments validated, would do; null when nobody has to be asked about it. */
export async function consider(call: MindToolCall, by: Considering): Promise<Answered> {
  const mcp = by.mcp?.toolOf(call.name, call.arguments);
  if (mcp !== undefined) return ofMcp(call, mcp, by);
  switch (call.name) {
    case BASH:
      return ofCommand(call, "bash", by);
    case POWERSHELL:
      return ofCommand(call, "powershell", by);
    case CODEMODE:
      return ofScript(call, by);
    case WEB_FETCH:
      return ofFetch(call, by);
    case "write":
    case "edit":
      return ofWrite(call, by);
    default:
      return null;
  }
}

// In each, null for arguments the tool itself refuses, whatever anyone says.

async function ofCommand(
  call: MindToolCall,
  shell: CommandShell,
  { snapshot, policy, commands }: Considering,
): Promise<Answered> {
  const command = bashCommand(call.arguments);
  if (command === null) return null;
  // A run made before the owner turned commands off still has its command tools.
  if (!commands) return { block: COMMANDS_OFF[shell] };
  if (shell === "bash" && (await isReadOnlyCommand(command, policy))) return null;
  return {
    action: { kind: "command", shell, command, folder: snapshot.brief.folder },
    shown: { kind: "command", command, ...(shell === "powershell" ? { shell } : {}) },
    outside: true,
  };
}

function ofScript(call: MindToolCall, { snapshot, commands }: Considering): Answered {
  const code = scriptCode(call.arguments);
  if (code === null) return null;
  if (!commands) return { block: SCRIPTS_OFF };
  return {
    action: { kind: "script", code, folder: snapshot.brief.folder },
    shown: { kind: "script", ...scriptHead(code) },
    outside: true,
  };
}

async function ofWrite(call: MindToolCall, { policy }: Considering): Promise<Answered> {
  const { path } = call.arguments;
  if (typeof path !== "string") return null;
  try {
    await policy.resolve(path, "write");
    return null;
  } catch (error) {
    // A key, or a repository's git directory: no level lets a task write one, and the tool says so.
    if (!(error instanceof PathRefused) || error.why !== "outside") return null;
    const makes = await madeBy(error.path);
    const folder = makes === error.path ? dirname(makes) : makes;
    // Else the file alone.
    const opened = (await policy.mayOpen(folder)) ? { folder } : {};
    return {
      action: { kind: "write", path: error.path },
      shown: { kind: "write", path: error.path, ...opened },
      opens: { grant: opened.folder ?? error.path },
      makes,
    };
  }
}

/** What writing `target` makes: the topmost folder missing on the way to it, else the file. */
async function madeBy(target: string): Promise<string> {
  const missing = (path: string): Promise<boolean> =>
    lstat(path).then(
      () => false,
      () => true,
    );
  let made = target;
  for (let folder = dirname(made); folder !== made && (await missing(folder)); ) {
    made = folder;
    folder = dirname(folder);
  }
  return made;
}

/** mcp.json is read at each call, so a server turned off since the task started gets no more. */
async function ofMcp(
  call: MindToolCall,
  { server, tool, hint }: McpToolRef,
  { dataHome }: Considering,
): Promise<Answered> {
  const standing = mcpStanding(await readMcpConfig(dataHome), server, tool);
  if (standing === "off") {
    return { block: `The owner turned off the MCP server ${server}; don't call its tools again.` };
  }
  const args = shownArguments(call.arguments);
  if (args === null) return { block: MCP_CROWDED };
  const claim = hint === undefined ? {} : { hint };
  return {
    action: { kind: "mcp", server, tool, arguments: call.arguments, ...claim },
    shown: { kind: "mcp", server, tool, args, ...claim },
    known: standing === "always",
    outside: true,
  };
}

/**
 * Every argument of an MCP call for its question, each head cut shorter until they fit; null when
 * their names and sizes alone don't.
 */
function shownArguments(args: Readonly<Record<string, unknown>>): McpArgument[] | null {
  let list = mcpArgumentList(args);
  let head = list.reduce((most, arg) => Math.max(most, arg.head.length), 0);
  while (Buffer.byteLength(JSON.stringify(list)) > SHOWN_ARGUMENTS_BYTES) {
    if (head === 0) return null;
    head = Math.floor(head / 2);
    list = list.map((arg) => ({ ...arg, head: sliceHead(arg.head, head) }));
  }
  return list;
}

/** A page at a URL it was given, or on a site the owner let it read, is fetched unasked. */
function ofFetch(call: MindToolCall, { snapshot, given }: Considering): Answered {
  const url = webFetchUrl(call.arguments);
  if (url === null) return null;
  const site = url.hostname;
  if (snapshot.sites?.includes(site) || holds(given, url)) return null;
  return {
    action: { kind: "fetch", url: url.href },
    shown: { kind: "fetch", url: url.href },
    opens: { site },
  };
}

/**
 * Whether one of `texts` holds `url`, with or without its scheme, or a longer URL it starts. Its host
 * counts whole, as another's name can end or start with it, and in any letter case, as a phone's
 * keyboard may start a line with it.
 */
function holds(texts: readonly string[], { host, pathname, search }: URL): boolean {
  const rest = `${pathname}${search}`.replace(/\/$/, "");
  const forms = [rest];
  try {
    forms.push(decodeURI(rest));
  } catch {
    // It isn't UTF-8 percent-encoded, so nobody writes it another way.
  }
  const name = host.replace(/[^\w-]/g, "\\$&");
  const hosts = new RegExp(`(?<![\\w.-])${name}(?![\\w-]|\\.\\w)`, "gi");
  return texts.some((text) =>
    Array.from(text.matchAll(hosts), ({ index }) => index + host.length).some((end) =>
      forms.some((form) => text.startsWith(form, end)),
    ),
  );
}
