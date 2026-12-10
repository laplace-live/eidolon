import type { Attachment } from "@eidolon/chat";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { View } from "react-native";
import { bytes } from "@/lib/api";
import { Icon } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { useColors } from "~/hooks/useColors";
import { cachedFile } from "~/lib/files";
import { activeHostId } from "~/lib/subspace/hosts";

/** A chat file's local URI, fetched from the host once: its name is its content's hash. */
export function useChatFile(chat: string, name: string) {
  return useQuery({
    queryKey: ["chat-file", activeHostId(), name],
    queryFn: () =>
      cachedFile("chat-files", name, () =>
        bytes("GET /api/local/chats/:id/files/:name", { params: { id: chat, name } }),
      ),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

function Photo({
  chat,
  file,
  size,
  onOpen,
}: {
  chat: string;
  file: Attachment;
  size: number;
  onOpen(uri: string): void;
}) {
  const colors = useColors();
  const picture = useChatFile(chat, file.name);
  return (
    <Touchable
      // One that failed asks the computer again when tapped.
      disabled={!picture.data && !picture.isError}
      onPress={() => (picture.data ? onOpen(picture.data) : void picture.refetch())}
      className="items-center justify-center overflow-hidden rounded-2xl bg-surface-container-high"
      style={{ width: size, height: size }}
    >
      {picture.data ? (
        <Image
          source={{ uri: picture.data }}
          style={{ width: size, height: size }}
          contentFit="cover"
          transition={150}
        />
      ) : picture.isError && !picture.isFetching ? (
        <Icon name="error" size={24} color={colors.onSurfaceVariant} />
      ) : (
        <Spinner size="small" />
      )}
    </Touchable>
  );
}

/** A message's photos, one large or several in a row that wraps. */
export function Photos({
  chat,
  files,
  onOpen,
}: {
  chat: string;
  files: readonly Attachment[];
  onOpen(uri: string): void;
}) {
  if (files.length === 0) return null;
  const size = files.length === 1 ? 220 : 120;
  return (
    <View className="flex-row flex-wrap gap-1.5">
      {files.map((file) => (
        <Photo key={file.name} chat={chat} file={file} size={size} onOpen={onOpen} />
      ))}
    </View>
  );
}

/** A text file sent with a line, by its name. */
export function FileChip({ file }: { file: Attachment }) {
  const colors = useColors();
  const name = file.kind === "file" ? (file.filename ?? file.name) : file.name;
  return (
    <View className="flex-row items-center gap-2 self-end rounded-xl bg-surface-container-high px-3 py-2">
      <Icon name="file" size={16} color={colors.onSurfaceVariant} />
      <Text variant="subhead" numberOfLines={1} className="max-w-56">
        {name}
      </Text>
    </View>
  );
}
