import { MAX_PARTICIPANTS } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { personasQuery } from "@/components/settings-form/queries";
import { useCreateChat } from "@/features/chats/queries";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Button } from "~/components/ui/Button";
import { Form, type FormRow } from "~/components/ui/Form";
import { Screen } from "~/components/ui/Screen";
import { EmptyState, LoadingState } from "~/components/ui/States";
import { errorText } from "~/lib/errors";
import { haptics } from "~/lib/haptics";
import { nameOf, usePersonas } from "~/lib/personas";

/** Whom a new chat is with: one persona, or several for a group. */
export default function NewChat() {
  const { t } = useLingui();
  const router = useRouter();
  const personas = usePersonas();
  const insets = useSafeAreaInsets();
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const chosen = picked ?? (personas.active ? [personas.active] : []);
  const create = useCreateChat((id) => {
    router.replace({ pathname: "/chat/[id]", params: { id } });
  });
  const toggle = (id: string) => {
    haptics.select();
    setPicked(
      chosen.includes(id)
        ? chosen.filter((other) => other !== id)
        : chosen.length < MAX_PARTICIPANTS
          ? [...chosen, id]
          : chosen,
    );
  };
  const start = () => create.mutate([...chosen]);
  // usePersonas' own query, for why her list didn't come.
  const { error } = useQuery({ ...personasQuery, staleTime: 30_000 });
  const rows: FormRow[] = personas.list.map((persona) => ({
    kind: "check",
    key: persona.id,
    testID: `persona-${persona.id}`,
    label: nameOf(persona),
    note: persona.name === nameOf(persona) ? undefined : persona.name,
    leading: <PersonaAvatar id={persona.id} size={40} />,
    checked: chosen.includes(persona.id),
    onPress: () => toggle(persona.id),
  }));
  return (
    <Screen
      title={t`New Chat`}
      grouped
      sheet
      // iOS shows it as a sheet, whose bar has the way out and the way on.
      back={Platform.OS !== "ios"}
      dismiss={() => router.back()}
      items={
        Platform.OS === "ios"
          ? [
              {
                icon: "check",
                label: t`Start Chat`,
                prominent: true,
                disabled: chosen.length === 0 || create.isPending,
                onPress: start,
              },
            ]
          : undefined
      }
    >
      {personas.list.length === 0 ? (
        error ? (
          <View className="flex-1 justify-center">
            <EmptyState icon="error" title={t(errorText(error))} />
          </View>
        ) : (
          <LoadingState />
        )
      ) : (
        <View className="flex-1">
          <Form
            sheet
            sections={[
              {
                key: "who",
                title: t`Who's in It`,
                footer: t`Pick more than one for a group chat, where they answer you and each other.`,
                rows,
              },
            ]}
          />
        </View>
      )}
      {Platform.OS === "ios" ? null : (
        <View className="px-edge pt-3" style={{ paddingBottom: insets.bottom + 16 }}>
          <Button
            testID="start-chat"
            label={t`Start Chat`}
            size="lg"
            block
            loading={create.isPending}
            disabled={chosen.length === 0}
            onPress={start}
          />
        </View>
      )}
    </Screen>
  );
}
