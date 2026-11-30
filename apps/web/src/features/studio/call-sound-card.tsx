// Calling Sound: what her calls play while they ring, from the sounds the app bundles, her own file,
// or none, each to listen to here. A pick is her persona.yaml's call.sound; an upload picks hers.
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, PlayIcon, SquareIcon, UploadIcon, VolumeOffIcon } from "lucide-react";
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ListCard, ListRow } from "@/components/list";
import { QuietBadge } from "@/components/quiet-badge";
import { SectionCard, SectionCardSkeleton } from "@/components/section-card";
import { refreshSettings, settingsQuery } from "@/components/settings-form/queries";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  BUNDLED_SOUNDS,
  DEFAULT_CALL_SOUND,
  MAX_CALL_SOUND_BYTES,
  SOUND_ACCEPT,
  soundBytes,
} from "@/features/call/sounds";
import { shortNameOf } from "@/features/chats/persona";
import {
  type BundledCallSound,
  type CallSound,
  type CallSoundState,
  call,
  type PersonaSummary,
} from "@/lib/api";
import { toastError } from "@/lib/feedback";
import { formatBytes } from "@/lib/format";
import { useLang } from "@/locales/i18n";
import { LoadError } from "./parts";
import { personaQueries } from "./queries";
import { CARD_PATHS } from "./sections";

type Audible = Exclude<CallSound, "none">;

const BUNDLED = Object.keys(BUNDLED_SOUNDS) as BundledCallSound[];
const [CALL_SOUND_PATH] = CARD_PATHS.callSound;

/** One sound at a time, played once, on an AudioContext the first Play makes. */
function usePreview(persona: string) {
  const { t } = useLingui();
  const context = useRef<AudioContext | null>(null);
  const source = useRef<AudioBufferSourceNode | null>(null);
  // Bumped by each play and stop: a play still loading gives up on a newer one.
  const turn = useRef(0);
  const [playing, setPlaying] = useState<Audible | null>(null);

  const stop = useCallback(() => {
    turn.current++;
    const current = source.current;
    source.current = null;
    current?.stop();
    setPlaying(null);
  }, []);

  useEffect(
    () => () => {
      source.current?.stop();
      void context.current?.close();
    },
    [],
  );

  const play = useCallback(
    async (sound: Audible) => {
      stop();
      const mine = ++turn.current;
      // Made or resumed inside the click, or the browser keeps it silent.
      context.current ??= new AudioContext();
      const audio = context.current;
      void audio.resume();
      setPlaying(sound);
      try {
        const buffer = await audio.decodeAudioData(await soundBytes(persona, sound));
        if (turn.current !== mine) return;
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(audio.destination);
        node.onended = () => {
          if (source.current !== node) return;
          source.current = null;
          setPlaying(null);
        };
        source.current = node;
        node.start();
      } catch {
        if (turn.current !== mine) return;
        setPlaying(null);
        toast.error(t`Couldn't play this sound.`);
      }
    },
    [persona, stop, t],
  );

  return { playing, play, stop };
}

function PlayButton({
  name,
  playing,
  onPlay,
  onStop,
}: {
  readonly name: string;
  readonly playing: boolean;
  readonly onPlay: () => void;
  readonly onStop: () => void;
}) {
  const { t } = useLingui();
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="rounded-full"
      aria-label={playing ? t`Stop ${ph({ name })}` : t`Play ${ph({ name })}`}
      onClick={playing ? onStop : onPlay}
    >
      {playing ? <SquareIcon /> : <PlayIcon />}
    </Button>
  );
}

function ChooseButton({
  chosen,
  disabled,
  onChoose,
}: {
  readonly chosen: boolean;
  readonly disabled: boolean;
  readonly onChoose: () => void;
}) {
  const { t } = useLingui();
  return (
    <Button
      type="button"
      size="sm"
      variant={chosen ? "default" : "outline"}
      aria-pressed={chosen}
      disabled={disabled}
      onClick={chosen ? undefined : onChoose}
    >
      {chosen && <CheckIcon />}
      {chosen ? t`Chosen` : t`Choose`}
    </Button>
  );
}

/** An icon where a row has nothing to play, as wide as a Play button. */
function Glyph({ children }: { readonly children: ReactNode }) {
  return <span className="flex size-8 items-center justify-center [&_svg]:size-4">{children}</span>;
}

