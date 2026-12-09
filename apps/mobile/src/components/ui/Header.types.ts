import type { ReactNode } from "react";
import type { IconName } from "~/const/icons";

/** One thing a bar's button, or a line of its menu, does. */
export interface HeaderAction {
  icon: IconName;
  /** Its name: what a menu shows, a screen reader says, and a test taps by. */
  label: string;
  onPress(): void;
  disabled?: boolean;
  /** Deletes something of the owner's: the system draws it in red. */
  destructive?: boolean;
}

/** A button at the bar's end; with `menu` it opens that menu instead of acting. */
export interface HeaderItem extends Omit<HeaderAction, "onPress" | "destructive"> {
  onPress?(): void;
  menu?: readonly HeaderAction[];
  /** The page's main action, such as a sheet's Done: iOS 26 fills it with the tint. */
  prominent?: boolean;
}

export interface HeaderProps {
  title?: string;
  /** Drawn in the title's place, such as her picture beside her name. */
  titleView?: ReactNode;
  /** iOS's large title, which shrinks into the bar as the content scrolls. */
  large?: boolean;
  /** Shows the back button; a function replaces going back. Defaults to whether there is a page to go back to. */
  back?: boolean | (() => void);
  /** A sheet's way out, shown as a close button at the bar's start on iOS. */
  dismiss?: () => void;
  /** The page is a form sheet: iOS paints no page color, and the sheet's own glass shows. */
  sheet?: boolean;
  /** The bar's buttons: the system's own bar items and menus on iOS, Compose's on Android. */
  items?: readonly HeaderItem[];
  /** A search field in the bar, which filters the page as it is typed in. */
  search?: { placeholder: string; onChangeText(text: string): void };
  /** A page of grouped lists, whose bar sits on the grouped page color. */
  grouped?: boolean;
}
