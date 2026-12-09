import type { IconName } from "~/const/icons";

/** One of a call's buttons: a round control over a dark screen or her avatar, named under it. */
export interface CallControlProps {
  icon: IconName;
  label: string;
  /** On, as Mute is while muted: drawn filled. */
  active?: boolean;
  /** Ends the call: red. */
  danger?: boolean;
  onPress(): void;
  testID: string;
}

/** The control's diameter. */
export const CONTROL = 60;
