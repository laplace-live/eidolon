import { QueryClient, useMutation } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from "vitest";
import { useLocation } from "wouter";
import { avatarVersion } from "@/components/avatar/version";
import { RouteError } from "@/components/route-error";
import { SubspaceSwitcher } from "@/components/subspace-switcher";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { SubspaceStateResponse } from "@/lib/api";
import * as api from "@/lib/api";
import { toastError } from "@/lib/feedback";
import { createBrowserHistory } from "@/lib/navigation";
import { type MountedApp, markup, mountApp, mountHook } from "@/test/app";
import { inCall } from "@/test/call";
import { desktopApp } from "@/test/desktop";
import { showDialogs, showMenus, showSelects } from "@/test/parts";
import { soon } from "@/test/soon";
import { AddSubspaceServerDialog } from "./add-server-dialog";
import {
  resetHostCacheAndRoute,
  subspaceQuery,
  useCreateShareOffer,
  usePairSubspaceServer,
  useRemoveSubspaceServer,
  useSubspaceHostEpoch,
  useSubspaceHostSync,
  useSwitchSubspaceHost,
} from "./queries";
import { ServersCard } from "./servers-card";
import { ShareCard } from "./share-card";

type Server = SubspaceStateResponse["servers"][number];

const server = (id: string, name: string, extra: Partial<Server> = {}): Server => ({
  id,
  name,
  mode: "direct",
  endpoint: { host: "10.0.0.5", port: 45123 },
  relay: null,
  addedAt: 1,
  lastConnectedAt: null,
  lastVersion: null,
  connectionState: "connected",
  lastError: null,
  latencyMs: 5,
  ...extra,
});

const SHARE: SubspaceStateResponse["share"] = {
  hostName: "Studio Mac",
  shareMode: "direct",
  directPort: 45123,
  directAddress: "192.0.2.50",
  addresses: [{ address: "192.168.1.10", interfaceName: "en0", kind: "lan" }],
  listening: false,
  listeningPort: null,
  relayConnected: false,
  relayError: null,
  activeOffer: null,
  grants: [],
};

const RELAY_AUTH: SubspaceStateResponse["relayAuth"] = {
  authUrl: "https://id.laplace.live",
  relayUrl: "https://eidolon-relay.vrp.moe",
  status: "signed-out",
  user: null,
  deviceFlow: {
    status: "idle",
    userCode: null,
    verificationUri: null,
    verificationUriComplete: null,
    expiresAt: null,
    error: null,
  },
};
const SIGNED_IN = { ...RELAY_AUTH, status: "signed-in" } as const;

const subspace = (extra: Partial<SubspaceStateResponse> = {}): SubspaceStateResponse => ({
  activeHostId: null,
  servers: [],
  share: SHARE,
  relayAuth: RELAY_AUTH,
  ...extra,
});

let call: MockInstance<typeof api.call>;
let succeeded: MockInstance<typeof toast.success>;
let failed: MockInstance<typeof toast.error>;
let page: MountedApp | null = null;

beforeEach(() => {
  showDialogs();
  showMenus();
  showSelects();
  call = vi.spyOn(api, "call");
  succeeded = vi.spyOn(toast, "success").mockReturnValue(1);
  failed = vi.spyOn(toast, "error").mockReturnValue(1);
});

