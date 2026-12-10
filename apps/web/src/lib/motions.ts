// Her VRM models' motions as the pages read them, the phone app's call included: her own through
// the cache, and the bundled ones by the ids the server's BUILT_IN_MOTIONS names, their files from
// bundled-motions.ts. The pools a model plays are in motion-pools.ts.

import { type AvatarMotion, REACTIONS, STANCES } from "@laplace.live/eidolon-sdk/avatar";
import { type QueryClient, queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { bundledMotionFile } from "@/lib/bundled-motions";
import { type BuiltInMotion, bytes, type CharacterModel, type CharacterMotion, call } from "./api";
import { type Pools, poolsOf } from "./motion-pools";

export interface BundledMotion {
  /** Whose it is. */
  readonly credit: string;
}

/** In BUILT_IN_MOTIONS' order; Studio's BUNDLED_MOTION_NAMES names them. */
export const BUNDLED_MOTIONS: Readonly<Record<BuiltInMotion, BundledMotion>> = {
  "chatvrm-idle": { credit: "pixiv ChatVRM" },
  "staystill-idle-21": { credit: "StayStill" },
  "staystill-idle-06": { credit: "StayStill" },
};

/** The bundled motion `id`; null for none. */
export function bundledMotion(id: string): BundledMotion | null {
  const bundled: Readonly<Record<string, BundledMotion>> = BUNDLED_MOTIONS;
  return Object.hasOwn(bundled, id) ? (bundled[id] ?? null) : null;
}

/** Her motions, which her VRM models' pools draw on beside the bundled ones. */
export function characterMotionsQuery(persona: string) {
  return queryOptions({
    queryKey: ["personas", persona, "motions"],
    queryFn: ({ signal }) =>
      call("GET /api/local/personas/:id/motions", { params: { id: persona }, signal }),
  });
}

/** How long a motion's file stays cached once nothing plays it: the stage keeps its own copy. */
const FILE_GC_MS = 60_000;

/**
 * Motion `id`'s file: a bundled one's, or hers in `library` by its sha256, which a key never
 * outlives; null when neither has it.
 */
function motionFileQuery(persona: string, id: string, library: readonly CharacterMotion[]) {
  const bundled = bundledMotion(id);
  const own = bundled === null ? library.find((motion) => motion.id === id) : undefined;
  if (bundled === null && own === undefined) return null;
  return queryOptions({
    queryKey:
      bundled !== null
        ? ["bundled-motion", id]
        : ["personas", persona, "motion-file", id, own?.sha256 ?? ""],
    queryFn: async ({ signal }) => {
      if (bundled === null) {
        return bytes("GET /api/local/personas/:id/motions/:motion/file", {
          params: { id: persona, motion: id },
          query: { sha256: own?.sha256 ?? "" },
          signal,
        });
      }
      return bundledMotionFile(id as BuiltInMotion, signal);
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: FILE_GC_MS,
  });
}

const views = new WeakMap<ArrayBuffer, Uint8Array>();

/** A file's bytes as a stage takes them, the same view each time, so it crosses to a stage once. */
function viewOf(file: ArrayBuffer): Uint8Array {
  let view = views.get(file);
  if (view === undefined) {
    view = new Uint8Array(file);
    views.set(file, view);
  }
  return view;
}

/** Each motion `pools` names, once. */
export function poolMotionIds(pools: Pools): string[] {
  return [...new Set(Object.values(pools).flat())];
}

/**
 * Motions `motions` of persona `persona`'s, or bundled, as a stage takes them once their files load,
 * and whether any is still on its way; one that won't load is left out, and with no persona, all are.
 */
export function useMotionFiles(
  persona: string | undefined,
  motions: readonly string[],
): { readonly motions: AvatarMotion[]; readonly pending: boolean } {
  const ids = persona === undefined ? [] : motions;
  const listed = ids.some((id) => bundledMotion(id) === null);
  const library = useQuery({ ...characterMotionsQuery(persona ?? ""), enabled: listed });
  const wanted = ids.flatMap((id) => {
    const query = motionFileQuery(persona ?? "", id, library.data ?? []);
    return query === null ? [] : [{ id, query }];
  });
  const files = useQueries({ queries: wanted.map(({ query }) => query) });
  return {
    motions: wanted.flatMap(({ id }, index) => {
      const file = files[index]?.data;
      return file === undefined ? [] : [{ id, bytes: viewOf(file) }];
    }),
    pending: (listed && library.isPending) || files.some((file) => file.isPending),
  };
}

/**
 * Her desktop companion's stances and reactions, which no call plays: on one model 15 of its 31
 * motions, 4.2 of 7.5 MB, that a call would otherwise read and parse as it starts.
 */
const COMPANION_ONLY: ReadonlySet<string> = new Set([...STANCES, ...REACTIONS]);

/** What her stage plays on a call with `model`, read now; a motion that won't load is left out. */
export async function loadCallMotions(
  queryClient: QueryClient,
  persona: string,
  model: Pick<CharacterModel, "kind" | "motions">,
): Promise<AvatarMotion[]> {
  const ids = poolMotionIds(
    Object.fromEntries(
      Object.entries(poolsOf(model)).filter(([category]) => !COMPANION_ONLY.has(category)),
    ),
  );
  if (ids.length === 0) return [];
  const listed = ids.some((id) => bundledMotion(id) === null);
  const library = listed
    ? await queryClient.query(characterMotionsQuery(persona)).catch(() => [])
    : [];
  const loaded = await Promise.all(
    ids.map(async (id): Promise<AvatarMotion | null> => {
      const query = motionFileQuery(persona, id, library);
      if (query === null) return null;
      try {
        return { id, bytes: viewOf(await queryClient.query(query)) };
      } catch {
        return null;
      }
    }),
  );
  return loaded.filter((motion) => motion !== null);
}
