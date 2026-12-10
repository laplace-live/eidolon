import { type Attachment, MAX_LINE_FILES, MAX_VOICE_MS } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import {
  type AudioRecorder,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { Platform, TextInput, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { VoiceClip } from "@/features/chats/stream";
import { TypingSignal } from "@/features/chats/typing";
import { MIN_RECORDING_MS } from "@/features/chats/voice";
import { uploadChatFile } from "@/lib/chats";
import { formatDuration } from "@/lib/format";
import { IconButton } from "~/components/ui/Button";
import { Glass } from "~/components/ui/Glass";
import { Icon, type IconName } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { useColors } from "~/hooks/useColors";
import { readLocalFile } from "~/lib/files";
import { haptics } from "~/lib/haptics";
import { withSystemScreen } from "~/lib/system-screen";
import { toast } from "~/lib/toast";
import { Bytes } from "~/web/api";
import { toastError } from "~/web/feedback";

interface Draft {
  readonly uri: string;
  /** The file as the chat keeps it, once the upload lands. */
  readonly kept: Attachment | null;
}

export interface ComposerProps {
  chat: string;
  placeholder: string;
  /** A reply is under way: the send button's place takes Stop while the box is empty. */
  busy: boolean;
  disabled?: boolean;
  onSend(text: string, files: readonly Attachment[]): void;
  /** Absent where she can't hear a voice message: no key for her hearing. */
  onSendVoice?(clip: VoiceClip): void;
  onStop(): void;
  onTyping?(): void;
}

/** The box's height at one line, and its round button's. */
const BOX = 40;
const ROUND = 30;

/** The button at the box's end: a filled circle, as the system's message box has. */
function Round({
  icon,
  label,
  fill,
  ink,
  disabled,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  fill: string;
  ink: string;
  disabled?: boolean;
  onPress(): void;
  testID: string;
}) {
  return (
    <Touchable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      className="items-center justify-center rounded-full"
      style={{ width: ROUND, height: ROUND, backgroundColor: fill }}
    >
      <View pointerEvents="none">
        <Icon name={icon} size={17} color={ink} />
      </View>
    </Touchable>
  );
}

/** The take under way and how long it runs; it ends itself at the longest the host hears. */
function Recording({
  recorder,
  onFinish,
}: {
  recorder: AudioRecorder;
  onFinish(keep: boolean): Promise<void>;
}) {
  const { t } = useLingui();
  const colors = useColors();
  const take = useAudioRecorderState(recorder, 200);
  const overLong = take.durationMillis >= MAX_VOICE_MS;
  useEffect(() => {
    if (overLong) void onFinish(true);
  }, [overLong, onFinish]);
  return (
    <Glass
      className="flex-row items-center gap-2 pr-1.5 pl-1"
      style={{ minHeight: BOX, borderRadius: BOX / 2 }}
    >
      <IconButton
        testID="voice-cancel"
        icon="trash"
        label={t`Delete Recording`}
        color={colors.error}
        onPress={() => void onFinish(false)}
      />
      <View className="size-2.5 rounded-full bg-error" />
      <Text testID="voice-time" className="flex-1" style={{ fontVariant: ["tabular-nums"] }}>
        {formatDuration(take.durationMillis / 1000)}
      </Text>
      <Round
        testID="voice-send"
        icon="send"
        label={t`Send Voice Message`}
        fill={colors.bubble}
        ink={colors.onBubble}
        onPress={() => void onFinish(true)}
      />
    </Glass>
  );
}

/** The message box: photos to send with a line, the line, and Send or Stop. */
export function Composer({
  chat,
  placeholder,
  busy,
  disabled,
  onSend,
  onSendVoice,
  onStop,
  onTyping,
}: ComposerProps) {
  const { t } = useLingui();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // The keyboard covers the home indicator's strip, so its room is given back while it shows.
  const keyboardUp = useKeyboardState((state) => state.isVisible);
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [recording, setRecording] = useState(false);
  const [typing] = useState(() => new TypingSignal());
  useEffect(() => () => typing.cancel(), [typing]);
  const uploading = drafts.some((draft) => draft.kept === null);
  const words = text.trim();
  const sendable = !disabled && !uploading && (words !== "" || drafts.length > 0);

  const pick = async () => {
    const picked = await withSystemScreen(() =>
      ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: MAX_LINE_FILES - drafts.length,
        // The host takes JPEG, PNG and WebP: a HEIC photo goes as the JPEG the picker makes of it.
        quality: 0.85,
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      }),
    );
    if (picked.canceled) return;
    // All at once, so the photo limit counts the whole pick while its photos upload one by one.
    setDrafts((current) => [
      ...current,
      ...picked.assets.map((asset) => ({ uri: asset.uri, kept: null })),
    ]);
    for (const asset of picked.assets) {
      const type = asset.mimeType ?? "image/jpeg";
      try {
        const kept = await uploadChatFile(
          chat,
          new Bytes(await readLocalFile(asset.uri), type).asBlob(),
        );
        setDrafts((current) =>
          current.map((draft) => (draft.uri === asset.uri ? { ...draft, kept } : draft)),
        );
      } catch (error) {
        toastError(error);
        setDrafts((current) => current.filter((draft) => draft.uri !== asset.uri));
      }
    }
  };

  const record = async () => {
    const permission = await withSystemScreen(requestRecordingPermissionsAsync);
    if (!permission.granted) {
      toast(t`Allow the microphone in Settings to send voice messages.`);
      return;
    }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    haptics.tap();
    setRecording(true);
  };

  /** Ends the take; `keep` sends it, unless it was a slip of the finger. */
  const finish = async (keep: boolean) => {
    if (!recording) return;
    setRecording(false);
    const durationMs = recorder.getStatus().durationMillis;
    await recorder.stop();
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    const uri = recorder.uri;
    if (!keep || uri === null || durationMs < MIN_RECORDING_MS || onSendVoice === undefined) {
      return;
    }
    let audio: Blob;
    try {
      audio = new Bytes(await readLocalFile(uri), "audio/mp4").asBlob();
    } catch (error) {
      toastError(error);
      return;
    }
    onSendVoice({ audio, durationMs });
  };

  const send = () => {
    if (!sendable) return;
    haptics.tap();
    typing.cancel();
    onSend(
      words,
      drafts.flatMap((draft) => (draft.kept ? [draft.kept] : [])),
    );
    setText("");
    setDrafts([]);
  };

  const IOS = Platform.OS === "ios";
  // What the right end of the box does: stop her reply, record a voice message, or send.
  const action =
    busy && !sendable
      ? ("stop" as const)
      : !disabled && onSendVoice !== undefined && words === "" && drafts.length === 0
        ? ("mic" as const)
        : ("send" as const);
  return (
    <View
      // iOS floats the box over the log on glass; Android stands it on the page's own surface.
      className={IOS ? "px-3 pt-2" : "bg-surface px-3 pt-2"}
      style={{ paddingBottom: keyboardUp ? 8 : Math.max(insets.bottom, 8) }}
    >
      {drafts.length > 0 ? (
        <View className="flex-row flex-wrap gap-2 px-1 pb-2">
          {drafts.map((draft) => (
            <Touchable
              key={draft.uri}
              accessibilityLabel={t`Remove Photo`}
              onPress={() => setDrafts((current) => current.filter((other) => other !== draft))}
              className="size-16 overflow-hidden rounded-2xl bg-surface-container-high"
              style={{ borderCurve: "continuous" }}
            >
              <Image
                source={{ uri: draft.uri }}
                style={{ width: 64, height: 64 }}
                contentFit="cover"
              />
              {draft.kept === null ? (
                <View className="absolute inset-0 items-center justify-center bg-black/30">
                  <Spinner size="small" color="#ffffff" />
                </View>
              ) : null}
            </Touchable>
          ))}
        </View>
      ) : null}
      {recording ? (
        <Recording recorder={recorder} onFinish={finish} />
      ) : (
        <View className="flex-row items-end gap-2">
          <Glass
            interactive
            className="items-center justify-center"
            style={{ width: BOX, height: BOX, borderRadius: BOX / 2 }}
          >
            <IconButton
              testID="composer-attach"
              icon="add"
              label={t`Add Photos`}
              size={BOX}
              iconSize={22}
              color={colors.onSurface}
              disabled={disabled || drafts.length >= MAX_LINE_FILES}
              onPress={() => void pick()}
            />
          </Glass>
          <Glass
            className="flex-row items-end"
            style={{ flex: 1, minHeight: BOX, borderRadius: BOX / 2 }}
          >
            <TextInput
              testID="composer-input"
              value={text}
              onChangeText={(next) => {
                setText(next);
                typing.typed(next, onTyping);
              }}
              editable={!disabled}
              placeholder={placeholder}
              placeholderTextColor={colors.outline}
              multiline
              className="max-h-36 flex-1 pl-4 text-on-surface"
              style={{
                minHeight: BOX,
                fontSize: IOS ? 17 : 16,
                paddingTop: IOS ? 10 : 9,
                paddingBottom: IOS ? 10 : 9,
              }}
            />
            <View className="justify-end" style={{ height: BOX, padding: (BOX - ROUND) / 2 }}>
              {action === "stop" ? (
                <Round
                  testID="composer-stop"
                  icon="stop"
                  label={t`Stop`}
                  fill={colors.onSurface}
                  ink={colors.surface}
                  onPress={onStop}
                />
              ) : action === "mic" ? (
                <Round
                  testID="composer-mic"
                  icon="mic"
                  label={t`Record Voice Message`}
                  fill="transparent"
                  ink={colors.onSurfaceVariant}
                  onPress={() => void record()}
                />
              ) : (
                <Round
                  testID="composer-send"
                  icon="send"
                  label={t`Send`}
                  fill={sendable ? colors.bubble : colors.surfaceContainerHighest}
                  ink={sendable ? colors.onBubble : colors.outline}
                  disabled={!sendable}
                  onPress={send}
                />
              )}
            </View>
          </Glass>
        </View>
      )}
    </View>
  );
}
