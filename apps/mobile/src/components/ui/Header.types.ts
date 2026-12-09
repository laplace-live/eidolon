import type { ReactNode } from "react";

export interface HeaderProps {
  title?: string;
  /** iOS's large title, which shrinks into the bar as the content scrolls. */
  large?: boolean;
  /** Shows the back button; a function replaces going back. Defaults to whether there is a page to go back to. */
  back?: boolean | (() => void);
  /** Icon buttons at the bar's end. */
  actions?: ReactNode;
  /** A page of grouped lists, whose bar sits on the grouped page color. */
  grouped?: boolean;
}
