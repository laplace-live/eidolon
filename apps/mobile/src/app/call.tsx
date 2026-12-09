import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { captionOf } from "@/features/call/captions";
import type { CallEnd, CallPhase } from "@/features/call/phase";
import { AvatarStage } from "~/components/AvatarStage";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Icon, type IconName } from "~/components/ui/Icon";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import {
  callStore,
  clearCall,
  hangUp,
  mouthStore,
  sayOnCall,
  setMuted,
  setSpeakerOn,
} from "~/lib/call/call";
import { usePersonas } from "~/lib/personas";
import { useStore } from "~/lib/store";
import { clock } from "~/lib/time";

/** How long a call that ended keeps its screen, so why it ended can be read. */
const ENDED_SHOWN_MS = 1600;

function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/** Words over her picture keep an edge of their own: she may be as bright as they are. */
const OVER_HER = {
  textShadowColor: "rgba(0, 0, 0, 0.7)",
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 6,
} as const;

/** Her picture, with a ring that widens as she speaks. */
function Speaking({ persona }: { persona: string }) {
  const open = useStore(mouthStore, (mouth) => mouth.open);
  const ring = 176 + open * 44;
  return (
    <View className="size-56 items-center justify-center">
      <View
        testID="call-mouth"
        accessibilityValue={{ now: Math.round(open * 100) }}
        className="absolute rounded-full bg-white/15"
        style={{ width: ring, height: ring }}
      />
      <PersonaAvatar id={persona} size={160} />
    </View>
  );
}

function Control({
  icon,
  label,
  active,
  danger,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  danger?: boolean;
  onPress(): void;
  testID: string;
}) {
  return (
    <View className="items-center gap-2">
      <Touchable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: !!active }}
        onPress={onPress}
        className={`size-[60px] items-center justify-center rounded-full ${danger ? "bg-[#ff3b30]" : active ? "bg-white" : "bg-white/20"}`}
      >
        <Icon name={icon} size={26} color={active && !danger ? "#000000" : "#ffffff"} />
      </Touchable>
      <Text variant="caption" className="text-white/80">
        {label}
      </Text>
    </View>
  );
}

