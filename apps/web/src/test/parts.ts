// Dialogs, menus and select lists open in a portal, which the server renderer leaves out and Radix
// never fills in fake-dom.ts. For the test that calls one of these, their parts show where they stand.
import { createContext, createElement, type ReactNode, useContext } from "react";
import { vi } from "vitest";
import * as alertDialog from "@/components/ui/alert-dialog";
import * as dialog from "@/components/ui/dialog";
import * as menu from "@/components/ui/dropdown-menu";
import * as select from "@/components/ui/select";

type Part = (
  props: Readonly<Record<string, unknown>> & { readonly children?: ReactNode },
) => ReactNode;

const box: Part = ({ children }) => createElement("div", null, children);
const button: Part = ({ onClick, disabled, children }) =>
  createElement("button", { type: "button", onClick, disabled }, children);
const nothing: Part = () => null;

function show(module: object, parts: Readonly<Record<string, Part>>): void {
  for (const name of Object.keys(module)) {
    vi.spyOn(module as Record<string, Part>, name).mockImplementation(parts[name] ?? box);
  }
}

const whileOpen: Part = ({ open, children }) =>
  open ? createElement("div", { role: "dialog" }, children) : null;

export function showDialogs(): void {
  show(dialog, { Dialog: whileOpen });
  show(alertDialog, {
    AlertDialog: whileOpen,
    AlertDialogAction: button,
    AlertDialogCancel: button,
  });
}

const Closing = createContext<unknown>(undefined);

/** Each menu, open or not. Choosing an item closes its menu, as Radix does. */
export function showMenus(): void {
  const item: Part = ({ onSelect, disabled, children }) => {
    const onCloseAutoFocus = useContext(Closing);
    const onClick = () => {
      for (const run of [onSelect, onCloseAutoFocus]) {
        if (typeof run === "function") run({ preventDefault() {} });
      }
    };
    return createElement(
      "button",
      { type: "button", role: "menuitem", disabled, onClick },
      children,
    );
  };
  show(menu, {
    DropdownMenuContent: ({ onCloseAutoFocus, children }) =>
      createElement(Closing.Provider, { value: onCloseAutoFocus }, children),
    DropdownMenuItem: item,
    DropdownMenuSeparator: nothing,
  });
}

const Choosing = createContext<unknown>(undefined);

/** Each select's options, open or not, as buttons with their value. */
export function showSelects(): void {
  const option: Part = ({ value, disabled, children }) => {
    const onValueChange = useContext(Choosing);
    const onClick = () => {
      if (typeof onValueChange === "function") onValueChange(value);
    };
    return createElement(
      "button",
      { type: "button", role: "option", value, disabled, onClick },
      children,
    );
  };
  show(select, {
    Select: ({ onValueChange, children }) =>
      createElement(Choosing.Provider, { value: onValueChange }, children),
    SelectItem: option,
    SelectValue: nothing,
  });
}