afterEach(async () => {
  await page?.unmount();
  page = null;
  api.resetExpectedSubspaceHost();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The server answers every route with `state`, but for those `answers` names. */
function serve(state: SubspaceStateResponse, answers: Readonly<Record<string, unknown>> = {}) {
  call.mockImplementation((async (route: string) => answers[route] ?? state) as typeof api.call);
}

/** What the page asked the server to change. */
const writes = () => call.mock.calls.filter(([route]) => !route.startsWith("GET "));

/** A cache that already has `state`, and asks the server again only when told to. */
function cached(state: SubspaceStateResponse): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(subspaceQuery.queryKey, state);
  return client;
}

/** `node` open while the server's state is `state`. */
async function open(node: ReactNode, state: SubspaceStateResponse): Promise<MountedApp> {
  await page?.unmount();
  page = await mountApp(inCall(node), { client: cached(state) });
  return page;
}

/** Runs `change` and lets the page hear of it, past the timer TanStack Query tells it with. */
const heard = (app: MountedApp, change: () => unknown) =>
  app.act(async () => {
    await change();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** Another read brings `state`. */
const refetch = (app: MountedApp, state: SubspaceStateResponse) =>
  heard(app, () => app.client.setQueryData(subspaceQuery.queryKey, state));

/** The host a write names as the one this page shows. */
async function writtenHost(): Promise<string | null> {
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
  await api.send("PUT /api/local/settings", { body: {} });
  return new Headers(fetch.mock.lastCall?.[1]?.headers).get("X-Eidolon-Expected-Host");
}

const conflict = async () =>
  Response.json(
    { error: { code: "conflict", message: "Active Subspace server changed" } },
    { status: 409 },
  );

const SETTINGS = "POST /api/local/subspace/share/settings";
const OFFER = "POST /api/local/subspace/share/offer";
const CUSTOM_HOST = { placeholder: "100.x.y.z" };

test("ShareCard preserves unsaved customHost edits across background subspaceQuery refetches", async () => {
  const card = await open(createElement(ShareCard), subspace());
  const typed = () => card.find("input", CUSTOM_HOST).props.value;
  expect(typed()).toBe("192.0.2.50");
  await card.type(CUSTOM_HOST, "100.64.0.99");
  expect(typed()).toBe("100.64.0.99");

  await refetch(card, subspace({ share: { ...SHARE, listening: true, listeningPort: 45123 } }));
  expect(typed()).toBe("100.64.0.99");
});

test("SubspaceSwitcher renders error servers with bg-destructive dot", () => {
  const broken = server("srv_err", "Broken Peer", {
    connectionState: "error",
    lastError: "Connection refused",
  });
  const switcher = createElement(SubspaceSwitcher, { side: "right" });
  const html = markup(inCall(createElement(SidebarProvider, null, switcher)), {
    client: cached(subspace({ servers: [broken] })),
  });
  expect(html).toContain("Broken Peer");
  expect(html).toContain("bg-destructive");
  expect(html).not.toContain("bg-muted-foreground");
});

test("useRemoveSubspaceServer cancels queries and resets host-scoped route when deleting the active server", async () => {
  serve(subspace());
  const client = cached(
    subspace({ activeHostId: "srv_1", servers: [server("srv_1", "Remote Studio")] }),
  );
  const cancel = vi.spyOn(client, "cancelQueries");
  const remove = vi.spyOn(client, "removeQueries");
  const history = createBrowserHistory(null);
  history.navigate("/chats/chat_remote_1");
  const hook = await mountHook(
    () => ({ pathname: useLocation()[0], remove: useRemoveSubspaceServer() }),
    { client, history },
  );
  page = hook;
  expect(hook.current.pathname).toBe("/chats/chat_remote_1");
  await hook.act(async () => {
    await hook.current.remove.mutateAsync("srv_1");
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(hook.current.pathname).toBe("/chats");
});

test("SubspaceSwitcher syncs expectedSubspaceHost and resets host-scoped route on cross-tab switch without double-resetting local switches", async () => {
  const servers = [server("srv_1", "Remote Studio")];
  const here = subspace({ servers });
  const there = subspace({ activeHostId: "srv_1", servers });
  const client = cached(here);
  const cancel = vi.spyOn(client, "cancelQueries");
  const remove = vi.spyOn(client, "removeQueries");
  const history = createBrowserHistory(null);
  history.navigate("/chats/chat_local_1");
  let pathname = "";
  let switchHost!: (hostId: string | null) => Promise<unknown>;
  function Shell() {
    [pathname] = useLocation();
    switchHost = useSwitchSubspaceHost().mutateAsync;
    return createElement(SidebarProvider, null, createElement(SubspaceSwitcher, { side: "right" }));
  }
  page = await mountApp(inCall(createElement(Shell)), { client, history });
  expect(pathname).toBe("/chats/chat_local_1");
  expect(page.container.textContent).toContain("Remote Studio");

  // Another tab switches: the next poll says so.
  await refetch(page, there);
  expect(page.container.innerHTML).toContain("Active Subspace Server: Remote Studio");
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(pathname).toBe("/chats");
  expect(await writtenHost()).toBe("srv_1");

  // Switching back in this tab resets once, not again as the sync sees the new host.
  serve(here);
  await heard(page, () => switchHost(null));
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(await writtenHost()).toBe("local");
});

test("AddSubspaceServerDialog toasts paired server name by pairedServerId even when activate is false", async () => {
  const route = "POST /api/local/subspace/servers";
  const servers = [server("srv_new", "Studio Mac Mini"), server("srv_existing", "Existing Box")];
  serve(subspace(), { [route]: { ...subspace({ servers }), pairedServerId: "srv_new" } });
  const dialog = await open(
    createElement(AddSubspaceServerDialog, { open: true, onOpenChange() {} }),
    subspace(),
  );
  await dialog.type({ placeholder: "eidolon://pair?code=…" }, "eidolon://pair?code=abc");
  await dialog.click({ role: "switch" });
  await dialog.submit();
  expect(writes()).toEqual([
    [route, { body: { code: "eidolon://pair?code=abc", name: undefined, activate: false } }],
  ]);
  expect(succeeded).toHaveBeenCalledWith("Paired with Studio Mac Mini.");
});

test("ShareCard refreshes pairing offer immediately when directAddress changes via selectAddress or applyCustomHost", async () => {
  serve(subspace(), { [OFFER]: { state: subspace() } });
  const card = await open(createElement(ShareCard), subspace());
  const offered = (address: string) => [
    [SETTINGS, { body: { directAddress: address } }],
    [OFFER, { body: { mode: "auto", address } }],
  ];
  await card.type(CUSTOM_HOST, "100.64.0.99");
  await card.click("Apply");
  expect(writes()).toEqual(offered("100.64.0.99"));

  call.mockClear();
  await card.click({ role: "option", value: "192.168.1.10" });
  expect(writes()).toEqual(offered("192.168.1.10"));
});

test("ServersCard EditServerForm rejects non-integer or trailing-garbage port strings like 8080x and 80.9", async () => {
  const state = subspace({ servers: [server("srv_edit", "Editable Peer")] });
  serve(state);
  const card = await open(createElement(ServersCard), state);
  await card.click("Edit Server");
  const port = { inputMode: "numeric" };
  expect(card.find("input", port).props.value).toBe("45123");
  for (const bad of ["8080x", "80.9", "0", "65536"]) {
    await card.type(port, bad);
    expect(card.find("button", "Save").props.disabled).toBe(true);
  }
  await card.type(port, "9000");
  expect(card.find("button", "Save").props.disabled).toBe(false);
  await card.submit();
  expect(writes()).toEqual([
    [
      "PATCH /api/local/subspace/servers/:id",
      { params: { id: "srv_edit" }, body: { name: "Editable Peer", host: "10.0.0.5", port: 9000 } },
    ],
  ]);
});

test("ServersCard and RouteError expose Disconnect when an active remote server is in error state", async () => {
  const active = (connectionState: Server["connectionState"]) =>
    subspace({
      activeHostId: "srv_err",
      servers: [server("srv_err", "Unreachable Peer", { connectionState })],
    });
  serve(active("disconnected"));
  const disconnects = async (node: ReactNode) => {
    const view = await open(node, active("error"));
    call.mockClear();
    await view.click("Disconnect");
    expect(writes()).toEqual([
      ["POST /api/local/subspace/servers/:id/disconnect", { params: { id: "srv_err" } }],
    ]);
    expect(view.findAll("button", "Disconnect")).toEqual([]);
    return view;
  };
  await disconnects(createElement(ServersCard));
  const failure = await disconnects(createElement(RouteError, { error: new Error("offline") }));
  failure.find("button", "Switch to This Computer");
  failure.find("button", "Open Subspace Settings");
});

test("subspaceQuery queryFn arms expected host header and resetHostCacheAndRoute resets persona avatar cache versions", async () => {
  serve(subspace({ activeHostId: "srv_remote_2" }));
  const client = new QueryClient();
  await client.query(subspaceQuery);
  expect(await writtenHost()).toBe("srv_remote_2");

  const before = avatarVersion("milky-green");
  const navigate = vi.fn();
  const revalidate = vi.fn();
  await resetHostCacheAndRoute(client, "/chats/c1", navigate, revalidate);
  expect(navigate).toHaveBeenCalledWith("/chats", { replace: true });
  expect(revalidate).toHaveBeenCalledTimes(1);
  expect(avatarVersion("milky-green")).toBeGreaterThan(before);
});

test("a poll that finds another host leaves writes naming the one the page still shows", async () => {
  const client = new QueryClient();
  serve(subspace());
  await client.query(subspaceQuery);
  serve(subspace({ activeHostId: "srv_other" }));
  await client.query({ ...subspaceQuery, staleTime: 0 });
  expect(client.getQueryData(subspaceQuery.queryKey)?.activeHostId).toBe("srv_other");
  expect(await writtenHost()).toBe("local");
});

test("a write refused as another host's rereads the hosts, and only a changed host discards drafts", async () => {
  const other = subspace({
    activeHostId: "srv_other",
    servers: [server("srv_other", "Other Box")],
  });
  function Draft() {
    const [draft, setDraft] = useState("clean");
    return createElement("input", {
      value: draft,
      onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    });
  }
  function Drawer() {
    useSubspaceHostSync();
    return null;
  }
  let pair!: ReturnType<typeof usePairSubspaceServer>["mutateAsync"];
  function Shell({ drawer }: { readonly drawer: boolean }) {
    useSubspaceHostSync();
    pair = usePairSubspaceServer().mutateAsync;
    return createElement(
      Fragment,
      null,
      drawer && createElement(Drawer),
      createElement(Draft, { key: useSubspaceHostEpoch() }),
    );
  }
  const shell = await open(createElement(Shell, { drawer: true }), subspace());
  const draft = () => shell.find("input").props.value;
  await shell.type({}, "unsaved-tab-a-value");
  expect(draft()).toBe("unsaved-tab-a-value");

  // A phone's drawer syncs too: closing it must not end the shell's own watch for a refusal.
  await shell.render(inCall(createElement(Shell, { drawer: false })));
  serve(other, { "POST /api/local/subspace/servers": { ...other, pairedServerId: "srv_other" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(conflict);
  await shell.act(async () => {
    await expect(api.send("PUT /api/local/settings", { body: {} })).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
    await soon(() => expect(draft()).toBe("clean"));
  });

  // Pairing the active host again leaves it active, and the page's drafts with it.
  await shell.type({}, "keep-same-host-draft");
  await shell.act(async () => {
    await pair({ code: "eidolon://pair?c=1", activate: true });
  });
  expect(draft()).toBe("keep-same-host-draft");
});

test("stale host-scoped mutation resolves after resetHostCacheAndRoute without writing cache or showing error toast", async () => {
  const client = new QueryClient();
  const answer = Promise.withResolvers<Response>();
  const fetch = vi.spyOn(globalThis, "fetch").mockReturnValue(answer.promise);
  const onSuccess = vi.fn();
  const hook = await mountHook(
    () =>
      useMutation({
        mutationFn: () =>
          api.call("PUT /api/local/personas/:id/prompt", {
            params: { id: "milky-green" },
            body: { text: "old-host-prompt" },
          }),
        onSuccess,
        onError: toastError,
      }),
    { client },
  );
  page = hook;
  await hook.act(async () => {
    const saving = expect(hook.current.mutateAsync()).rejects.toBeInstanceOf(
      api.StaleHostMutationError,
    );
    await soon(() => expect(fetch).toHaveBeenCalled());
    await resetHostCacheAndRoute(client, "/", vi.fn(), async () => {});
    answer.resolve(Response.json({ text: "old-host-prompt", source: "persona" }));
    await saving;
  });
  expect(onSuccess).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
});

test("stale host-scoped errors in send(), call(), and bytes() surface StaleHostMutationError after host switch", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const saveSettings = () => api.send("PUT /api/local/settings", { body: {} });
  const message = { params: { id: "chat-1" }, body: { text: "hi" } };
  const request = () => {
    const held = Promise.withResolvers<Response>();
    fetch.mockReturnValueOnce(held.promise);
    return held;
  };
  const answer = (status: number) => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const start = (controller: typeof body) => {
      body = controller;
    };
    const response = new Response(new ReadableStream({ start }), { status });
    fetch.mockResolvedValueOnce(response);
    return { body, reading: () => expect(response.bodyUsed).toBe(true) };
  };
  /** The host is switched while `write` waits, and then what it waits for comes. */
  async function switched(write: Promise<unknown>, waiting: () => void, comes: () => void) {
    const refused = expect(write).rejects.toBeInstanceOf(api.StaleHostMutationError);
    await soon(waiting);
    await resetHostCacheAndRoute(new QueryClient(), "/", vi.fn(), async () => {});
    comes();
    await refused;
  }
  const sent = () => expect(fetch).toHaveBeenCalled();

  const lost = request();
  await switched(saveSettings(), sent, () => lost.reject(new TypeError("network down")));

  const failed = answer(500);
  await switched(saveSettings(), failed.reading, () => {
    failed.body.enqueue(new TextEncoder().encode('{"error":{"code":"internal","message":"boom"}}'));
    failed.body.close();
  });

  const cut = answer(200);
  const save = api.call("PUT /api/local/personas/:id/prompt", {
    params: { id: "milky-green" },
    body: { text: "old-host" },
  });
  await switched(save, cut.reading, () => cut.body.close());

  const broken = answer(200);
  const spoken = api.bytes("POST /api/local/chats/:id/messages", message);
  await switched(spoken, broken.reading, () => broken.body.error(new Error("aborted mid-stream")));

  // Nobody will read this answer, so its stream is told to stop.
  const late = request();
  const cancel = vi.fn();
  await switched(api.send("POST /api/local/chats/:id/messages", message), sent, () =>
    late.resolve(new Response(new ReadableStream({ cancel }))),
  );
  expect(cancel).toHaveBeenCalledTimes(1);
});

test("ServersCard shows Check Permissions only when macOS reports local-network-blocked", () => {
  const app = desktopApp({
    permissions: async () => ({ background: false, items: [] }),
    requestPermission: async () => ({
      id: "local-network",
      status: "unknown",
      openedSettings: false,
    }),
    openPermissionSettings: async () => true,
    testLocalNetwork: async () => ({ ok: true, host: "10.0.1.5", port: 63427, testedAt: 1 }),
  });
  vi.stubGlobal("eidolonDesktop", app);
  const failing = (lastErrorCode: string) => {
    const servers = [
      server("srv-lan", "Studio LAN", { connectionState: "error", lastErrorCode, latencyMs: null }),
    ];
    return markup(inCall(createElement(ServersCard)), { client: cached(subspace({ servers })) });
  };
  expect(failing("subspace-unreachable")).not.toContain("Check Permissions");
  expect(failing("local-network-blocked")).toContain("Check Permissions");
});

test("useCreateShareOffer invalidates subspaceQuery on error so relayError surfaces promptly", async () => {
  call.mockRejectedValue(new Error("Relay unreachable"));
  const client = cached(subspace());
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const hook = await mountHook(useCreateShareOffer, { client });
  page = hook;
  await hook.act(async () => {
    await hook.current.mutateAsync({ mode: "relay" }).catch(() => {});
  });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["subspace"] });
  expect(failed).toHaveBeenCalledTimes(1);
});

test("ShareCard uses unified mode=auto pairing and Stop Sharing without mode picker", async () => {
  const off = subspace({ share: { ...SHARE, shareMode: "off" } });
  const on = subspace({
    share: { ...SHARE, listening: true, listeningPort: 45123, relayConnected: true },
    relayAuth: SIGNED_IN,
  });
  serve(off, { [OFFER]: { state: on } });
  const card = await open(createElement(ShareCard), off);
  expect(card.container.innerHTML).not.toContain("Sharing Mode");
  expect(card.container.innerHTML).not.toContain("Stop Sharing");
  await card.click("Generate Pairing Code");
  expect(writes()).toEqual([
    [OFFER, { body: { mode: "auto", address: "192.0.2.50", rotate: false } }],
  ]);
  expect(card.container.innerHTML).toContain("Subspace Relay fallback is active.");

  call.mockClear();
  await card.click("Stop Sharing");
  expect(writes()).toEqual([[SETTINGS, { body: { shareMode: "off" } }]]);
});

test("ServersCard shows live transport", () => {
  const relay = { url: "https://eidolon-relay.vrp.moe", relayHostId: "host_1234" };
  const servers = [
    server("srv-hybrid", "Workstation", { activeTransport: "relay", relay }),
    server("srv-offline-hybrid", "Dorm", {
      activeTransport: null,
      relay,
      connectionState: "connecting",
    }),
  ];
  const html = markup(inCall(createElement(ServersCard)), {
    client: cached(subspace({ servers })),
  });
  expect(html).toContain(">Relay<");
  expect(html).toContain("https://eidolon-relay.vrp.moe");
  expect(html).toContain("Direct · Relay");
});

test("ShareCard handles relay-only shareMode", async () => {
  const relayOnly = subspace({
    share: {
      ...SHARE,
      shareMode: "relay",
      directAddress: null,
      addresses: [],
      relayConnected: true,
    },
    relayAuth: SIGNED_IN,
  });
  serve(relayOnly, { [OFFER]: { state: relayOnly } });
  const card = await open(createElement(ShareCard), relayOnly);
  expect(card.container.innerHTML).toContain("Direct sharing is inactive in Relay-only mode.");
  expect(card.container.innerHTML).not.toContain("Starting direct listener");
  // A computer with no address to offer still pairs over Relay.
  await card.click("Generate Pairing Code");
  expect(writes()).toEqual([[OFFER, { body: { mode: "relay", rotate: false } }]]);

  // Naming an address saves it, but offers no pairing that would turn Direct sharing on.
  call.mockClear();
  await card.type(CUSTOM_HOST, "100.64.0.9");
  await card.click("Apply");
  expect(writes()).toEqual([[SETTINGS, { body: { directAddress: "100.64.0.9" } }]]);
});

test("ShareCard says that paired devices outlast turning sharing off", () => {
  const grant = {
    id: "g1",
    clientName: "Phone",
    mode: "direct",
    createdAt: 1,
    lastSeenAt: null,
  } as const;
  const off = subspace({ share: { ...SHARE, shareMode: "off", grants: [grant] } });
  expect(markup(createElement(ShareCard), { client: cached(off) })).toContain(
    "Already paired devices stay connected until you revoke them.",
  );
});
