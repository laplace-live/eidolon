import { afterEach, describe, expect, test, vi } from "vitest";
import { reloadInSafeMode, safeMode, takeSafeMode } from "./safe-mode";

afterEach(() => {
  vi.unstubAllGlobals();
  // Off again, for the files after this one in its process.
  takeSafeMode({ pathname: "/", search: "", hash: "" }, history(), null);
});

function memory(): Pick<Storage, "getItem" | "setItem"> & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

function history() {
  const replaced: string[] = [];
  return {
    replaced,
    state: { at: 1 },
    replaceState: (_: unknown, __: string, url?: string | URL | null) => {
      replaced.push(String(url));
    },
  };
}

describe("takeSafeMode", () => {
  test("takes ?safe out of the address and keeps safe mode for the tab", () => {
    const storage = memory();
    const past = history();
    expect(
      takeSafeMode({ pathname: "/chats/1", search: "?safe&x=1", hash: "#m" }, past, storage),
    ).toBe(true);
    expect(past.replaced).toEqual(["/chats/1?x=1#m"]);
    expect(safeMode()).toBe(true);
    // A reload of the tab: no ?safe, still safe.
    expect(takeSafeMode({ pathname: "/", search: "", hash: "" }, history(), storage)).toBe(true);
  });

  test("leaves an address without ?safe as it is", () => {
    const past = history();
    expect(takeSafeMode({ pathname: "/", search: "?x=1", hash: "" }, past, memory())).toBe(false);
    expect(past.replaced).toEqual([]);
    expect(safeMode()).toBe(false);
  });

  test("still runs this load safe when storage is off", () => {
    const refusing = {
      getItem: () => {
        throw new Error("off");
      },
      setItem: () => {
        throw new Error("off");
      },
    };
    expect(takeSafeMode({ pathname: "/", search: "?safe=1", hash: "" }, history(), refusing)).toBe(
      true,
    );
    expect(takeSafeMode({ pathname: "/", search: "", hash: "" }, history(), refusing)).toBe(false);
    expect(takeSafeMode({ pathname: "/", search: "?safe", hash: "" }, history(), null)).toBe(true);
  });
});

test("reloadInSafeMode loads this page with ?safe in place of this entry", () => {
  const location = {
    href: "http://127.0.0.1:5173/chats/1?x=1#m",
    assign: vi.fn(),
    replace: vi.fn(),
  };
  vi.stubGlobal("window", { location });
  reloadInSafeMode();
  expect(location.replace).toHaveBeenCalledWith("http://127.0.0.1:5173/chats/1?x=1&safe=#m");
  expect(location.assign).not.toHaveBeenCalled();
});
