// The Motion tab's motions, a VRM model's alone: the pool each category plays one of at random, the
// owner's choice or the bundled default, filled from her motions and the bundled ones, and the files
// imported into her motions, each tried on the preview with Play.
import {
  type AvatarStage,
  MAX_POOL_MOTIONS,
  MOOD_TAGS,
  type MotionCategory,
  type Reaction,
  type Stance,
} from "@laplace.live/eidolon-sdk/avatar";
import type { MessageDescriptor } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon, PlusIcon, Trash2Icon, UploadIcon, XIcon } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { BuiltInMotion, CharacterMotion } from "@/lib/api";
import { toastError } from "@/lib/feedback";
import { cached } from "@/lib/format";
import { COMPANION_CATEGORIES } from "@/lib/motion-pools";
import { BUNDLED_MOTIONS, bundledMotion, characterMotionsQuery } from "@/lib/motions";
import { useLang } from "@/locales/i18n";
import { BUNDLED_MOTION_NAMES, MOTION_LABELS, motionCategoryLabel } from "./appearance-labels";
import { ControlGroup, ResetButton } from "./model-controls";
import { type ModelDraft, poolOf, withoutMood, withoutMotion, withPool } from "./model-draft";
import { useImportMotion, useRemoveMotion } from "./model-queries";
import { MOTION_ACCEPT, type MotionFileProblem, motionFileOf } from "./motion-files";

type Motions = ModelDraft["motions"];

const GROUPS: readonly {
  readonly title: MessageDescriptor;
  readonly categories: readonly MotionCategory[];
}[] = [
  { title: msg`All the Time`, categories: ["idle", "talk"] },
  { title: msg`On the Desktop`, categories: COMPANION_CATEGORIES },
  { title: msg`Gestures`, categories: ["nod", "shake"] },
  { title: msg`Moods`, categories: MOOD_TAGS },
];

const PROBLEMS: Readonly<Record<MotionFileProblem, MessageDescriptor>> = {
  type: msg`A motion is a VRM Animation (.vrma) or a Unity clip (.anim).`,
  size: msg`A motion can be up to 32 MiB.`,
  convert: msg`Eidolon can't read that Unity clip: it must be a humanoid clip.`,
};

/** What a motion is called, a bundled one's name in the page's language. */
function useMotionName(library: readonly CharacterMotion[]): (id: string) => string {
  const { t } = useLingui();
  return (id) => {
    if (bundledMotion(id) !== null) return t(BUNDLED_MOTION_NAMES[id as BuiltInMotion]);
    return library.find((motion) => motion.id === id)?.name ?? id;
  };
}

