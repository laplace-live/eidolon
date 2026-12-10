import { Text } from "@expo/ui/jetpack-compose";
import { ICONS, type IconName } from "~/const/icons";
import { ICON_FONT } from "./Icon";

/**
 * A Material Symbol drawn by Compose, for inside a Compose button: with no `color` it takes the
 * button's content color, its disabled and checked ones included. The font draws a symbol's name
 * as one ligature, so the button around it needs a content description for a screen reader to say.
 */
export function Glyph({
  name,
  size = 24,
  color,
}: {
  name: IconName;
  size?: number;
  color?: string;
}) {
  return (
    <Text
      color={color}
      softWrap={false}
      style={{ fontFamily: ICON_FONT.name, fontSize: size, lineHeight: size }}
    >
      {ICONS[name].android}
    </Text>
  );
}
