import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { TASK_STATUSES, task } from "@/test/tasks";
import { stoppedByTurningOff, tasksQuery } from "./queries";

afterEach(() => {
  vi.restoreAllMocks();
});

test("turning Assistant Mode off stops every task that hasn't ended, those waiting too, read afresh", async () => {
  const tasks = TASK_STATUSES.map((status, i) => task(i + 1, status));
  const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ tasks }));
  const client = new QueryClient();
  // As the nav last read them.
  client.setQueryData(tasksQuery.queryKey, { tasks: [] });
  expect(await stoppedByTurningOff(client)).toBe(3);
  expect(fetched).toHaveBeenCalledExactlyOnceWith("/api/local/tasks", expect.anything());
});

test("how many it stops is unknown while the tasks can't be read", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json(
      { error: { code: "internal", message: "Eidolon hit an error" } },
      { status: 500 },
    ),
  );
  expect(await stoppedByTurningOff(new QueryClient())).toBeNull();
});
