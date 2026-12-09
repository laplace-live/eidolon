// Her VRM models' motions as the pages read them: her own through the cache, the ones the app
// bundles by the ids the server's BUILT_IN_MOTIONS names, and the pools a model plays, the owner's
// and the bundled defaults for each category left out. NOTICE credits the bundled ones.

import type { AvatarMotion, MotionCategory } from "@laplace.live/eidolon-sdk/avatar";
import { type QueryClient, queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import chatvrmIdle from "@/assets/motions/chatvrm-idle.vrma?url";
import staystillIdle06 from "@/assets/motions/staystill-idle-06.vrma?url";
import staystillIdle21 from "@/assets/motions/staystill-idle-21.vrma?url";
import { type BuiltInMotion, bytes, type CharacterModel, type CharacterMotion, call } from "./api";

export interface BundledMotion {
  readonly url: string;
  /** Whose it is. */
  readonly credit: string;
  /** The pools it plays in where the owner chose none. */
  readonly categories: readonly MotionCategory[];
}

/** In BUILT_IN_MOTIONS' order; Studio's BUNDLED_MOTION_NAMES names them. */
export const BUNDLED_MOTIONS: Readonly<Record<BuiltInMotion, BundledMotion>> = {
  "chatvrm-idle": {
    url: chatvrmIdle,
    credit: "pixiv ChatVRM",
    categories: ["idle"],
  },
  "staystill-idle-21": {
    url: staystillIdle21,
    credit: "StayStill",
    categories: ["idle"],
  },
  "staystill-idle-06": {
    url: staystillIdle06,
    credit: "StayStill",
    categories: ["idle"],
  },
};

/** The bundled motion `id`; null for none. */
export function bundledMotion(id: string): BundledMotion | null {
  const bundled: Readonly<Record<string, BundledMotion>> = BUNDLED_MOTIONS;
  return Object.hasOwn(bundled, id) ? (bundled[id] ?? null) : null;
}

/** Category → the bundled motions its pool plays while the owner chose none. */
export const DEFAULT_POOLS: Readonly<Record<string, readonly string[]>> = (() => {
  const pools: Record<string, string[]> = {};
  for (const [id, { categories }] of Object.entries(BUNDLED_MOTIONS) as [string, BundledMotion][]) {
    for (const category of categories) pools[category] = [...(pools[category] ?? []), id];
  }
  return pools;
})();

type Pools = Readonly<Record<string, readonly string[]>>;

/**
 * The pools a VRM model plays: the owner's, and the bundled defaults for each category left out;
 * none for a model of another kind.
 */
export function poolsOf(model: Pick<CharacterModel, "kind" | "motions">): Pools {
  return model.kind === "vrm" ? { ...DEFAULT_POOLS, ...model.motions } : {};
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
      const response = await fetch(bundled.url, { signal });
      if (!response.ok) throw new Error(`Motion ${id} answered ${response.status}`);
      return response.arrayBuffer();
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

/** The motions a stage plays for `pools`, read now; one that won't load is left out. */
export async function loadPoolMotions(
  queryClient: QueryClient,
  persona: string,
  pools: Pools,
): Promise<AvatarMotion[]> {
  const ids = poolMotionIds(pools);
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
