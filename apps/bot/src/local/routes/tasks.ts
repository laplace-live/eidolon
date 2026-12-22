// /api/local/tasks: the app's tasks, which she starts in a chat with start_task, and the answers
// the owner clicks to each one's questions. No route starts a task, writes to one or deletes one.
import { isTaskId } from "@eidolon/assistant";
import { isChatId } from "@eidolon/chat";
import type { TaskApproveRequest } from "../api.ts";
import { localError, localJson, ndjsonResponse, readJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";
import { type TaskManager, TaskRefused } from "../tasks/manager.ts";

const TASK_BODY_LIMIT = 16 * 1024;

/** TaskRefused's answer; anything else is rethrown. */
function refusal(error: unknown): Response {
  if (error instanceof TaskRefused) return localError(error.status, error.code, error.message);
  throw error;
}

/** What `work` gives, as a 200, or TaskRefused's answer. */
export async function answer(work: () => Promise<unknown>): Promise<Response> {
  try {
    return localJson(200, await work());
  } catch (error) {
    return refusal(error);
  }
}

/** The 400 for a path's `:id` that is no task id: ids are only ever looked up. */
function idRefusal(id: string): Response | null {
  return isTaskId(id) ? null : localError(400, "bad-request", "That is not a task id");
}

export function tasksRoutes(tasks: TaskManager): LocalRouteSpec[] {
  return [
    {
      route: "GET /api/local/tasks",
      handler(_request, { url }) {
        const chat = url.searchParams.get("chat");
        if (chat !== null && !isChatId(chat)) {
          return localError(400, "bad-request", "`chat` is a chat's id");
        }
        return answer(async () => {
          const found = await tasks.list(chat === null ? {} : { chat });
          // No page reads `asked`, up to 80,000 characters a task: its prompt and reviews do.
          return { tasks: found.map(({ asked: _, ...task }) => task) };
        });
      },
    },
    {
      route: "GET /api/local/tasks/:id",
      handler(_request, { params }) {
        const id = params.id as string;
        return idRefusal(id) ?? answer(() => tasks.get(id));
      },
    },
    {
      route: "GET /api/local/tasks/:id/events",
      async handler(_request, { params, url }) {
        const id = params.id as string;
        const refused = idRefusal(id);
        if (refused !== null) return refused;
        const after = url.searchParams.get("after") ?? "0";
        if (!/^\d{1,15}$/.test(after)) {
          return localError(400, "bad-request", "`after` is a byte offset into the transcript");
        }
        try {
          return ndjsonResponse(await tasks.events(id, Number(after)));
        } catch (error) {
          return refusal(error);
        }
      },
    },
    {
      route: "POST /api/local/tasks/:id/approve",
      async handler(request, { params }) {
        const id = params.id as string;
        const refused = idRefusal(id);
        if (refused !== null) return refused;
        const body = await readJson(request, TASK_BODY_LIMIT);
        if (!body.ok) return body.response;
        return answer(() => tasks.approve(id, body.value as TaskApproveRequest));
      },
    },
    {
      route: "POST /api/local/tasks/:id/continue",
      handler(_request, { params }) {
        const id = params.id as string;
        return idRefusal(id) ?? answer(() => tasks.continue(id));
      },
    },
    {
      route: "DELETE /api/local/tasks/:id",
      handler(_request, { params }) {
        const id = params.id as string;
        return idRefusal(id) ?? answer(() => tasks.cancel(id));
      },
    },
  ];
}
