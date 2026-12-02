// mod.followUps, what a mod's server.js asks of her follow-ups: plan one of a persona's in a chat,
// which she tells as she tells her own, her line marked as the mod's; and cancel or list the mod's
// own. What a mod gets wrong, or a plan the follow-ups refuse, it reads as the error it is thrown.
import { isChatId, type MessageSource, type ParticipantId } from "@eidolon/chat";
import { isPlainObject, personaIds } from "@eidolon/config";
import type { ModCall } from "../mods/servers.ts";
import {
  FOLLOW_UP_ID,
  FOLLOW_UP_MAX_LEAD_MS,
  FOLLOW_UP_NOTE_MAX_CHARS,
  type FollowUp,
  followUpNote,
  MAX_PENDING_FOLLOW_UPS,
  MOD_FOLLOW_UP_MIN_LEAD_MS,
  sameSource,
} from "./follow-ups.ts";
import type { ChatRunner } from "./runner.ts";

/** eidolon.d.ts's ModFollowUp. */
type ModFollowUp = Pick<
  FollowUp,
  "id" | "chat" | "persona" | "at" | "note" | "createdAt" | "autoPlay"
>;

function listed({ id, chat, persona, at, note, createdAt, autoPlay }: FollowUp): ModFollowUp {
  return { id, chat, persona, at, note, createdAt, ...(autoPlay ? { autoPlay } : {}) };
}

/** `chat` when it names a chat the store has, its participants with it. */
async function chatOf(
  runner: ChatRunner,
  chat: unknown,
): Promise<{ readonly id: string; readonly participants: readonly ParticipantId[] }> {
  if (typeof chat !== "string" || !isChatId(chat)) {
    throw new TypeError("`chat` is a chat's id, as `turn.chat.id` gives it");
  }
  return { id: chat, participants: await runner.participants(chat) };
}

async function schedule(
  runner: ChatRunner,
  source: MessageSource,
  plan: unknown,
): Promise<ModFollowUp> {
  if (!isPlainObject(plan)) {
    throw new TypeError("followUps.schedule takes { chat, persona, at, note }");
  }
  const chat = await chatOf(runner, plan.chat);
  const { persona, at } = plan;
  if (
    typeof persona !== "string" ||
    !chat.participants.includes(persona) ||
    !personaIds().includes(persona)
  ) {
    throw new Error(`\`persona\` is the id of a persona in chat ${chat.id}`);
  }
  if (typeof at !== "number" || !Number.isFinite(at)) {
    throw new TypeError("`at` is when it is due, in ms since the epoch, as Date.now() counts");
  }
  if (plan.autoPlay !== undefined && typeof plan.autoPlay !== "boolean") {
    throw new TypeError("`autoPlay` is true or false");
  }
  const note = followUpNote(plan.note);
  if (note === "" || [...note].length > FOLLOW_UP_NOTE_MAX_CHARS) {
    throw new TypeError(
      `\`note\` says what she should bring up, at most ${FOLLOW_UP_NOTE_MAX_CHARS} characters`,
    );
  }
  if (!runner.followUps.enabled()) {
    throw new Error("Follow-ups are off: the owner turns them on in Settings");
  }
  const planned = await runner.followUps.schedule({
    chat: chat.id,
    persona,
    at: Math.round(at),
    note,
    source,
    ...(plan.autoPlay === true ? { autoPlay: true as const } : {}),
  });
  if ("id" in planned) return listed(planned);
  switch (planned.refused) {
    case "soon":
      throw new Error(`\`at\` is less than ${MOD_FOLLOW_UP_MIN_LEAD_MS / 1000} seconds ahead`);
    case "far":
      throw new Error(`\`at\` is more than ${FOLLOW_UP_MAX_LEAD_MS / 86_400_000} days ahead`);
    case "full":
      throw new Error(
        `${source.name} has ${MAX_PENDING_FOLLOW_UPS} follow-ups for ${persona} in this chat still ` +
          `to come (${planned.pending.map((each) => each.id).join(", ")}): cancel one first`,
      );
  }
}

async function cancel(
  runner: ChatRunner,
  source: MessageSource,
  chat: unknown,
  id: unknown,
): Promise<boolean> {
  const { id: chatId } = await chatOf(runner, chat);
  if (typeof id !== "string" || !FOLLOW_UP_ID.test(id)) {
    throw new TypeError("`id` is a follow-up's, as followUps.schedule answered it");
  }
  const mine = (await runner.followUps.pending(chatId)).some(
    (each) => each.id === id && sameSource(each, { source }),
  );
  if (!mine) return false;
  return (await runner.followUps.cancel(chatId, id))?.cancelled === true;
}

async function pending(
  runner: ChatRunner,
  source: MessageSource,
  chat: unknown,
): Promise<ModFollowUp[]> {
  const { id } = await chatOf(runner, chat);
  return (await runner.followUps.pending(id))
    .filter((each) => sameSource(each, { source }))
    .map(listed);
}

/** mod.followUps' calls on `runner`'s follow-ups, by the names the mod's child sends them. */
export function modFollowUps(runner: () => ChatRunner): ReadonlyMap<string, ModCall> {
  const of = (mod: string): MessageSource => ({ kind: "mod", name: mod });
  return new Map<string, ModCall>([
    ["followUps.schedule", (mod, [plan]) => schedule(runner(), of(mod), plan)],
    ["followUps.cancel", (mod, [chat, id]) => cancel(runner(), of(mod), chat, id)],
    ["followUps.pending", (mod, [chat]) => pending(runner(), of(mod), chat)],
  ]);
}
