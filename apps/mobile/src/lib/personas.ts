import type { ParticipantId } from "@eidolon/chat";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { call, type PersonaSummary } from "@/lib/api";

export const personasQuery = queryOptions({
  queryKey: ["personas"],
  queryFn: ({ signal }) => call("GET /api/local/personas", { signal }),
  staleTime: 30_000,
});

export const statusQuery = queryOptions({
  queryKey: ["status"],
  queryFn: ({ signal }) => call("GET /api/local/status", { signal }),
  refetchInterval: 10_000,
});

/** What a persona is called in a chat: her short name, or her name where she has none. */
export function nameOf(persona: Pick<PersonaSummary, "name" | "shortName">): string {
  return persona.shortName.trim() || persona.name;
}

export interface Personas {
  readonly list: readonly PersonaSummary[];
  readonly active: string | null;
  get(id: ParticipantId): PersonaSummary | undefined;
  /** Her name, or her id while the list hasn't come. */
  name(id: ParticipantId): string;
}

export function usePersonas(): Personas {
  const { data } = useQuery(personasQuery);
  const list = data?.personas ?? [];
  const get = (id: ParticipantId) => list.find((persona) => persona.id === id);
  return {
    list,
    active: data?.active ?? null,
    get,
    name: (id) => {
      const persona = get(id);
      return persona ? nameOf(persona) : id;
    },
  };
}
