import { parsePairingInput, type SubspacePairingOffer } from "@eidolon/subspace/protocol";
import { Trans, useLingui } from "@lingui/react/macro";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import { Button } from "~/components/ui/Button";
import { Icon } from "~/components/ui/Icon";
import { ListGroup, ListItem } from "~/components/ui/List";
import { Screen } from "~/components/ui/Screen";
import { Text } from "~/components/ui/Text";
import { useColors } from "~/hooks/useColors";
import { connectErrorText } from "~/lib/errors";
import { haptics } from "~/lib/haptics";
import { pairHost } from "~/lib/subspace/hosts";

function where(offer: SubspacePairingOffer, direct: string, relay: string): string {
  const parts: string[] = [];
  if (offer.endpoint) parts.push(`${direct} ${offer.endpoint.host}:${offer.endpoint.port}`);
  if (offer.relay) parts.push(relay);
  return parts.join(" · ");
}

/**
 * Pairing with a computer: a link that opened the app, a scanned code, or one typed here. Nothing
 * pairs until the owner says so, since any app can open an eidolon:// link.
 */
export default function Pair() {
  const { t } = useLingui();
  const router = useRouter();
  const colors = useColors();
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  // A link repeating `code` brings a list, which reads as no pairing link.
  const code = Array.isArray(params.code) ? params.code.join("&") : params.code;
  const [input, setInput] = useState(code ?? "");
  const [linked, setLinked] = useState(code);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second link opened over this page replaces the first one's code, once a pairing under way
  // has ended: until then the page shows the computer it pairs with.
  if (code !== linked && !busy) {
    setLinked(code);
    setInput(code ?? "");
    setError(null);
  }

  const parsed = input.trim() === "" ? null : parsePairingInput(input);
  const offer = parsed?.ok ? parsed.offer : null;

  const pair = async () => {
    if (!offer || busy) return;
    setBusy(true);
    setError(null);
    try {
      await pairHost(offer);
      haptics.success();
      // A link that opened the app leaves nothing under this page to dismiss.
      if (router.canDismiss()) router.dismissAll();
      router.replace("/chats");
    } catch (failure) {
      haptics.error();
      setError(t(connectErrorText(failure)));
      setBusy(false);
    }
  };

  return (
    <Screen title={t`Pair`} grouped back dismiss={() => router.back()}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="pb-10"
      >
        {offer ? (
          <>
            <View className="items-center gap-3 px-8 pt-8 pb-2">
              <View className="size-16 items-center justify-center rounded-full bg-primary-container">
                <Icon name="computer" size={30} color={colors.onPrimaryContainer} />
              </View>
              <Text variant="title" className="text-center" testID="pair-host">
                {offer.hostName}
              </Text>
            </View>
            <ListGroup
              footer={t`Once paired, this phone can do everything you can do in Eidolon on that computer: read your chats, answer her tasks' questions and change settings. Pair only with a computer of your own.`}
            >
              <ListItem
                headline={t`Connection`}
                supporting={where(offer, t`Direct`, t`Relay`)}
                leading={offer.endpoint ? "wifi" : "relay"}
              />
            </ListGroup>
          </>
        ) : (
          <View className="gap-3 px-edge pt-6">
            <Text tone="muted">
              <Trans>
                Paste the pairing link from Settings, then Subspace on your computer. It starts with
                eidolon://pair.
              </Trans>
            </Text>
            <TextInput
              testID="pair-link"
              value={input}
              onChangeText={setInput}
              placeholder="eidolon://pair?code=…"
              placeholderTextColor={colors.outline}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              className="min-h-24 rounded-2xl bg-surface p-4 text-on-surface dark:bg-surface-container-high"
              style={{ fontSize: 15, textAlignVertical: "top" }}
            />
            <Button
              label={t`Paste`}
              icon="paste"
              variant="tonal"
              onPress={async () => setInput(await Clipboard.getStringAsync())}
            />
            {parsed && !parsed.ok ? (
              <Text variant="footnote" tone="error">
                <Trans>That isn't a pairing link from Eidolon.</Trans>
              </Text>
            ) : null}
          </View>
        )}
        {error ? (
          <Text
            variant="subhead"
            tone="error"
            className="px-8 pt-4 text-center"
            testID="pair-error"
          >
            {error}
          </Text>
        ) : null}
        <View className="gap-3 px-edge pt-6">
          <Button
            testID="pair-confirm"
            label={busy ? t`Pairing…` : t`Pair This Phone`}
            size="lg"
            block
            loading={busy}
            disabled={!offer}
            onPress={() => void pair()}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}
