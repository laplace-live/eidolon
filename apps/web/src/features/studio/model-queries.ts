// Changes to her character models and her motions. Each answer goes into her list at once; then the
// list, her summary (which names her active model) and the status reload.
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { personasQuery, refreshSettings } from "@/components/settings-form/queries";
import {
  type CharacterModel,
  type CharacterModelPatch,
  type CharacterModels,
  call,
} from "@/lib/api";
import { characterModelsQuery } from "@/lib/character-models";
import { toastError } from "@/lib/feedback";
import { characterMotionsQuery } from "@/lib/motions";
import { statusQuery } from "@/lib/query";
import type { ModelUpload } from "./model-files";

function edit(
  queryClient: QueryClient,
  persona: string,
  change: (list: CharacterModels) => CharacterModels,
): void {
  queryClient.setQueryData(characterModelsQuery(persona).queryKey, (list) =>
    list === undefined ? list : change(list),
  );
}

const byId = (a: { readonly id: string }, b: { readonly id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** `model` in its place in her list, which the server sorts by id. */
function withModel(list: CharacterModels, model: CharacterModel): CharacterModels {
  const models = list.models.filter((each) => each.id !== model.id);
  models.push(model);
  models.sort(byId);
  return { ...list, models };
}

async function refresh(queryClient: QueryClient, persona: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: characterModelsQuery(persona).queryKey,
      exact: true,
    }),
    queryClient.invalidateQueries({ queryKey: personasQuery.queryKey, exact: true }),
    queryClient.invalidateQueries({ queryKey: statusQuery.queryKey }),
  ]);
}

/** Keeps a .p2lrt or .vrm as a new model of hers; it never becomes her active one by itself. */
export function useImportModel(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (upload: ModelUpload) =>
      call("POST /api/local/personas/:id/models", {
        params: { id: persona },
        query: { filename: upload.filename },
        body: upload.take(),
      }),
    onSuccess: async (model) => {
      edit(queryClient, persona, (list) => withModel(list, model));
      await refresh(queryClient, persona);
    },
    onError: toastError,
  });
}

/** Puts a new .p2lrt or .vrm in place of a model's, keeping what of its settings the new one still has. */
export function useReplaceModelFile(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ model, upload }: { model: string; upload: ModelUpload }) =>
      call("PUT /api/local/personas/:id/models/:model/file", {
        params: { id: persona, model },
        query: { filename: upload.filename },
        body: upload.take(),
      }),
    onSuccess: async (model) => {
      edit(queryClient, persona, (list) => withModel(list, model));
      await refresh(queryClient, persona);
    },
    onError: toastError,
  });
}

export function useUpdateModel(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ model, patch }: { model: string; patch: CharacterModelPatch }) =>
      call("PATCH /api/local/personas/:id/models/:model", {
        params: { id: persona, model },
        body: patch,
      }),
    onSuccess: async (model) => {
      edit(queryClient, persona, (list) => withModel(list, model));
      await refresh(queryClient, persona);
    },
    onError: toastError,
  });
}

/** Deletes a model; the server clears her appearance.model when it named it. */
export function useRemoveModel(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (model: string) =>
      call("DELETE /api/local/personas/:id/models/:model", { params: { id: persona, model } }),
    onSuccess: async (_answer, model) => {
      edit(queryClient, persona, (list) => ({
        active: list.active === model ? null : list.active,
        models: list.models.filter((each) => each.id !== model),
      }));
      queryClient.removeQueries({ queryKey: ["personas", persona, "model-file", model] });
      await Promise.all([
        refresh(queryClient, persona),
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
      ]);
    },
    onError: toastError,
  });
}

/** Makes a model the one she shows, or with null none, through her appearance.model. */
export function useActivateModel(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (model: string | null) =>
      call("PUT /api/local/settings", {
        body: { scope: "persona", persona, values: { "appearance.model": model } },
      }),
    onSuccess: async (response, model) => {
      // Cleared, hers can leave the environment's model active: the list reloaded says which.
      if (model !== null) edit(queryClient, persona, (list) => ({ ...list, active: model }));
      await Promise.all([
        refreshSettings(queryClient, persona, response),
        refresh(queryClient, persona),
      ]);
    },
    onError: toastError,
  });
}

/** A motion's file to keep, as the server's POST takes it. */
export interface MotionUpload {
  readonly filename: string;
  readonly file: Blob;
}

/** Keeps a .vrma as a motion of hers; it plays in no pool by itself. */
export function useImportMotion(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ filename, file }: MotionUpload) =>
      call("POST /api/local/personas/:id/motions", {
        params: { id: persona },
        query: { filename },
        body: file,
      }),
    onSuccess: (motion) => {
      queryClient.setQueryData(characterMotionsQuery(persona).queryKey, (list) =>
        list === undefined
          ? list
          : [...list.filter(({ id }) => id !== motion.id), motion].sort(byId),
      );
      // Not awaited: a multi-file import would wait out a refresh of her list after each file.
      void queryClient.invalidateQueries({
        queryKey: characterMotionsQuery(persona).queryKey,
        exact: true,
      });
    },
  });
}

/** Deletes a motion; the server takes it out of her models' pools. */
export function useRemoveMotion(persona: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (motion: string) =>
      call("DELETE /api/local/personas/:id/motions/:motion", { params: { id: persona, motion } }),
    onSuccess: async (_answer, motion) => {
      queryClient.setQueryData(characterMotionsQuery(persona).queryKey, (list) =>
        list?.filter(({ id }) => id !== motion),
      );
      queryClient.removeQueries({ queryKey: ["personas", persona, "motion-file", motion] });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: characterMotionsQuery(persona).queryKey,
          exact: true,
        }),
        refresh(queryClient, persona),
      ]);
    },
    onError: toastError,
  });
}
