import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Form, type FormRow } from "~/components/ui/Form";
import { Screen } from "~/components/ui/Screen";
import { useLinkText } from "~/hooks/useLinkText";
import { confirm } from "~/lib/confirm";
import { forgetPush } from "~/lib/push/register";
import { useStore } from "~/lib/store";
import { forgetHost, hostsStore, linkStore, switchHost } from "~/lib/subspace/hosts";

export default function HostDetail() {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const host = useStore(hostsStore, (state) => state.hosts.find((item) => item.id === id));
  const active = useStore(hostsStore, (state) => state.activeId === id);
  const linkText = useLinkText();
  const latencyMs = useStore(linkStore, (state) => state.latencyMs);
  if (!host)
    return (
      <Screen title="" grouped back>
        {null}
      </Screen>
    );

  const forget = async () => {
    const yes = await confirm({
      title: t`Forget ${host.name}?`,
      message: t`This phone will stop reaching it. To take this phone's access away, also remove it in Settings, Subspace on the computer.`,
      confirmLabel: t`Forget`,
      destructive: true,
    });
    if (!yes) return;
    await forgetPush(host.id);
    await forgetHost(host.id);
    // With none left there is nothing for the tabs to show: back to pairing.
    if (hostsStore.get().hosts.length === 0) router.replace("/welcome");
    else router.back();
  };

  const facts: FormRow[] = [
    {
      kind: "value",
      testID: "host-status",
      label: t`Status`,
      value: active ? linkText : t`Not in use`,
    },
    ...(active && latencyMs !== null
      ? [{ kind: "value" as const, label: t`Latency`, value: `${latencyMs} ms` }]
      : []),
    ...(host.server.endpoint
      ? [
          {
            kind: "value" as const,
            label: t`Direct Address`,
            value: `${host.server.endpoint.host}:${host.server.endpoint.port}`,
          },
        ]
      : []),
    ...(host.server.relay
      ? [{ kind: "value" as const, label: t`Relay`, value: new URL(host.server.relay.url).host }]
      : []),
    { kind: "value", label: t`Eidolon Version`, value: host.lastVersion ?? "" },
    { kind: "value", label: t`Paired`, value: i18n.date(new Date(host.addedAt)) },
  ];
  const actions: FormRow[] = [
    ...(active
      ? []
      : [
          {
            kind: "link" as const,
            action: true,
            label: t`Use This Computer`,
            icon: "computer" as const,
            onPress: () => void switchHost(host.id),
          },
        ]),
    {
      kind: "link",
      testID: "host-forget",
      destructive: true,
      label: t`Forget This Computer`,
      icon: "trash",
      onPress: () => void forget(),
    },
  ];
  return (
    <Screen title={host.name} grouped back>
      <Form
        sections={[
          { key: "facts", rows: facts },
          { key: "actions", rows: actions },
        ]}
      />
    </Screen>
  );
}