function RemoveSound({
  disabled,
  onRemove,
}: {
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const { t } = useLingui();
  const fallback = t(BUNDLED_SOUNDS[DEFAULT_CALL_SOUND].name);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled}>
          {t`Remove`}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Remove her calling sound?`}</AlertDialogTitle>
          <AlertDialogDescription>{t`The file is deleted from her folder. If her calls play it, they ring with ${ph({ fallback })} instead.`}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Keep It`}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onRemove}>
            {t`Remove`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function CallSoundCard({ persona }: { readonly persona: PersonaSummary }) {
  const { t } = useLingui();
  const lang = useLang();
  const queryClient = useQueryClient();
  const query = personaQueries(persona.id).callSound;
  const state = useQuery(query);
  const settings = useQuery(settingsQuery(persona.id));
  const row = settings.data?.settings.find((entry) => entry.path === CALL_SOUND_PATH);
  // Hers overrides the environment's CALL_SOUND until she takes it out again.
  const overrides = row !== undefined && row.value !== null && row.envValue !== null;
  const preview = usePreview(persona.id);
  const input = useRef<HTMLInputElement>(null);
  const name = shortNameOf(persona);
  const nameOf = (sound: Audible) =>
    sound === "own" ? t`her own sound` : t(BUNDLED_SOUNDS[sound].name);

  /** An upload or a removal answered: her call.sound may have changed with it. */
  const settled = async (next: CallSoundState) => {
    queryClient.setQueryData(query.queryKey, next);
    await queryClient.invalidateQueries({ queryKey: ["settings"] });
  };
  const choose = useMutation({
    mutationFn: (sound: CallSound | null) =>
      call("PUT /api/local/settings", {
        body: { scope: "persona", persona: persona.id, values: { "call.sound": sound } },
      }),
    onSuccess: async (response, sound) => {
      toast.success(
        sound === null
          ? t`Calls with ${ph({ name })} now ring with the environment's sound.`
          : sound === "none"
            ? t`Calls with ${ph({ name })} now connect in silence.`
            : t`Calling sound set to ${ph({ sound: nameOf(sound) })}.`,
      );
      await Promise.all([
        refreshSettings(queryClient, persona.id, response),
        queryClient.invalidateQueries({ queryKey: query.queryKey }),
      ]);
    },
    onError: toastError,
  });
  const upload = useMutation({
    mutationFn: (file: File) =>
      call("PUT /api/local/personas/:id/call-sound/file", {
        params: { id: persona.id },
        body: file,
      }),
    onSuccess: async (next) => {
      toast.success(t`Calling sound saved.`);
      await settled(next);
    },
    onError: toastError,
  });
  const remove = useMutation({
    mutationFn: () =>
      call("DELETE /api/local/personas/:id/call-sound/file", { params: { id: persona.id } }),
    onSuccess: async (next) => {
      toast.success(t`Calling sound removed.`);
      await settled(next);
    },
    onError: toastError,
  });
  const busy = choose.isPending || upload.isPending || remove.isPending;
  const max = formatBytes(MAX_CALL_SOUND_BYTES, lang);

  function picked(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) return;
    if (file.size > MAX_CALL_SOUND_BYTES) {
      toast.error(t`A calling sound can be up to ${ph({ max })}.`);
      return;
    }
    preview.stop();
    upload.mutate(file);
  }

  if (state.isPending) return <SectionCardSkeleton rows={4} />;
  const title = t`Calling Sound`;
  if (state.isError) {
    return (
      <SectionCard title={title}>
        <LoadError error={state.error} />
      </SectionCard>
    );
  }
  const { sound, file } = state.data;
  const pick = (next: CallSound | null) => () => choose.mutate(next);
  const uploadButton = (label: string) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => input.current?.click()}
    >
      {upload.isPending ? <Spinner /> : <UploadIcon />}
      {label}
    </Button>
  );

  return (
    <SectionCard
      title={title}
      description={t`What a call with ${ph({ name })} plays while it rings, from Calling… until she answers. Listen to each, and choose one.`}
      note={t`Choosing a sound saves it for ${ph({ name })}.`}
      actions={
        overrides ? (
          <Button type="button" variant="outline" disabled={busy} onClick={pick(null)}>
            {t`Use the Environment's Sound`}
          </Button>
        ) : undefined
      }
    >
      <input ref={input} type="file" accept={SOUND_ACCEPT} className="hidden" onChange={picked} />
      <ListCard label={t`Calling Sounds`}>
        {BUNDLED.map((id) => {
          const soundName = t(BUNDLED_SOUNDS[id].name);
          return (
            <ListRow
              key={id}
              leading={
                <PlayButton
                  name={soundName}
                  playing={preview.playing === id}
                  onPlay={() => void preview.play(id)}
                  onStop={preview.stop}
                />
              }
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {soundName}
                  {id === DEFAULT_CALL_SOUND && <QuietBadge>{t`Default`}</QuietBadge>}
                </span>
              }
              description={BUNDLED_SOUNDS[id].credit}
              trailing={<ChooseButton chosen={sound === id} disabled={busy} onChoose={pick(id)} />}
            />
          );
        })}
        {file === null ? (
          <ListRow
            leading={
              <Glyph>
                <UploadIcon />
              </Glyph>
            }
            title={t`Her Own Sound`}
            description={t`An MP3, AAC, M4A, Ogg, WAV, FLAC or WebM file of up to ${ph({ max })}, played as it is.`}
            trailing={uploadButton(t`Upload a Sound…`)}
          />
        ) : (
          <ListRow
            leading={
              <PlayButton
                name={file.name}
                playing={preview.playing === "own"}
                onPlay={() => void preview.play("own")}
                onStop={preview.stop}
              />
            }
            title={t`Her Own Sound`}
            description={
              file.source === "template"
                ? t`${ph({ file: file.name })}, built in. Upload one to use your own instead.`
                : `${file.name} · ${formatBytes(file.size, lang)}`
            }
            trailing={
              <>
                {uploadButton(t`Replace…`)}
                {file.source === "own" && (
                  <RemoveSound
                    disabled={busy}
                    onRemove={() => {
                      if (preview.playing === "own") preview.stop();
                      remove.mutate();
                    }}
                  />
                )}
                <ChooseButton chosen={sound === "own"} disabled={busy} onChoose={pick("own")} />
              </>
            }
          />
        )}
        <ListRow
          leading={
            <Glyph>
              <VolumeOffIcon />
            </Glyph>
          }
          title={t`None`}
          description={t`Calls connect in silence.`}
          trailing={
            <ChooseButton chosen={sound === "none"} disabled={busy} onChoose={pick("none")} />
          }
        />
      </ListCard>
    </SectionCard>
  );
}
