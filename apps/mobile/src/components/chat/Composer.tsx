import { type Attachment, MAX_VOICE_MS } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import {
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
import { MIN_RECORDING_MS } from "@/features/chats/voice";
import { uploadChatFile } from "@/lib/chats";
import { IconButton } from "~/components/ui/Button";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { useColors } from "~/hooks/useColors";
import { readLocalFile } from "~/lib/files";
import { haptics } from "~/lib/haptics";
import { clock } from "~/lib/time";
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
  const take = useAudioRecorderState(recorder, 200);
  const [recording, setRecording] = useState(false);
  const uploading = drafts.some((draft) => draft.kept === null);
  const words = text.trim();
  const sendable = !disabled && !uploading && (words !== "" || drafts.length > 0);

  const pick = async () => {
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      selectionLimit: 8 - drafts.length,
      // The host takes JPEG, PNG and WebP: a HEIC photo goes as the JPEG the picker makes of it.
      quality: 0.85,
      preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (picked.canceled) return;
    for (const asset of picked.assets) {
      setDrafts((current) => [...current, { uri: asset.uri, kept: null }]);
      try {
        const kept = await uploadChatFile(
          chat,
          new Bytes(await readLocalFile(asset.uri), asset.mimeType ?? "image/jpeg").asBlob(),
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
    const permission = await requestRecordingPermissionsAsync();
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
    const durationMs = take.durationMillis;
    await recorder.stop();
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    const uri = recorder.uri;
    if (!keep || uri === null || durationMs < MIN_RECORDING_MS) return;
    try {
      onSendVoice?.({
        audio: new Bytes(await readLocalFile(uri), "audio/mp4").asBlob(),
        durationMs,
      });
    } catch (error) {
      toastError(error);
    }
  };

  // A take stops by itself at the longest the host hears.
  const overLong = recording && take.durationMillis >= MAX_VOICE_MS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: finish reads the take as it stands
  useEffect(() => {
    if (overLong) void finish(true);
  }, [overLong]);

  const send = () => {
    if (!sendable) return;
    haptics.tap();
    onSend(
      words,
      drafts.flatMap((draft) => (draft.kept ? [draft.kept] : [])),
    );
    setText("");
    setDrafts([]);
  };

  return (
    <View
      className="border-outline-variant border-t bg-surface px-2 pt-2"
      style={{ paddingBottom: keyboardUp ? 8 : Math.max(insets.bottom, 8) }}
    >
      {drafts.length > 0 ? (
        <View className="flex-row flex-wrap gap-2 px-1 pb-2">
          {drafts.map((draft) => (
            <Touchable
              key={draft.uri}
              accessibilityLabel={t`Remove Photo`}
              onPress={() => setDrafts((current) => current.filter((other) => other !== draft))}
              className="size-16 overflow-hidden rounded-xl bg-surface-container-high"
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
        <View className="h-10 flex-row items-center gap-2">
          <IconButton
            testID="voice-cancel"
            icon="trash"
            label={t`Delete Recording`}
            onPress={() => void finish(false)}
          />
          <View className="size-2.5 rounded-full bg-error" />
          <Text testID="voice-time" className="flex-1" style={{ fontVariant: ["tabular-nums"] }}>
            {clock(take.durationMillis)}
          </Text>
          <IconButton
            testID="voice-send"
            icon="send"
            label={t`Send Voice Message`}
            variant="filled"
            onPress={() => void finish(true)}
          />
        </View>
      ) : (
        <View className="flex-row items-end gap-1">
          <IconButton
            testID="composer-attach"
            icon="add"
            label={t`Add Photos`}
            disabled={disabled || drafts.length >= 8}
            onPress={() => void pick()}
          />
          <TextInput
            testID="composer-input"
            value={text}
            onChangeText={(next) => {
              setText(next);
              if (next !== "") onTyping?.();
            }}
            editable={!disabled}
            placeholder={placeholder}
            placeholderTextColor={colors.outline}
            multiline
            className="max-h-36 min-h-10 flex-1 rounded-3xl bg-surface-container px-4 text-on-surface"
            style={{
              fontSize: Platform.OS === "ios" ? 17 : 16,
              paddingTop: Platform.OS === "ios" ? 9 : 8,
              paddingBottom: Platform.OS === "ios" ? 9 : 8,
            }}
          />
          {busy && !sendable ? (
            <IconButton
              testID="composer-stop"
              icon="stop"
              label={t`Stop`}
              variant="tonal"
              onPress={onStop}
            />
          ) : !sendable &&
            !disabled &&
            onSendVoice !== undefined &&
            words === "" &&
            drafts.length === 0 ? (
            <IconButton
              testID="composer-mic"
              icon="mic"
              label={t`Record Voice Message`}
              variant="tonal"
              onPress={() => void record()}
            />
          ) : (
            <IconButton
              testID="composer-send"
              icon="send"
              label={t`Send`}
              variant="filled"
              disabled={!sendable}
              onPress={send}
            />
          )}
        </View>
      )}
    </View>
  );
}
