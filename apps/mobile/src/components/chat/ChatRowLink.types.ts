import type { ReactNode } from "react";

/** A chat list's row as a way into its chat, with what a long press offers. */
export interface ChatRowLinkProps {
  chat: string;
  title: string;
  onDelete(): void;
  children: ReactNode;
  testID?: string;
}
