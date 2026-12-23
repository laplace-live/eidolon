// An account's own voices as React Query keeps them, through real observers.
import { focusManager, InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountVoicesResponse, Voice } from "@/lib/api";
import { ownVoicesQuery } from "./queries";

const page = (...ids: string[]): AccountVoicesResponse => ({
  status: "ok",
  total: ids.length,
  totalIsExact: true,
  hasMore: false,
  items: ids.map((id) => ({ id }) as Voice),
});

const clients: QueryClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) {
    client.unmount();
    client.clear();
  }
  focusManager.setFocused(undefined);
});

/** An observer on `account`'s list as `q` searches it, over a Fish that never answers. */
function observe(client: QueryClient, account: string, q: string) {
  const queryFn = vi.fn(() => new Promise<AccountVoicesResponse>(() => {}));
  const observer = new InfiniteQueryObserver(client, {
    ...ownVoicesQuery(account, q, ""),
    queryFn,
  });
  return { observer, queryFn, unsubscribe: observer.subscribe(() => {}) };
}

/** A client that has just listed fish's voices. */
function listed(): QueryClient {
  const client = new QueryClient();
  client.mount();
  clients.push(client);
  client.setQueryData(ownVoicesQuery("fish", "", "").queryKey, {
    pages: [page("a")],
    pageParams: [1],
  });
  return client;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a list keeps its rows while its next search loads, but never another account's", () => {
  const { observer, unsubscribe } = observe(listed(), "fish", "");
  observer.setOptions({
    ...ownVoicesQuery("fish", "mg", ""),
    queryFn: () => new Promise(() => {}),
  });
  expect(observer.getCurrentResult()).toMatchObject({
    isPlaceholderData: true,
    data: { pages: [page("a")] },
  });
  observer.setOptions({
    ...ownVoicesQuery("fish-2", "mg", ""),
    queryFn: () => new Promise(() => {}),
  });
  expect(observer.getCurrentResult()).toMatchObject({ isPlaceholderData: false, data: undefined });
  unsubscribe();
});

test("coming back to the window asks Fish again, however soon", async () => {
  const { queryFn, unsubscribe } = observe(listed(), "fish", "");
  await settle();
  expect(queryFn).not.toHaveBeenCalled();
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await settle();
  expect(queryFn).toHaveBeenCalledTimes(1);
  unsubscribe();
});
