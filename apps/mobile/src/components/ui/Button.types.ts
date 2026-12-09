import type { IconName } from "~/const/icons";

export type ButtonVariant = "filled" | "tonal" | "outlined" | "text" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  /** Defaults to `filled`. */
  variant?: ButtonVariant;
  /** Defaults to `md`. */
  size?: ButtonSize;
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  /** Stretches to the parent's width; otherwise the button aligns itself to the start. */
  block?: boolean;
  testID?: string;
}

export type IconButtonVariant = "standard" | "filled" | "tonal" | "danger";

export interface IconButtonProps {
  icon: IconName;
  /** What a screen reader says. */
  label: string;
  onPress?: () => void;
  variant?: IconButtonVariant;
  size?: number;
  iconSize?: number;
  /** Icon color of a `standard` button. */
  color?: string;
  disabled?: boolean;
  testID?: string;
}
