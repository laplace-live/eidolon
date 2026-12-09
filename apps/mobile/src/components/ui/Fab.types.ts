import type { IconName } from "~/const/icons";

/** A page's main action, floating over its bottom end on Android. */
export interface FabProps {
  icon: IconName;
  label: string;
  onPress(): void;
  /** Shows the label beside the icon; turn it off once the page has scrolled. Defaults to on. */
  extended?: boolean;
  testID?: string;
}
