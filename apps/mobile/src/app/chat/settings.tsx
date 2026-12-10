import { PERMISSION_LEVELS, type PermissionLevel, permissionsOf } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { PERMISSION_HELP, PERMISSION_LABELS } from "@/features/chats/labels";
import { useRenameChat, useSetPermissions } from "@/features/chats/queries";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Form, type FormSection } from "~/components/ui/Form";
import { Screen } from "~/components/ui/Screen";
import { LoadingState } from "~/components/ui/States";
import { useAskToDeleteChat } from "~/hooks/useAskToDeleteChat";
import { useChatSummary } from "~/hooks/useChatSummary";
import { usePersonas } from "~/lib/personas";

/** One chat's own name and what her tasks started in it may do unasked, and the way to delete it. */
export default function ChatSettings() {
  const { t } = useLingui();
  const router = useRouter();
  const personas = usePersonas();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { chat, listed, events, summary, participants } = useChatSummary(id);
  const title = summary?.title ?? listed?.title ?? "";
  const rename = useRenameChat(() => {});
  const allow = useSetPermissions();
  // Back past the chat itself, which is gone.
  const askToDelete = useAskToDeleteChat(() => router.dismissTo("/chats"));
  const level: PermissionLevel | undefined = allow.isPending
    ? allow.variables.permissions
    : (permissionsOf(events) ?? chat.data?.defaultPermissions);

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
        key: persona,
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
                // Picking the level the chat follows from Settings makes it the chat's own.
                onSelect: (each: string) => {
                  if (each !== permissionsOf(events)) {
                    allow.mutate({ id, permissions: each as PermissionLevel });
                  }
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
          onPress: () => askToDelete(id, title),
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
