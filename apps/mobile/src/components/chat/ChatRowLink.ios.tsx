import { useLingui } from "@lingui/react/macro";
import { Link, useRouter } from "expo-router";
import { Pressable, useWindowDimensions } from "react-native";
import { ICONS } from "~/const/icons";
import { CHAT_PREVIEW_SHARE, type ChatRowLinkProps } from "./ChatRowLink.types";

/**
 * The row as a link the system knows: a long press lifts it into a preview of the chat itself,
 * with the menu under it, as Messages does.
 */
export function ChatRowLink({ chat, onDelete, children, testID }: ChatRowLinkProps) {
  const { t } = useLingui();
  const router = useRouter();
  const { height } = useWindowDimensions();
  return (
    <Link href={{ pathname: "/chat/[id]", params: { id: chat } }} asChild>
      <Link.Trigger>
        <Pressable testID={testID} accessibilityRole="button">
          {children}
        </Pressable>
      </Link.Trigger>
      <Link.Preview style={{ height: Math.round(height * CHAT_PREVIEW_SHARE) }} />
      <Link.Menu>
        <Link.MenuAction
          icon={ICONS.settings.ios}
          onPress={() => router.push({ pathname: "/chat/settings", params: { id: chat } })}
        >
          {t`Chat Settings`}
        </Link.MenuAction>
        <Link.MenuAction icon={ICONS.trash.ios} destructive onPress={onDelete}>
          {t`Delete Chat`}
        </Link.MenuAction>
      </Link.Menu>
    </Link>
  );
}
