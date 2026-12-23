import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { soon } from "@/test/soon";
import { reread } from "./reread";

/** An observed query whose first read waits for `release` and answers "stale"; later ones "fresh". */
function slowFirstRead() {
  const client = new QueryClient();
  const queryKey = ["chats", "a"];
  const first = Promise.withResolvers<string>();
  const queryFn = vi.fn(async () => "fresh").mockReturnValueOnce(first.promise);
  const unsubscribe = new QueryObserver(client, { queryKey, queryFn }).subscribe(() => {});
  return { client, queryKey, queryFn, release: () => first.resolve("stale"), unsubscribe };
}

test("a query is read once more after a first read still in flight, which may predate the stream", async () => {
  const { client, queryKey, queryFn, release, unsubscribe } = slowFirstRead();
  const done = reread(client, queryKey);
  release();
  await done;
  expect(client.getQueryData(queryKey)).toBe("fresh");
  expect(queryFn).toHaveBeenCalledTimes(2);
  unsubscribe();
});

test("one with data already is read once", async () => {
  const { client, queryKey, queryFn, release, unsubscribe } = slowFirstRead();
  release();
  await soon(() => expect(client.getQueryData(queryKey)).toBe("stale"));
  await reread(client, queryKey);
  expect(client.getQueryData(queryKey)).toBe("fresh");
  expect(queryFn).toHaveBeenCalledTimes(2);
  unsubscribe();
});
