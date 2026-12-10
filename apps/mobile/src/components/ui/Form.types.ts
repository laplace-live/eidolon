import type { ReactElement } from "react";
import type { IconName } from "~/const/icons";

interface RowBase {
  /** Tells apart rows whose labels can match, such as two computers of one name; else the label. */
  key?: string;
  label: string;
  icon?: IconName;
  /** The color of the icon's tile on iOS, as the system's Settings gives each row its own. */
  tint?: string;
  /** Drawn before the label in the icon's place, such as her picture. */
  leading?: ReactElement;
  testID?: string;
}

export type FormRow =
  /** Opens a page or does something; `value` shows beside it. */
  | (RowBase & {
      kind: "link";
      note?: string;
      value?: string;
      /** Deletes something of the owner's: drawn in red, with no disclosure mark. */
      destructive?: boolean;
      /** Does something here rather than opening a page: no disclosure mark. */
      action?: boolean;
      onPress(): void;
    })
  | (RowBase & {
      kind: "switch";
      note?: string;
      value: boolean;
      disabled?: boolean;
      onChange(next: boolean): void;
    })
  | (RowBase & { kind: "value"; value: string })
  /** A line of text the owner can change; `onSubmit` gets it once they are done typing. */
  | (RowBase & { kind: "text"; value: string; maxLength?: number; onSubmit(text: string): void })
  /** One of several that can each be picked: a mark shows at its end while it is. */
  | (RowBase & { kind: "check"; note?: string; checked: boolean; onPress(): void })
  /** One of a few: a menu on iOS (its choices as rows when `inline`), a list of choices on Android. */
  | (RowBase & {
      kind: "picker";
      inline?: boolean;
      options: readonly { readonly value: string; readonly label: string }[];
      selected: string;
      onSelect(value: string): void;
    });

export interface FormSection {
  key: string;
  title?: string;
  footer?: string;
  rows: readonly FormRow[];
}

/** A page of settings as data: each platform draws it with its own form. */
export interface FormProps {
  sections: readonly FormSection[];
  /**
   * The page's large title, for a page the form is all of: the form then draws the bar itself,
   * and the page gives its `Screen` no title of its own on iOS.
   */
  title?: string;
  /** The form stands in a form sheet: iOS drops the list's own ground for the sheet's glass. */
  sheet?: boolean;
}