/** A searchable list of the motions a pool doesn't play yet, and Import Files. */
function MotionPicker({
  name,
  motions,
  disabled,
  nameOf,
  onPick,
  onImport,
}: {
  /** The category's name, for the button's label. */
  readonly name: string;
  readonly motions: readonly string[];
  readonly disabled: boolean;
  readonly nameOf: (id: string) => string;
  readonly onPick: (id: string) => void;
  readonly onImport: () => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const bundled = motions.filter((id) => bundledMotion(id) !== null);
  const own = motions.filter((id) => !bundled.includes(id));
  const item = (id: string) => {
    const credit = bundledMotion(id)?.credit;
    return (
      <CommandItem
        key={id}
        value={`${nameOf(id)} ${id}`}
        onSelect={() => {
          onPick(id);
          setOpen(false);
        }}
      >
        <span className="truncate">{nameOf(id)}</span>
        {credit !== undefined && (
          <span className="ml-auto shrink-0 text-muted-foreground text-xs">{credit}</span>
        )}
      </CommandItem>
    );
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={t`Add Motion to ${ph({ name })}`}
          title={t`Add Motion to ${ph({ name })}`}
        >
          <PlusIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0" align="end">
        <Command>
          <CommandInput placeholder={t`Search motions`} />
          <CommandList>
            <CommandEmpty>{t`No motion by that name.`}</CommandEmpty>
            {own.length > 0 && (
              <CommandGroup heading={t`Her Motions`}>{own.map(item)}</CommandGroup>
            )}
            {bundled.length > 0 && (
              <CommandGroup heading={t`Bundled`}>{bundled.map(item)}</CommandGroup>
            )}
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                value={t`Import Files`}
                onSelect={() => {
                  setOpen(false);
                  onImport();
                }}
              >
                <UploadIcon />
                {t`Import Files…`}
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function PoolRow({
  category,
  motions,
  library,
  nameOf,
  disabled,
  importing,
  onMotions,
  onPlay,
  onImport,
}: {
  readonly category: MotionCategory;
  readonly motions: Motions;
  /** Every motion a pool may play. */
  readonly library: readonly string[];
  readonly nameOf: (id: string) => string;
  readonly disabled: boolean;
  /** Motions are importing, each joining its pool as it lands, so none may be added meanwhile. */
  readonly importing: boolean;
  readonly onMotions: (change: (motions: Motions) => Motions) => void;
  readonly onPlay: (id: string, o?: { readonly seat?: boolean }) => void;
  readonly onImport: () => void;
}) {
  const { t } = useLingui();
  const label = t(motionCategoryLabel(category));
  const when = Object.hasOwn(MOTION_LABELS, category)
    ? t(MOTION_LABELS[category as Stance | Reaction].when)
    : null;
  const pool = poolOf(motions, category);
  const chosen = Object.hasOwn(motions, category);
  const left = library.filter((id) => !pool.includes(id));
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex min-h-7 items-center gap-1.5">
        <span className="min-w-0 flex-1">
          <span className="font-medium text-sm">{label}</span>
          {!chosen && <span className="ml-2 text-muted-foreground text-xs">{t`Default`}</span>}
          {when !== null && <span className="block text-muted-foreground text-xs">{when}</span>}
        </span>
        {chosen && (
          <ResetButton
            name={label}
            onReset={() => onMotions((current) => withoutMood(current, category))}
          />
        )}
        <MotionPicker
          name={label}
          motions={left}
          disabled={importing || pool.length >= MAX_POOL_MOTIONS}
          nameOf={nameOf}
          onPick={(id) =>
            onMotions((current) => withPool(current, category, [...poolOf(current, category), id]))
          }
          onImport={onImport}
        />
      </div>
      {pool.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {pool.map((id) => {
            const name = nameOf(id);
            const play = t`Play ${ph({ name })}`;
            const remove = t`Remove ${ph({ name })} from ${ph({ category: label })}`;
            return (
              <li
                key={id}
                className="flex min-w-0 max-w-full items-center rounded-full border bg-muted/40"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="min-w-0 rounded-full"
                  disabled={disabled}
                  aria-label={play}
                  title={play}
                  onClick={() => onPlay(id, { seat: category === "sit" })}
                >
                  <PlayIcon />
                  <span className="truncate">{name}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="rounded-full"
                  aria-label={remove}
                  title={remove}
                  onClick={() =>
                    onMotions((current) =>
                      withPool(
                        current,
                        category,
                        poolOf(current, category).filter((each) => each !== id),
                      ),
                    )
                  }
                >
                  <XIcon />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

export function MotionsGroups({
  persona,
  stage,
  motions,
  onMotions,
  onPlay,
}: {
  readonly persona: string;
  /** Null until her model shows. */
  readonly stage: AvatarStage | null;
  readonly motions: Motions;
  readonly onMotions: (change: (motions: Motions) => Motions) => void;
  /** Plays a motion on the preview once its file is there. */
  readonly onPlay: (id: string, o?: { readonly seat?: boolean }) => void;
}) {
  const { t } = useLingui();
  const lang = useLang();
  const library = useQuery(characterMotionsQuery(persona)).data ?? [];
  const nameOf = useMotionName(library);
  const importMotion = useImportMotion(persona);
  const removeMotion = useRemoveMotion(persona);
  const input = useRef<HTMLInputElement>(null);
  // The category Import Files was chosen in; null from the group's own button.
  const [into, setInto] = useState<MotionCategory | null>(null);
  const [importing, setImporting] = useState(false);
  const all = [...library.map(({ id }) => id), ...Object.keys(BUNDLED_MOTIONS)];
  const seconds = cached(
    `seconds:${lang}`,
    () => new Intl.NumberFormat(lang, { style: "unit", unit: "second", maximumFractionDigits: 1 }),
  );

  const pick = (category: MotionCategory | null) => {
    setInto(category);
    input.current?.click();
  };

  async function take(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (files.length === 0) return;
    setImporting(true);
    // Each pool's length as earlier files left it: withPool drops what a full pool can't take.
    const lengths = new Map<MotionCategory, number>();
    try {
      for (const file of files) {
        const motion = await motionFileOf(file);
        if (typeof motion === "string") {
          toast.error(t`${ph({ name: file.name })} wasn't imported.`, {
            description: t(PROBLEMS[motion]),
          });
          continue;
        }
        const category = into ?? motion.category;
        const length =
          category === null ? 0 : (lengths.get(category) ?? poolOf(motions, category).length);
        if (category !== null && length >= MAX_POOL_MOTIONS) {
          const label = t(motionCategoryLabel(category));
          toast.error(t`${ph({ name: file.name })} wasn't imported.`, {
            description: t`${ph({ category: label })} is full: a category plays up to 16 motions.`,
          });
          continue;
        }
        let saved: CharacterMotion;
        try {
          saved = await importMotion.mutateAsync({ filename: motion.filename, file: motion.file });
        } catch (error) {
          toastError(error);
          continue;
        }
        if (category !== null) {
          lengths.set(category, length + 1);
          onMotions((current) =>
            withPool(current, category, [...poolOf(current, category), saved.id]),
          );
        }
      }
    } finally {
      setImporting(false);
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={MOTION_ACCEPT}
        className="hidden"
        onChange={(event) => void take(event)}
      />
      <ControlGroup
        title={t`Motions`}
        description={t`Each time, she plays one of a category's motions at random; where you choose none, she plays the bundled ones. Import VRM Animation (.vrma) files or Unity humanoid clips (.anim): one named like drag__swing.vrma goes straight into its category. While this tab is open, the preview shows all of her.`}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={importing}
            onClick={() => pick(null)}
          >
            <UploadIcon />
            {t`Import Motions`}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {GROUPS.map((group) => (
            <div key={group.title.id} className="flex flex-col gap-1.5">
              <h4 className="font-medium text-muted-foreground text-xs">{t(group.title)}</h4>
              <ul className="divide-y rounded-lg border">
                {group.categories.map((category) => (
                  <PoolRow
                    key={category}
                    category={category}
                    motions={motions}
                    library={all}
                    nameOf={nameOf}
                    disabled={stage === null}
                    importing={importing}
                    onMotions={onMotions}
                    onPlay={onPlay}
                    onImport={() => pick(category)}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </ControlGroup>
      <ControlGroup
        title={t`Her Motions`}
        description={t`The motions you imported for her, which any of her VRM models can play. Deleting one takes it out of every model's categories.`}
      >
        {library.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t`None yet.`}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {library.map((motion) => {
              const play = t`Play ${ph({ name: motion.name })}`;
              const remove = t`Delete ${ph({ name: motion.name })}`;
              return (
                <li key={motion.id} className="flex items-center gap-1.5 px-3 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-sm" title={motion.name}>
                    {motion.name}
                  </span>
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    {seconds.format(motion.duration)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={stage === null}
                    aria-label={play}
                    title={play}
                    onClick={() => onPlay(motion.id)}
                  >
                    <PlayIcon />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={removeMotion.isPending}
                    aria-label={remove}
                    title={remove}
                    onClick={() =>
                      // Not mutate's own onSuccess, which a tab switched before the answer
                      // drops: the draft would keep the id, and Save would be refused.
                      void removeMotion.mutateAsync(motion.id).then(
                        () => onMotions((current) => withoutMotion(current, motion.id)),
                        // useRemoveMotion's onError tells of it.
                        () => {},
                      )
                    }
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </ControlGroup>
    </>
  );
}
