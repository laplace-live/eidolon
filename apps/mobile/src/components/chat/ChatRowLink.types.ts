import type { ReactNode } from "react";

/** A chat list's row as a way into its chat, with what a long press offers. */
export interface ChatRowLinkProps {
  chat: string;
  title: string;
  onDelete(): void;
  children: ReactNode;
  testID?: string;
}

/** The share of the screen's height a chat's long-press preview takes, on iOS. */
export const CHAT_PREVIEW_SHARE = 0.6;
