import type { ViewProps } from "react-native";

export interface GlassProps extends ViewProps {
  /** Responds to touch as the system's glass controls do: it brightens and stretches under a finger. */
  interactive?: boolean;
  /** A color the glass takes on, such as a call's red. */
  tint?: string;
  /** The surface's size, place and corners. */
  style?: ViewProps["style"];
  /** How the content on the surface is laid out. */
  className?: string;
}
