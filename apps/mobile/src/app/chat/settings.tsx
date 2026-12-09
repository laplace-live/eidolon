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
import { useMemo } from "react";
import { PERMISSION_HELP, PERMISSION_LABELS } from "@/features/chats/labels";
import {
  chatQuery,
  chatsQuery,
  useDeleteChat,
  useRenameChat,
  useSetPermissions,
} from "@/features/chats/queries";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Form, type FormSection } from "~/components/ui/Form";
import { Screen } from "~/components/ui/Screen";
import { LoadingState } from "~/components/ui/States";
import { confirm } from "~/lib/confirm";
import { usePersonas } from "~/lib/personas";

const NO_EVENTS: readonly ChatEvent[] = [];

/** One chat's own name and what her tasks started in it may do unasked, and the way to delete it. */
export default function ChatSettings() {
  const { t } = useLingui();
  const router = useRouter();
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
  const rename = useRenameChat(() => {});
  const allow = useSetPermissions();
  // Back past the chat itself, which is gone.
  const remove = useDeleteChat(() => router.dismissTo("/chats"));
  const own = useMemo(() => permissionsOf(events), [events]);
  const level: PermissionLevel | undefined = allow.isPending
    ? allow.variables.permissions
    : (own ?? chat.data?.defaultPermissions);

  if (chat.data === undefined) {
    return (
      <Screen title={t`Chat Settings`} grouped back>
        <LoadingState />
      </Screen>
    );
  }
  const sections: FormSection[] = [
    {
      key: "name",
      title: t`Name`,
      rows: [
        {
          kind: "text",
          testID: "chat-name",
          label: t`Name`,
          value: title,
          maxLength: 120,
          onSubmit: (typed) => {
            const next = typed.trim();
            if (next !== "" && next !== title) rename.mutate({ id, title: next });
          },
        },
      ],
    },
    {
      key: "who",
      title: t`Who's in It`,
      rows: participants.map((persona) => ({
        kind: "value",
        label: personas.name(persona),
        value: "",
        leading: <PersonaAvatar id={persona} size={36} />,
      })),
    },
    ...(level === undefined
      ? []
      : [
          {
            key: "tasks",
            title: t`Her Tasks in This Chat`,
            footer: t(PERMISSION_HELP[level]),
            rows: [
              {
                kind: "picker" as const,
                inline: true,
                testID: "permissions",
                label: t`Her Tasks in This Chat`,
                options: PERMISSION_LEVELS.map((each) => ({
                  value: each,
                  label: t(PERMISSION_LABELS[each]),
                })),
                selected: level,
                onSelect: (each: string) => {
                  if (each !== level) allow.mutate({ id, permissions: each as PermissionLevel });
                },
              },
            ],
          },
        ]),
    {
      key: "delete",
      rows: [
        {
          kind: "link",
          testID: "chat-delete",
          destructive: true,
          label: t`Delete Chat`,
          icon: "trash",
          onPress: () =>
            void confirm({
              title: t`Delete Chat`,
              message: title,
              confirmLabel: t`Delete`,
              destructive: true,
            }).then((yes) => {
              if (yes) remove.mutate(id);
            }),
        },
      ],
    },
  ];
  return (
    <Screen title={t`Chat Settings`} grouped back>
      <Form sections={sections} />
    </Screen>
  );
}
