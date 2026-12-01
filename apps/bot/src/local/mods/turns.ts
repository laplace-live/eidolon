// What the mods' server halves add to a turn of hers: the Mods provider, which puts each running
// mod's text in her view as a developer block named after the mod, replaced every turn as the
// status block of her tasks is, and their tools, which the runner offers where she answers a line.
import { activePersona, errorText, isPlainObject, personaTimeZone } from "@eidolon/config";
import { isModName } from "@eidolon/config/ui-mods";
import type { LlmTool, PersonaParts } from "@eidolon/engine";
import { ANSWER_MS, CALL_CONTEXT_MS, type ModServers, type ModTurn } from "./servers.ts";

/** How a mod's block starts: `模组 <name>：`, then its text on the next line. */
const BLOCK = /^模组 ([^：\n]+)：\n/;

/** Mod `name`'s block of `text`, as her view holds it. */
export function modBlock(name: string, text: string): string {
  return `模组 ${name}：\n${text}`;
}

/** Whether a developer block's `content` is a mod's. */
export function isModContext(content: string): boolean {
  const name = BLOCK.exec(content)?.[1];
  return name !== undefined && isModName(name);
}

function isModBlock(message: unknown): boolean {
  return (
    isPlainObject(message) &&
    message.role === "developer" &&
    typeof message.content === "string" &&
    isModContext(message.content)
  );
}

/** The turn running now, in chat `chatId`, as a mod is told it: she is the active persona. */
function turnIn(chatId: string): ModTurn {
  const persona = activePersona();
  return {
    persona: { id: persona.id, name: persona.identity.name },
    chat: { id: chatId },
    timeZone: personaTimeZone(),
  };
}

/**
 * The provider for a turn of hers in chat `chatId`: it takes out the mods' earlier blocks, then puts
 * each running mod's text just before the view's last user message, in mods.json's order. Run
 * first, they sit farthest from the owner's line, behind her follow-ups and her tasks. On a
 * `call`, whose reply is heard, a mod gets less time to answer.
 */
export function modsProvider(
  servers: Pick<ModServers, "context">,
  chatId: string,
  options: { readonly call?: boolean } = {},
): PersonaParts["providers"][number] {
  return {
    label: "Mods",
    provider: {
      async onContext({ context, signal }) {
        const blocks = await servers.context(
          turnIn(chatId),
          signal,
          options.call === true ? CALL_CONTEXT_MS : undefined,
        );
        const messages = context.getMessages().filter((message) => !isModBlock(message));
        if (blocks.length > 0) {
          const last = messages.findLastIndex(
            (message) => isPlainObject(message) && message.role === "user",
          );
          messages.splice(
            last === -1 ? messages.length : last,
            0,
            ...blocks.map(({ name, text }) => ({
              role: "developer",
              content: modBlock(name, text),
            })),
          );
        }
        context.setMessages(messages);
      },
      errorMessage: (error) => `Mods: ${errorText(error)}`,
    },
  };
}

/**
 * The running mods' tools, for a turn of hers in chat `chatId`: what one answers she reads back, an
 * object as it is and anything else as `{result}`; what one throws, or a mod that stopped, she
 * reads as `{error}`.
 */
export function modTools(
  servers: Pick<ModServers, "tools" | "runTool">,
  chatId: string,
): LlmTool[] {
  return servers.tools().map(({ mod, name, spec }) => ({
    schema: { ...spec, name },
    cancelOnInterruption: true,
    timeoutSecs: ANSWER_MS / 1000,
    async run(call) {
      try {
        const value = await servers.runTool(
          mod,
          spec.name,
          call.arguments,
          turnIn(chatId),
          call.signal,
        );
        return isPlainObject(value) ? value : { result: value };
      } catch (error) {
        if (call.signal.aborted) throw call.signal.reason;
        return { error: errorText(error) };
      }
    },
  }));
}
