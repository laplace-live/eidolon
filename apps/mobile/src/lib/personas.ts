import type { ParticipantId } from "@eidolon/chat";
import { useQuery } from "@tanstack/react-query";
import { personasQuery } from "@/components/settings-form/queries";
import type { PersonaSummary } from "@/lib/api";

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
  const { data } = useQuery({ ...personasQuery, staleTime: 30_000 });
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

/** A chat's title: its own, else the names of who is in it. */
export function chatTitle(
  chat: { readonly title: string | null; readonly participants: readonly ParticipantId[] },
  personas: Personas,
): string {
  return chat.title ?? chat.participants.map((id) => personas.name(id)).join(", ");
}
