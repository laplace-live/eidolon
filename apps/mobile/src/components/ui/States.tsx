import { View } from "react-native";
import { useColors } from "~/hooks/useColors";
import { Icon, type IconName } from "./Icon";
import { Spinner } from "./Spinner";
import { Text } from "./Text";

/** An icon on a tonal circle over a title and an optional line, centered in its region. */
export function EmptyState({
  title,
  body,
  icon,
}: {
  title: string;
  body?: string;
  icon: IconName;
}) {
  const colors = useColors();
  return (
    <View className="items-center gap-2 px-8 py-12">
      <View className="mb-2 size-16 items-center justify-center rounded-full bg-surface-container-highest">
        <Icon name={icon} size={30} color={colors.onSurfaceVariant} />
      </View>
      <Text variant="headline" className="text-center">
        {title}
      </Text>
      {body ? (
        <Text variant="subhead" tone="muted" className="text-center">
          {body}
        </Text>
      ) : null}
    </View>
  );
}

export function LoadingState() {
  return (
    <View className="flex-1 items-center justify-center py-12">
      <Spinner />
    </View>
  );
}
