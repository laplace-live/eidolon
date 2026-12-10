import { Platform, Pressable, type PressableProps } from "react-native";
import { alpha } from "~/const/colors";
import { useColors } from "~/hooks/useColors";

export interface TouchableProps extends PressableProps {
  className?: string;
}

/** A pressable: Android's ripple at Material's pressed opacity, iOS's dim. */
export function Touchable({ className = "", style, ...rest }: TouchableProps) {
  const colors = useColors();
  if (Platform.OS === "android") {
    return (
      <Pressable
        {...rest}
        style={style}
        android_ripple={{ color: alpha(colors.onSurface, 0.1), foreground: true }}
        className={`overflow-hidden ${className}`}
      />
    );
  }
  return (
    <Pressable
      {...rest}
      className={className}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        state.pressed && !rest.disabled ? { opacity: 0.55 } : null,
      ]}
    />
  );
}