/** A call: who it is with, how it stands, what was last said, and its controls. */
export default function Call() {
  const { t } = useLingui();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const personas = usePersonas();
  const call = useStore(callStore, (state) => state);
  const { phase, target } = call;
  const now = useNow(phase.name === "live");

  useEffect(() => {
    if (phase.name !== "ended" && phase.name !== "idle") return;
    const timer = setTimeout(
      () => {
        clearCall();
        if (router.canGoBack()) router.back();
      },
      phase.name === "ended" ? ENDED_SHOWN_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [phase.name, router]);

  const ended = (end: CallEnd): string => {
    switch (end.kind) {
      case "hung-up":
        return t`Call ended`;
      case "mic":
        return t`Allow the microphone in Settings to call her.`;
      case "connect":
      case "ice":
        return t`The call couldn't connect.`;
      case "silence":
        return t`The call ended after a long silence.`;
      case "dropped":
        return t`The call dropped.`;
    }
  };
  const status = (current: CallPhase): string => {
    switch (current.name) {
      case "idle":
        return "";
      case "starting":
      case "connecting":
        return t`Calling…`;
      case "live":
        return current.answeredAt === null ? t`Ringing…` : clock(now - current.answeredAt);
      case "ending":
        return t`Hanging up…`;
      case "ended":
        return ended(current.end);
    }
  };
  // Her avatar shows on a call with her alone, where she has a model and its stage came up; her
  // picture stands in until then, and on a group call whoever speaks is pictured.
  const [stage, setStage] = useState<"loading" | "shown" | "failed">("loading");
  const [opened] = useState(Date.now);
  // A line typed where speaking won't do; she answers it aloud.
  const [typing, setTyping] = useState(false);
  const [line, setLine] = useState("");
  const hasModel =
    target !== null && !target.group && personas.get(target.persona)?.appearance.model != null;
  const caption = captionOf(call.transcript, call.botSpeaking);
  const speaker = caption?.kind === "her" ? caption.speaker : null;
  const live = phase.name === "live";
  const onStage = hasModel && stage === "shown";
  const words =
    caption === null
      ? ""
      : caption.kind === "her"
        ? caption.text
        : `${caption.said}${caption.hearing}`;

  return (
    <View className="flex-1 bg-[#0b0c10]">
      <StatusBar style="light" />
      {target && hasModel && stage !== "failed" ? (
        // She fills the screen behind her name and the buttons, as on a video call.
        <View className="absolute inset-0" pointerEvents="none">
          <AvatarStage
            persona={target.persona}
            onState={(state, detail) => {
              if (__DEV__) {
                const took = ((Date.now() - opened) / 1000).toFixed(1);
                console.log(`[stage] ${state} after ${took} s${detail ? `: ${detail}` : ""}`);
              }
              setStage(state);
            }}
            style={{ flex: 1, opacity: stage === "shown" ? 1 : 0 }}
          />
        </View>
      ) : null}
      {/* Its padding is the keyboard's height, which would replace this screen's own. */}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View
          className="flex-1 items-center"
          style={{
            paddingTop: insets.top + 32,
            paddingBottom: Math.max(insets.bottom, 16) + 24,
          }}
        >
          <Text
            variant="title"
            className="text-white"
            style={onStage ? OVER_HER : undefined}
            numberOfLines={1}
          >
            {target?.title ?? ""}
          </Text>
          <Text
            testID="call-status"
            className={`mt-1 ${onStage ? "text-white" : "text-white/70"}`}
            style={[{ fontVariant: ["tabular-nums"] }, onStage ? OVER_HER : null]}
          >
            {status(phase)}
          </Text>
          <View
            className={`flex-1 items-center px-6 ${onStage ? "justify-end pb-3" : "justify-center gap-6"}`}
          >
            {onStage || !target ? null : <Speaking persona={speaker?.persona ?? target.persona} />}
            {/* Over her picture the words need a ground of their own. */}
            <View
              className={
                onStage && words !== ""
                  ? "items-center gap-1 rounded-2xl bg-black/60 px-4 py-2"
                  : "items-center gap-6"
              }
            >
              {speaker ? (
                <Text variant="subhead" className="text-white/70">
                  {speaker.name || personas.name(speaker.persona)}
                </Text>
              ) : null}
              <Text
                testID="call-caption"
                className={`text-center ${onStage ? "" : "min-h-16"} ${caption?.kind === "you" ? "text-white/60" : "text-white"}`}
                numberOfLines={4}
              >
                {words}
              </Text>
            </View>
            {call.error ? (
              <Text variant="footnote" className="text-center text-[#ffb4ab]" numberOfLines={3}>
                {call.error}
              </Text>
            ) : null}
          </View>
          {typing && live ? (
            <TextInput
              testID="call-line"
              value={line}
              onChangeText={setLine}
              onSubmitEditing={() => {
                sayOnCall(line);
                setLine("");
              }}
              autoFocus
              submitBehavior="submit"
              returnKeyType="send"
              placeholder={t`Type a Message`}
              placeholderTextColor="rgba(255, 255, 255, 0.5)"
              className={`mx-6 mb-3 self-stretch rounded-full px-5 py-3 text-white ${onStage ? "bg-black/55" : "bg-white/15"}`}
              style={{ fontSize: 17 }}
            />
          ) : null}
          {/* Over her the buttons stand on a ground of their own, as her words do. */}
          <View
            className={`flex-row items-start justify-center gap-6 ${onStage ? "rounded-[40px] bg-black/55 px-6 pt-4 pb-3" : ""}`}
          >
            <Control
              testID="call-mute"
              icon={call.muted ? "micOff" : "mic"}
              label={call.muted ? t`Unmute` : t`Mute`}
              active={call.muted}
              onPress={() => setMuted(!call.muted)}
            />
            <Control
              testID="call-hangup"
              icon="callEnd"
              label={t`Hang Up`}
              danger
              onPress={() =>
                live || phase.name === "connecting" || phase.name === "starting"
                  ? hangUp()
                  : router.back()
              }
            />
            <Control
              testID="call-speaker"
              icon="speaker"
              label={t`Speaker`}
              active={call.speaker}
              onPress={() => setSpeakerOn(!call.speaker)}
            />
            <Control
              testID="call-type"
              icon="keyboard"
              label={t`Type`}
              active={typing}
              onPress={() => setTyping(!typing)}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}
