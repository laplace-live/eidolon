import { Box, Host } from "@expo/ui/jetpack-compose";
import { size as sizeModifier } from "@expo/ui/jetpack-compose/modifiers";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { View } from "react-native";
import { Menu } from "~/components/ui/Menu";
import { Touchable } from "~/components/ui/Touchable";
import { useColorScheme } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import type { ChatRowLinkProps } from "./ChatRowLink.types";

/** The row opens its chat; a long press opens Material's menu where the finger is. */
export function ChatRowLink({ chat, onDelete, children, testID }: ChatRowLinkProps) {
  const { t } = useLingui();
  const router = useRouter();
  const scheme = useColorScheme();
  const row = useRef<ComponentRef<typeof View>>(null);
  // Where in the row the long press landed, while its menu is open.
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <View ref={row} collapsable={false}>
      <Touchable
        testID={testID}
        accessibilityRole="button"
        onPress={() => router.push({ pathname: "/chat/[id]", params: { id: chat } })}
        onLongPress={(event) => {
          const { pageX, pageY } = event.nativeEvent;
          haptics.tap();
          row.current?.measureInWindow((x, y) => setAt({ x: pageX - x, y: pageY - y }));
        }}
      >
        {children}
      </Touchable>
      {at ? (
        <View pointerEvents="box-none" style={{ position: "absolute", left: at.x, top: at.y }}>
          <Host matchContents colorScheme={scheme}>
            <Box modifiers={[sizeModifier(1, 1)]}>
              <Menu
                open
                onClose={() => setAt(null)}
                actions={[
                  {
                    icon: "settings",
                    label: t`Chat Settings`,
                    onPress: () =>
                      router.push({ pathname: "/chat/settings", params: { id: chat } }),
                  },
                  { icon: "trash", label: t`Delete Chat`, destructive: true, onPress: onDelete },
                ]}
              />
            </Box>
          </Host>
        </View>
      ) : null}
    </View>
  );
}
