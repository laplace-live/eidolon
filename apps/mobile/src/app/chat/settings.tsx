import {
  type ChatEvent,
  PERMISSION_LEVELS,
  type PermissionLevel,
  permissionsOf,
  summarize,
} from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, ScrollView, TextInput } from "react-native";
import { PERMISSION_HELP, PERMISSION_LABELS } from "@/features/chats/labels";
import {
  chatQuery,
  chatsQuery,
  useDeleteChat,
  useRenameChat,
  useSetPermissions,
} from "@/features/chats/queries";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { ChoiceItem, ListGroup, ListItem } from "~/components/ui/List";
import { Screen } from "~/components/ui/Screen";
import { LoadingState } from "~/components/ui/States";
import { useColors } from "~/hooks/useColors";
import { usePersonas } from "~/lib/personas";

const NO_EVENTS: readonly ChatEvent[] = [];

/** One chat's own name and what her tasks started in it may do unasked, and the way to delete it. */
export default function ChatSettings() {
  const { t } = useLingui();
  const router = useRouter();
  const colors = useColors();
  const personas = usePersonas();
  const { id } = useLocalSearchParams<{ id: string }>();
  const chat = useQuery(chatQuery(id));
  const chats = useQuery(chatsQuery);
  const events = chat.data?.events ?? NO_EVENTS;
  const header = chat.data?.header;
  const summary = useMemo(
    () => (header === undefined ? null : summarize(header, events)),
    [header, events],
  );
  const listed = chats.data?.find((entry) => entry.id === id);
  const participants = summary?.participants ?? listed?.participants ?? [];
  const title = summary?.title ?? listed?.title ?? "";
  // What is typed until it is saved; null shows the chat's own name.
  const [typed, setTyped] = useState<string | null>(null);
  const rename = useRenameChat(() => setTyped(null));
  const allow = useSetPermissions();
  // Back past the chat itself, which is gone.
  const remove = useDeleteChat(() => router.dismissTo("/chats"));
  const own = useMemo(() => permissionsOf(events), [events]);
  const level: PermissionLevel | undefined = allow.isPending
    ? allow.variables.permissions
    : (own ?? chat.data?.defaultPermissions);

  const saveName = () => {
    const next = typed?.trim() ?? "";
    if (next === "" || next === title) setTyped(null);
    else rename.mutate({ id, title: next });
  };

  if (chat.data === undefined) {
    return (
      <Screen title={t`Chat Settings`} grouped back>
        <LoadingState />
      </Screen>
    );
  }
  return (
    <Screen title={t`Chat Settings`} grouped back>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="pb-10"
        keyboardShouldPersistTaps="handled"
      >
        <ListGroup title={t`Name`}>
          <TextInput
            testID="chat-name"
            value={typed ?? title}
            onChangeText={setTyped}
            onBlur={saveName}
            onSubmitEditing={saveName}
            returnKeyType="done"
            maxLength={120}
            placeholderTextColor={colors.outline}
            className="bg-surface px-4 py-3.5 text-on-surface dark:bg-surface-container-high"
            style={{ fontSize: 17 }}
          />
        </ListGroup>

        <ListGroup title={t`Who's in It`}>
          {participants.map((persona) => (
            <ListItem
              key={persona}
              headline={personas.name(persona)}
              leading={<PersonaAvatar id={persona} size={36} />}
            />
          ))}
        </ListGroup>

        {level === undefined ? null : (
          <ListGroup title={t`Her Tasks in This Chat`} footer={t(PERMISSION_HELP[level])}>
            {PERMISSION_LEVELS.map((each) => (
              <ChoiceItem
                key={each}
                testID={`permissions-${each}`}
                headline={t(PERMISSION_LABELS[each])}
                selected={level === each}
                onSelect={() => {
                  if (each !== level) allow.mutate({ id, permissions: each });
                }}
              />
            ))}
          </ListGroup>
        )}

        <ListGroup>
          <ListItem
            testID="chat-delete"
            headline={t`Delete Chat`}
            leading="trash"
            destructive
            onPress={() =>
              Alert.alert(t`Delete Chat`, title, [
                { text: t`Cancel`, style: "cancel" },
                { text: t`Delete`, style: "destructive", onPress: () => remove.mutate(id) },
              ])
            }
          />
        </ListGroup>
      </ScrollView>
    </Screen>
  );
}
