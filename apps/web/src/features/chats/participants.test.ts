import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { avatarChanged, avatarSrc, avatarVersion } from "@/components/avatar/version";
import { ChatAvatar, groupAvatarRows } from "./participants";
import type { ChatPersona } from "./persona";

function persona(id: string, fields: Partial<ChatPersona> = {}): ChatPersona {
  return {
    id,
    name: `Persona ${id}`,
    shortName: id.toUpperCase(),
    avatar: true,
    appearance: { model: null },
    ...fields,
  };
}

describe("groupAvatarRows", () => {
  test("partitions 0 through 9+ items into WeChat-style centered rows", () => {
    const shapes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11].map((count) => {
      const items = Array.from({ length: count }, (_, i) => i + 1);
      return groupAvatarRows(items).map((row) => row.length);
    });
    expect(shapes).toEqual([
      [],
      [1],
      [2],
      [1, 2],
      [2, 2],
      [2, 3],
      [3, 3],
      [1, 3, 3],
      [2, 3, 3],
      [3, 3, 3],
      [3, 3, 3],
    ]);
    const capped = groupAvatarRows([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(capped.flat()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe("ChatAvatar", () => {
  const rendered = (...personas: ChatPersona[]) =>
    renderToStaticMarkup(createElement(ChatAvatar, { personas }));
  /** Each tile's class names. */
  const tiles = (html: string) =>
    [...html.matchAll(/data-slot="group-avatar-tile" class="([^"]*)"/g)].map((match) => match[1]);
  const picture = (id: string) => `src="${avatarSrc(id, avatarVersion(id))}"`;

  test("is nothing without a persona, and her own avatar for one", () => {
    expect(rendered()).toBe("");
    const single = rendered(persona("milky"));
    expect(single).toContain('data-slot="avatar"');
    expect(single).not.toContain('data-slot="group-avatar"');
  });

  test("a group's is a tile each: her picture, or the first character of her name", () => {
    const html = rendered(
      persona("a"),
      persona("b", { avatar: false, shortName: "奶绿" }),
      persona("c", { avatar: false, shortName: " Rin " }),
      persona("d"),
    );
    expect(html).toContain('data-slot="group-avatar"');
    expect(html).not.toContain('data-slot="avatar"');
    expect(tiles(html)).toHaveLength(4);
    expect(html).toContain(picture("a"));
    expect(html).toContain(picture("d"));
    expect(html).toContain(">奶<");
    expect(html).toContain(">R<");
  });

  test("a group's tiles are smaller from three a row on, nine at most, and follow a changed picture", () => {
    const group = Array.from({ length: 10 }, (_, i) => persona(`q${i + 1}`));
    const [large] = tiles(rendered(...group.slice(0, 4)));
    const [small] = tiles(rendered(...group.slice(0, 5)));
    expect(small).toContain("size-[calc(28px/3)]");
    expect(large).not.toBe(small);
    const html = rendered(...group);
    expect(tiles(html)).toEqual(Array.from({ length: 9 }, () => small));
    expect(html).toContain(picture("q9"));
    expect(html).not.toContain(picture("q10"));
    avatarChanged("q1");
    expect(html).not.toContain(picture("q1"));
    expect(rendered(...group)).toContain(picture("q1"));
  });
});
