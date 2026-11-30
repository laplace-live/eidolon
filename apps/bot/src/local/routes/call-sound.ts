// /api/local/personas/:id/call-sound: what her calls play while they ring, and her own file for it.
// PUT settings' call.sound picks a bundled sound or none; an upload picks her file.
import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { personaHomeDir, readSettingsLayers } from "@eidolon/config";
import { readBytes } from "../../responses.ts";
import { MAX_CALL_SOUND_BYTES } from "../api.ts";
import {
  AUDIO_EXTENSIONS,
  CALL_SOUND_STEM,
  callSoundState,
  callSoundValue,
  findCallSound,
  sniffAudio,
} from "../call-sound.ts";
import { editPersonaYaml, personaRefusal, setDotted, writeFailure } from "../personas.ts";
import { imageResponse, localError, localJson, NO_STORE } from "../responses.ts";
import { reinstallSettings } from "../restart.ts";
import type { LocalApp, LocalRouteSpec } from "../router.ts";
import { userFolder, writeDataFile } from "../write.ts";

const noFile = () => localError(404, "not-found", "She has no calling sound of her own");

/** A route on persona `:id`, run only for a persona that exists. */
function forPersona(
  handler: (request: Request, id: string) => Response | Promise<Response>,
): LocalRouteSpec["handler"] {
  return (request, { params }) => {
    const id = params.id as string;
    return personaRefusal(id) ?? handler(request, id);
  };
}

/** Her calling sound files in `folder`, the user's copy alone. */
function removeFiles(folder: string, keep?: string): void {
  if (!userFolder(folder)) return;
  for (const extension of AUDIO_EXTENSIONS) {
    const name = `${CALL_SOUND_STEM}${extension}`;
    if (name !== keep) rmSync(join(folder, name), { force: true });
  }
}

export function callSoundRoutes(app: LocalApp): LocalRouteSpec[] {
  /** Writes her call.sound, or with null takes it out; the 4xx a write refused answers. */
  const setSound = (id: string, value: "own" | null): Response | null => {
    try {
      editPersonaYaml(id, (tree) => setDotted(tree, "call.sound", value));
    } catch (error) {
      return writeFailure(error);
    }
    reinstallSettings(app);
    return null;
  };

  return [
    {
      route: "GET /api/local/personas/:id/call-sound",
      handler: forPersona((_request, id) => localJson(200, callSoundState(id))),
    },
    {
      route: "GET /api/local/personas/:id/call-sound/file",
      handler: forPersona(async (_request, id) => {
        const file = findCallSound(id);
        if (file === null) return noFile();
        // Typed by the bytes, never by the name.
        const bytes = await readFile(file.path);
        const audio = sniffAudio(bytes);
        if (audio === null) {
          return localError(415, "unsupported-media-type", "Her calling sound isn't audio");
        }
        return imageResponse(bytes, audio.type, { "cache-control": NO_STORE });
      }),
    },
    {
      route: "PUT /api/local/personas/:id/call-sound/file",
      handler: forPersona(async (request, id) => {
        const bytes = await readBytes(request, MAX_CALL_SOUND_BYTES);
        if (bytes === null) {
          return localError(413, "payload-too-large", "A calling sound may be 5 MB at most");
        }
        const audio = sniffAudio(bytes);
        if (audio === null) {
          return localError(
            415,
            "unsupported-media-type",
            "Upload an MP3, AAC, M4A, Ogg, WAV, FLAC or WebM sound",
          );
        }
        // The setting first: a persona.yaml that doesn't read refuses the upload, file and all.
        const refused = setSound(id, "own");
        if (refused !== null) return refused;
        const folder = personaHomeDir(id);
        const name = `${CALL_SOUND_STEM}${audio.extension}`;
        try {
          writeDataFile(join(folder, name), bytes);
        } catch (error) {
          return writeFailure(error);
        }
        // Exactly one: the new file replaces any of another type.
        removeFiles(folder, name);
        return localJson(200, callSoundState(id));
      }),
    },
    {
      route: "DELETE /api/local/personas/:id/call-sound/file",
      handler: forPersona((_request, id) => {
        const file = findCallSound(id);
        if (file === null) return noFile();
        if (file.source === "template") {
          return localError(409, "template-file", "This sound ships with Eidolon and stays");
        }
        removeFiles(dirname(file.path));
        // Only her own: the environment's value is the default for every persona. A template's
        // file, still there, keeps it hers.
        const setting = readSettingsLayers(id).values.get("CALL_SOUND");
        const own = setting?.source === "persona" && callSoundValue(setting.value ?? "") === "own";
        if (own && findCallSound(id) === null) {
          const refused = setSound(id, null);
          if (refused !== null) return refused;
        }
        return localJson(200, callSoundState(id));
      }),
    },
  ];
}
