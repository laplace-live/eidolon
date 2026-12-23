import { expect, test } from "vitest";
import { avatarChanged, avatarSrc, avatarsResetForHost, avatarVersion } from "./version";

/** Where the page loads `id`'s picture from now. */
const shown = (id: string) => avatarSrc(id, avatarVersion(id));

test("a changed picture gets a URL the page hasn't loaded, for that persona only", () => {
  const first = shown("milky-green");
  const other = shown("someone-else");
  avatarChanged("milky-green");
  const second = shown("milky-green");
  expect(second).toStartWith("/api/local/personas/milky-green/avatar?v=");
  avatarChanged("milky-green");
  expect(new Set([first, second, shown("milky-green")]).size).toBe(3);
  expect(shown("someone-else")).toBe(other);
});

test("switching Subspace hosts bumps every persona avatar version away from stale image cache", () => {
  const loaded = [shown("someone-else")];
  const changes = [avatarsResetForHost, () => avatarChanged("someone-else"), avatarsResetForHost];
  for (const change of changes) {
    change();
    expect(loaded).not.toContain(shown("someone-else"));
    loaded.push(shown("someone-else"));
  }
});

test("the id is one encoded path segment", () => {
  expect(avatarSrc("a/b", 0)).toBe("/api/local/personas/a%2Fb/avatar");
});
