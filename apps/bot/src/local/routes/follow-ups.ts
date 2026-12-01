// /api/local/chats/:id/follow-ups: the follow-ups planned in a chat, still to come, and the owner's
// cancel of one. Her tools plan them, and mods' server.js through mod.followUps.
import { isChatId } from "@eidolon/chat";
import type { ChatFollowUps } from "../api.ts";
import { FOLLOW_UP_ID } from "../chats/follow-ups.ts";
import type { ChatRunner } from "../chats/runner.ts";
import { localError, localJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";
import { chatErrorResponse } from "./chats.ts";

/** Chat `id`'s follow-ups still to come, soonest first; rejects when the store hasn't the chat. */
async function listed(runner: ChatRunner, id: string): Promise<ChatFollowUps> {
  await runner.store.summary(id);
  const pending = await runner.followUps.pending(id);
  return {
    followUps: pending.map(({ id, persona, at, note, createdAt, source }) => ({
      id,
      persona,
      at,
      note,
      createdAt,
      ...(source === undefined ? {} : { source }),
    })),
    enabled: runner.followUps.enabled(),
  };
}

/** `answer()`, with chatErrorResponse's answer for an unknown chat. */
async function inChat(answer: () => Promise<Response>): Promise<Response> {
  try {
    return await answer();
  } catch (error) {
    const refused = chatErrorResponse(error);
    if (refused === null) throw error;
    return refused;
  }
}

export function followUpsRoutes(runner: () => ChatRunner): LocalRouteSpec[] {
  return [
    {
      route: "GET /api/local/chats/:id/follow-ups",
      handler(_request, { params }) {
        const id = params.id as string;
        if (!isChatId(id)) return localError(400, "bad-request", "That is not a chat id");
        return inChat(async () => localJson(200, await listed(runner(), id)));
      },
    },
    {
      route: "DELETE /api/local/chats/:id/follow-ups/:followUp",
      handler(_request, { params }) {
        const id = params.id as string;
        const followUp = params.followUp as string;
        if (!isChatId(id)) return localError(400, "bad-request", "That is not a chat id");
        if (!FOLLOW_UP_ID.test(followUp)) {
          return localError(400, "bad-request", "That is not a follow-up's id");
        }
        return inChat(async () => {
          await runner().store.summary(id);
          const found = await runner().followUps.cancel(id, followUp);
          if (found === null || !found.cancelled) {
            return localError(
              404,
              "unknown-follow-up",
              "No follow-up still to come in this chat has that id",
            );
          }
          return localJson(200, await listed(runner(), id));
        });
      },
    },
  ];
}
