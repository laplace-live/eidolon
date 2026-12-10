import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Asset } from "expo-asset";
import { File, type FileHandle, FileMode } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { WebView } from "react-native-webview";
import { call, stream } from "@/lib/api";
import { loadCallMotions } from "@/lib/motions";
import { base64Of } from "~/lib/base64";
import { onStageMessage } from "~/lib/call/stage-bus";
import { cachedStream } from "~/lib/files";
import { activeHostId } from "~/lib/subspace/hosts";
import type { FromApp, ToApp } from "../../stage/protocol";

// The avatar stage page: the SDK's stage in one HTML file (scripts/build-stage.mts).
const PAGE = require("../../assets/stage.html");
/**
 * Where the page says it is. Opened as a file its origin is opaque, and WebKit lets a worker of an
 * opaque origin read no Blob: every texture then fails to decode. Nothing is ever fetched from it.
 */
const ORIGIN = "https://stage.eidolon.invalid/";
/**
 * A model crosses into the page in pieces read off its file: a 3D one runs past a hundred
 * megabytes, which neither side should hold as one string.
 */
const CHUNK_BYTES = 384 * 1024;
/** How many pieces may be on their way into the page at once. */
const IN_FLIGHT = 8;

export type StageState = "loading" | "shown" | "failed";

/** Her active model's file on this phone and its settings, read as the stage opens. */
function useModel(persona: string) {
  return useQuery({
    queryKey: ["stage-model", activeHostId(), persona],
    queryFn: async () => {
      const list = await call("GET /api/local/personas/:id/models", { params: { id: persona } });
      const meta = list.models.find((model) => model.id === list.active);
      if (meta === undefined) return null;
      const uri = await cachedStream("models", meta.sha256, meta.size, () =>
        stream("GET /api/local/personas/:id/models/:model/file", {
          params: { id: persona, model: meta.id },
          query: { sha256: meta.sha256 },
        }),
      );
      return { meta, uri };
    },
    staleTime: 0,
  });
}

/**
 * Her avatar, drawn by the SDK's stage inside a WebView and moved by the call: its events steer
 * her face and gaze, and the loudness the server sends beside her audio moves her mouth.
 */
export function AvatarStage({
  persona,
  style,
  onState,
}: {
  persona: string;
  style?: StyleProp<ViewStyle>;
  onState?(state: StageState, detail?: string): void;
}) {
  // The class's type parameter defaults to undefined, which intersects its props into never.
  const view = useRef<WebView<object>>(null);
  const [page, setPage] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const model = useModel(persona);
  const queryClient = useQueryClient();
  const flight = useRef<{ sent: number; got: number; wake: (() => void) | null }>({
    sent: 0,
    got: 0,
    wake: null,
  });
  const told = useRef(onState);
  told.current = onState;

  useEffect(() => {
    let on = true;
    Asset.fromModule(PAGE)
      .downloadAsync()
      .then((asset) => new File(asset.localUri ?? asset.uri).text())
      .then((html) => {
        if (on) setPage(html);
      })
      .catch((error: unknown) => told.current?.("failed", String(error)));
    return () => {
      on = false;
    };
  }, []);

  const post = useCallback(
    (message: FromApp) => view.current?.postMessage(JSON.stringify(message)),
    [],
  );

  // The model goes in once the page is up and its file is here.
  const loaded = model.data;
  useEffect(() => {
    if (!ready || loaded === undefined) return;
    if (loaded === null) {
      told.current?.("failed", "no model");
      return;
    }
    let on = true;
    /** Sends a file's pieces as `read` gives them; false once a newer model took the page. */
    const send = async (size: number, read: (at: number) => Promise<Uint8Array>) => {
      for (let at = 0; at < size; at += CHUNK_BYTES) {
        // The page says as each piece lands: pieces sent faster than it reads them would pile
        // up in the WebView, a hundred megabytes of them at twice their size.
        if (flight.current.sent - flight.current.got >= IN_FLIGHT) {
          await new Promise<void>((resolve) => {
            flight.current.wake = resolve;
          });
        }
        const data = base64Of(await read(at));
        // A newer model may have taken the page meanwhile: this piece would land in its bytes.
        if (!on) return false;
        flight.current.sent += 1;
        post({ t: "chunk", at, data });
      }
      return true;
    };
    void (async () => {
      // Loaded here, not in the model's query: its structural sharing can't compare bytes, so each
      // refetch would make new data and send her model again. Nor in the effect's own scope: its
      // cleanup keeps that scope, and every file with it, until she hangs up.
      const motions = loadCallMotions(queryClient, persona, loaded.meta);
      let handle: FileHandle | null = null;
      try {
        // Throws when the file has gone since the query found it: a cache the system cleared.
        const file = new File(loaded.uri).open(FileMode.ReadOnly);
        handle = file;
        flight.current = { sent: 0, got: 0, wake: null };
        post({ t: "model", meta: loaded.meta });
        if (!(await send(loaded.meta.size, () => file.readBytes(CHUNK_BYTES)))) return;
      } catch (error) {
        told.current?.("failed", String(error));
        return;
      } finally {
        handle?.close();
      }
      // After her model, so a motion slow to load never holds her up.
      const list = await motions;
      if (!on) return;
      post({ t: "motions", motions: list.map(({ id, bytes }) => ({ id, size: bytes.length })) });
      for (const { bytes } of list) {
        if (!(await send(bytes.length, async (at) => bytes.subarray(at, at + CHUNK_BYTES)))) return;
      }
    })();
    return () => {
      on = false;
      // A send waiting on the page ends here, and closes the file.
      flight.current.wake?.();
    };
  }, [ready, loaded, post, queryClient, persona]);

  useEffect(() => {
    if (!ready) return;
    return onStageMessage((message) => post(message));
  }, [ready, post]);

  useEffect(() => {
    if (model.isError) told.current?.("failed", String(model.error));
  }, [model.isError, model.error]);

  if (page === null) return <View style={style} />;
  return (
    <WebView<object>
      ref={view}
      testID="avatar-stage"
      source={{ html: page, baseUrl: ORIGIN }}
      originWhitelist={["*"]}
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      // The page is the app's own file and reaches no network: it has nothing to navigate to.
      onShouldStartLoadWithRequest={(request) =>
        request.url === ORIGIN || request.url === "about:blank"
      }
      onMessage={(event) => {
        let message: ToApp;
        try {
          message = JSON.parse(event.nativeEvent.data) as ToApp;
        } catch {
          return;
        }
        if (message.t === "ready") setReady(true);
        else if (message.t === "got") {
          flight.current.got += 1;
          flight.current.wake?.();
          flight.current.wake = null;
        } else if (message.t === "shown") told.current?.("shown");
        else if (message.t === "error") told.current?.("failed", message.message);
      }}
      onError={(event) => told.current?.("failed", event.nativeEvent.description)}
      style={[{ backgroundColor: "transparent" }, style]}
      containerStyle={{ backgroundColor: "transparent" }}
    />
  );
}
