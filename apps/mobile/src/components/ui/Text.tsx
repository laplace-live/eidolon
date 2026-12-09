import { Text as NativeText, type TextProps as NativeTextProps, Platform } from "react-native";

// iOS's text styles (Human Interface Guidelines, Large) beside Material 3's type scale: each
// platform reads at its own sizes.
const IOS = {
  largeTitle: "text-[34px] leading-[41px] font-bold",
  title: "text-[22px] leading-[28px] font-bold",
  headline: "text-[17px] leading-[22px] font-semibold",
  body: "text-[17px] leading-[22px]",
  callout: "text-[16px] leading-[21px]",
  subhead: "text-[15px] leading-[20px]",
  footnote: "text-[13px] leading-[18px]",
  caption: "text-[12px] leading-[16px]",
} as const;

const ANDROID = {
  largeTitle: "text-[32px] leading-[40px]",
  title: "text-[22px] leading-[28px]",
  headline: "text-[16px] leading-[24px] font-medium tracking-[0.15px]",
  body: "text-[16px] leading-[24px] tracking-[0.5px]",
  callout: "text-[16px] leading-[24px] tracking-[0.15px]",
  subhead: "text-[14px] leading-[20px] tracking-[0.25px]",
  footnote: "text-[12px] leading-[16px] tracking-[0.4px]",
  caption: "text-[11px] leading-[16px] font-medium tracking-[0.5px]",
} as const;

export type TextVariant = keyof typeof IOS;

const SCALE = Platform.OS === "ios" ? IOS : ANDROID;

export interface TextProps extends NativeTextProps {
  /** Defaults to `body`. */
  variant?: TextVariant;
  /** `muted` is the secondary text color. */
  tone?: "default" | "muted" | "primary" | "error";
  className?: string;
}

const TONE = {
  default: "text-on-surface",
  muted: "text-on-surface-variant",
  primary: "text-primary",
  error: "text-error",
} as const;

export function Text({ variant = "body", tone = "default", className = "", ...rest }: TextProps) {
  return <NativeText {...rest} className={`${SCALE[variant]} ${TONE[tone]} ${className}`} />;
}
