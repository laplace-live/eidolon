import { expect, test } from "vitest";
import { DropdownMenuContent, DropdownMenuSubContent } from "./dropdown-menu";
import { PopoverContent } from "./popover";
import { TooltipContent } from "./tooltip";

test("popovers, tooltips and menus keep a margin from the window edge unless told otherwise", () => {
  for (const Content of [PopoverContent, TooltipContent, DropdownMenuContent]) {
    // Radix's part, inside its portal.
    const part = (props: { readonly collisionPadding?: number }) => Content(props).props.children;
    expect(part({}).props.collisionPadding).toBe(8);
    expect(part({ collisionPadding: 16 }).props.collisionPadding).toBe(16);
  }
  expect(DropdownMenuSubContent({}).props.collisionPadding).toBe(8);
  const wide = PopoverContent({ className: "w-80" }).props.children.props.className;
  expect(wide.split(" ")).toEqual(expect.arrayContaining(["max-w-[calc(100vw-1rem)]", "w-80"]));
});
