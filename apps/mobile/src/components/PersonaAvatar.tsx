import type { ParticipantId } from "@eidolon/chat";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { View } from "react-native";
import { bytes } from "@/lib/api";
import { Text } from "~/components/ui/Text";
import { cachedFile } from "~/lib/files";
import { usePersonas } from "~/lib/personas";
import { activeHostId } from "~/lib/subspace/hosts";

/** Her picture, or the first letter of her name where she has none. */
export function PersonaAvatar({ id, size = 40 }: { id: ParticipantId; size?: number }) {
  const personas = usePersonas();
  const persona = personas.get(id);
  const picture = useQuery({
    queryKey: ["avatar", activeHostId(), id],
    queryFn: () =>
      cachedFile(
        "avatars",
        id,
        () => bytes("GET /api/local/personas/:id/avatar", { params: { id } }),
        true,
      ),
    enabled: persona?.avatar === true,
    staleTime: 10 * 60_000,
  });
  const radius = size / 2;
  if (picture.data) {
    return (
      <Image
        source={{ uri: picture.data }}
        style={{ width: size, height: size, borderRadius: radius }}
        contentFit="cover"
        accessibilityIgnoresInvertColors
      />
    );
  }
  return (
    <View
      className="items-center justify-center bg-primary-container"
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <Text
        className="font-semibold text-on-primary-container"
        style={{ fontSize: size * 0.42, lineHeight: size * 0.56 }}
      >
        {[...personas.name(id)][0]?.toUpperCase() ?? "?"}
      </Text>
    </View>
  );
}

/** A chat's picture: hers, or the first two of a group's, overlapping. */
export function ChatAvatar({
  participants,
  size = 48,
}: {
  participants: readonly string[];
  size?: number;
}) {
  const [first, second] = participants;
  if (first === undefined) return <View style={{ width: size, height: size }} />;
  if (second === undefined) return <PersonaAvatar id={first} size={size} />;
  const small = Math.round(size * 0.66);
  return (
    <View style={{ width: size, height: size }}>
      <View className="absolute top-0 left-0">
        <PersonaAvatar id={first} size={small} />
      </View>
      <View className="absolute right-0 bottom-0 rounded-full border-2 border-surface">
        <PersonaAvatar id={second} size={small} />
      </View>
    </View>
  );
}
