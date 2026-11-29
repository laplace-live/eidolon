// Developer Mode: off until this browser keeps it on, and every view holding it renders again as it
// switches, here or in another tab. Mounted on the fake DOM, with localStorage stubbed.
import { createElement, Fragment } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type MountedRoot, mountFakeDom } from "@/test/fake-dom";
import { developerMode, setDeveloperMode, useDeveloperMode } from "./developer-mode";

const KEY = "eidolon.developerMode";

let store: Map<string, string>;
let mounted: MountedRoot | null = null;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  setDeveloperMode(false);
  vi.unstubAllGlobals();
});

/** A view that shows the choice, as a chat's or a call's transcript does. */
function View({ name }: { readonly name: string }) {
  return createElement("span", null, `${name}:${useDeveloperMode() ? "on" : "off"} `);
}

const views = () =>
  createElement(
    Fragment,
    null,
    createElement(View, { name: "chat" }),
    createElement(View, { name: "call" }),
  );

const shown = () => mounted?.container.textContent;

test("is off until switched on, and this browser keeps the choice", () => {
  expect(developerMode()).toBe(false);
  setDeveloperMode(true);
  expect(developerMode()).toBe(true);
  expect(store.get(KEY)).toBe("on");
  setDeveloperMode(false);
  expect(developerMode()).toBe(false);
  expect(store.has(KEY)).toBe(false);
});

test("still switches in this tab when the browser refuses its storage", () => {
  const refused = () => {
    throw new Error("The operation is insecure.");
  };
  vi.stubGlobal("localStorage", { getItem: refused, setItem: refused, removeItem: refused });
  setDeveloperMode(true);
  expect(developerMode()).toBe(true);
});

test("a switch the storage refused to keep holds when a view opens again", async () => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  });
  setDeveloperMode(true);
  mounted = await mountFakeDom(views());
  expect(shown()).toBe("chat:on call:on ");
});

test("every open view renders again as it switches", async () => {
  mounted = await mountFakeDom(views());
  expect(shown()).toBe("chat:off call:off ");
  await mounted.act(() => setDeveloperMode(true));
  expect(shown()).toBe("chat:on call:on ");
  await mounted.act(() => setDeveloperMode(false));
  expect(shown()).toBe("chat:off call:off ");
});

test("another tab's switch reaches every open view", async () => {
  mounted = await mountFakeDom(null);
  // The fake window drops listeners: this one hears the storage events another tab's change sends.
  const tabs = new EventTarget();
  Object.assign(window, {
    addEventListener: tabs.addEventListener.bind(tabs),
    removeEventListener: tabs.removeEventListener.bind(tabs),
  });
  await mounted.render(views());
  const changed = (key: string | null, newValue: string | null) =>
    mounted?.act(() => {
      tabs.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
    });
  await changed(KEY, "on");
  expect(shown()).toBe("chat:on call:on ");
  await changed("eidolon.theme", "dark");
  expect(shown()).toBe("chat:on call:on ");
  // The site's storage cleared.
  await changed(null, null);
  expect(shown()).toBe("chat:off call:off ");
});

test("a view opening after another tab switched it, while none here listened, reads it again", async () => {
  expect(developerMode()).toBe(false);
  store.set(KEY, "on");
  mounted = await mountFakeDom(views());
  expect(shown()).toBe("chat:on call:on ");
});
