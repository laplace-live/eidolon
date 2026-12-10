import type { ParticipantId } from "@eidolon/chat";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { View } from "react-native";
import { bytes } from "@/lib/api";
import { Text } from "~/components/ui/Text";
import { versionedFile } from "~/lib/files";
import { usePersonas } from "~/lib/personas";
import { activeHostId } from "~/lib/subspace/hosts";

/**
 * A persona without a picture gets a color of her own, the same wherever she shows: a hue from her
 * id, as two stops dark enough for the white letter over them.
 */
function tint(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  // White over the middle is 3.3:1 or more at every hue; 62% and 46% gave yellow 1.8:1.
  return `linear-gradient(135deg, hsl(${hash} 62% 40%), hsl(${(hash + 32) % 360} 68% 32%))`;
}

/** Her picture, or the first letter of her name where she has none. */
export function PersonaAvatar({ id, size = 40 }: { id: ParticipantId; size?: number }) {
  const personas = usePersonas();
  const persona = personas.get(id);
  const picture = useQuery({
    queryKey: ["avatar", activeHostId(), id],
    queryFn: () =>
      versionedFile("avatars", id, () =>
        bytes("GET /api/local/personas/:id/avatar", { params: { id } }),
      ),
    enabled: persona?.avatar === true,
    staleTime: 10 * 60_000,
  });
  const radius = size / 2;
  // A disabled query keeps its last picture: one taken away on the computer must go here too.
  if (persona?.avatar === true && picture.data) {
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
      className="items-center justify-center"
      style={{ width: size, height: size, borderRadius: radius, backgroundImage: tint(id) }}
    >
      <Text
        tone="none"
        className="font-semibold text-white"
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
