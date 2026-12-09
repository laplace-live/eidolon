import { MAX_PARTICIPANTS } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useCreateChat } from "@/features/chats/queries";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Button } from "~/components/ui/Button";
import { Icon } from "~/components/ui/Icon";
import { ListGroup, ListItem } from "~/components/ui/List";
import { Screen } from "~/components/ui/Screen";
import { LoadingState } from "~/components/ui/States";
import { useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import { nameOf, usePersonas } from "~/lib/personas";

/** Whom a new chat is with: one persona, or several for a group. */
export default function NewChat() {
  const { t } = useLingui();
  const router = useRouter();
  const colors = useColors();
  const personas = usePersonas();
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
  return (
    <Screen title={t`New Chat`} grouped back>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="pb-10">
        {personas.list.length === 0 ? (
          <LoadingState />
        ) : (
          <ListGroup
            title={t`Who's in It`}
            footer={t`Pick more than one for a group chat, where they answer you and each other.`}
          >
            {personas.list.map((persona) => (
              <ListItem
                key={persona.id}
                testID={`persona-${persona.id}`}
                headline={nameOf(persona)}
                supporting={persona.name === nameOf(persona) ? undefined : persona.name}
                leading={<PersonaAvatar id={persona.id} size={40} />}
                trailing={
                  chosen.includes(persona.id) ? (
                    <Icon name="checkCircle" size={22} color={colors.primary} />
                  ) : undefined
                }
                accessibilityState={{ checked: chosen.includes(persona.id) }}
                onPress={() => toggle(persona.id)}
              />
            ))}
          </ListGroup>
        )}
        <View className="px-edge pt-6">
          <Button
            testID="start-chat"
            label={t`Start Chat`}
            size="lg"
            block
            loading={create.isPending}
            disabled={chosen.length === 0}
            onPress={() => create.mutate([...chosen])}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}
