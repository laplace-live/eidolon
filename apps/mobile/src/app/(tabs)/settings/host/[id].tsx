import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Alert, ScrollView } from "react-native";
import { ListGroup, ListItem } from "~/components/ui/List";
import { Screen } from "~/components/ui/Screen";
import { forgetPush } from "~/lib/push/register";
import { useStore } from "~/lib/store";
import { forgetHost, hostsStore, linkStore, switchHost } from "~/lib/subspace/hosts";

export default function HostDetail() {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const host = useStore(hostsStore, (state) => state.hosts.find((item) => item.id === id));
  const active = useStore(hostsStore, (state) => state.activeId === id);
  const link = useStore(linkStore, (state) => state);
  if (!host)
    return (
      <Screen title="" grouped back>
        {null}
      </Screen>
    );

  const status = !active
    ? t`Not in use`
    : link.revoked
      ? t`Access revoked`
      : link.status === "connected"
        ? link.transport === "relay"
          ? t`Connected through the Relay`
          : t`Connected directly`
        : link.status === "connecting"
          ? t`Connecting…`
          : t`Not reachable`;

  const forget = () =>
    Alert.alert(
      t`Forget ${host.name}?`,
      t`This phone will stop reaching it. To take this phone's access away, also remove it in Settings, Subspace on the computer.`,
      [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Forget`,
          style: "destructive",
          onPress: () => {
            void forgetPush(host.id)
              .then(() => forgetHost(host.id))
              .then(() => router.back());
          },
        },
      ],
    );

  return (
    <Screen title={host.name} grouped back>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="pb-10">
        <ListGroup>
          <ListItem headline={t`Status`} trailing={status} testID="host-status" />
          {active && link.latencyMs !== null ? (
            <ListItem headline={t`Latency`} trailing={`${link.latencyMs} ms`} />
          ) : null}
          {host.server.endpoint ? (
            <ListItem
              headline={t`Direct Address`}
              trailing={`${host.server.endpoint.host}:${host.server.endpoint.port}`}
            />
          ) : null}
          {host.server.relay ? (
            <ListItem headline={t`Relay`} trailing={new URL(host.server.relay.url).host} />
          ) : null}
          <ListItem headline={t`Eidolon Version`} trailing={host.lastVersion ?? ""} />
          <ListItem headline={t`Paired`} trailing={i18n.date(new Date(host.addedAt))} />
        </ListGroup>
        <ListGroup>
          {active ? null : (
            <ListItem
              headline={t`Use This Computer`}
              leading="computer"
              onPress={() => void switchHost(host.id)}
            />
          )}
          <ListItem
            testID="host-forget"
            headline={t`Forget This Computer`}
            leading="trash"
            destructive
            onPress={forget}
          />
        </ListGroup>
      </ScrollView>
    </Screen>
  );
}
