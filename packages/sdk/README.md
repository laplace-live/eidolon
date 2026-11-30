# `@laplace.live/eidolon-sdk`

Browser TypeScript and React client SDK for [LAPLACE Eidolon](https://github.com/laplace-live/eidolon):

- **`@laplace.live/eidolon-sdk`** — `EidolonClient` (SmallWebRTC + 24 kHz PCM capture + typed RTVI events), `/api/ice-servers` and `/api/memories` clients, stateless `/api/chat/*` NDJSON streaming, window construction, Web Locks coordination, `BrowserChatStore` persistence contract, Fish Audio delivery-cue markup parser, and post-utterance wait watchdog.
- **`@laplace.live/eidolon-sdk/react`** — `EidolonClientProvider`, `EidolonClientAudio`, `useEidolonClient`, `useEidolonTransportState`, `useEidolonMicControl`, `useEidolonMediaState`, `useEidolonMediaTrack`, `useEidolonEvent`, `useEidolonConversation`, `useEidolonAudioLevel`, `useEidolonMicDevices`, `useEidolonNetworkInfo`, and `useEidolonWatchdog`.
- **`@laplace.live/eidolon-sdk/avatar`** — draws a persona's 2D PSD2Live (`.p2lrt`) or 3D VRM 0.x/1.0 (`.vrm`) model in an `OffscreenCanvas` worker (WebGL 1 for PSD2Live; WebGPU with automatic WebGL 2 fallback for VRM) and moves it with a call: `AvatarStage` (`hitTest`, `alphaAt`), `loadAvatarModel`, `terminateCanvasWorker`, `loadPsd2liveModel`, `inspectPsd2liveRig`, `loadVrmModel`, `inspectVrm`, `resolveSetup`, the direction reducer `direct` / `directionOf` (mood from her cues, speaking, listening, gestures), `moodTags`, `MouthMeter` (lip sync from the bot track), and the framing helpers `bustBox`, `companionBox` and `viewFor`. It ships PSD2Live's runtime as `dist/avatar/wasm/p2l_runtime.wasm`, its stage worker as `dist/avatar/worker-entry.js`, and renders VRM models with `@pixiv/three-vrm/nodes` and `three/webgpu`.

## Install

```bash
pnpm add @laplace.live/eidolon-sdk
```

React bindings require `react >= 18` when importing `@laplace.live/eidolon-sdk/react`.

`loadAvatarModel` runs PSD2Live and VRM models off the main thread in a dedicated `OffscreenCanvas`
module `Worker` (`dist/avatar/worker-entry.js`) with single-packet frame coalescing, while
`loadPsd2liveModel` and `loadVrmModel` accept `CanvasSurface` (`HTMLCanvasElement |
OffscreenCanvas`). `.p2lrt` uses WebGL 1; `.vrm` uses `WebGPURenderer` (`three/webgpu`, with
automatic WebGL 2 fallback and a `forceWebGL` escape hatch) and `MToonNodeMaterial`
(`@pixiv/three-vrm/nodes`), `renderer.compileAsync` shader warm-up, 2 MiB strip-chunked WebGPU
texture uploads that close `ImageBitmap`s immediately, dithered `maskNode` `LAPLACE_outfit` fades,
and a lazy 1×1 `RenderTarget` + `readRenderTargetPixelsAsync` for `alphaAt` (`AvatarModel.hitTest`
returns `string | null | Promise<string | null>`, `AvatarModel.alphaAt` returns
`number | Promise<number>`, and `AvatarStage.hitTest(clientX, clientY)` resolves to
`Promise<string | null>`). The page's CSP must allow `'wasm-unsafe-eval'` in `script-src` and
`'self'` in `worker-src` (plus `blob:` for Draco-compressed VRM meshes). Bundlers that resolve
`new URL("…", import.meta.url)` (Vite, webpack 5) ship `worker-entry.js`, PSD2Live's runtime and
Draco's decoder by themselves; elsewhere, pass PSD2Live's URL, bytes or compiled module as
`runtime`.

## Which bot to point it at

A bot in production mode (`pnpm dev` or `pnpm start` in an Eidolon checkout, or its Docker
image) answers every origin unless `PIPECAT_ALLOWED_ORIGINS` narrows it. Eidolon's local app
(`pnpm app`, `pnpm local`, or the `eidolon` command) refuses other sites' API calls with a
403 until `EIDOLON_LOCAL_ALLOWED_ORIGINS` lists your site's origin, such as
`http://localhost:3000`; restart it after setting that. Text chats also need `EIDOLON_CHAT_SECRET`
set on the bot; without it the chat probe reports `"off"`.

## Voice call quick start

```tsx
import { EidolonClient } from "@laplace.live/eidolon-sdk";
import {
  EidolonClientAudio,
  EidolonClientProvider,
  useEidolonClient,
  useEidolonConversation,
  useEidolonTransportState,
} from "@laplace.live/eidolon-sdk/react";
import { useEffect, useState } from "react";

function CallControls({ baseUrl }: { baseUrl: string }) {
  const client = useEidolonClient();
  const state = useEidolonTransportState();
  const { messages } = useEidolonConversation();

  const dial = async () => {
    await client.refreshIceServers(baseUrl);
    await client.connect({
      endpoint: `${baseUrl}/api/offer`,
      requestData: { audioQuality: "medium" },
    });
  };

  return (
    <div>
      <button type="button" onClick={() => void dial()}>
        Call ({state})
      </button>
      <button type="button" onClick={() => void client.disconnect()}>
        Hang Up
      </button>
      <pre>{JSON.stringify(messages, null, 2)}</pre>
    </div>
  );
}

export function App() {
  // EidolonClient reads `window` when constructed: create it in the browser, never while server rendering.
  const [client, setClient] = useState<EidolonClient | null>(null);
  useEffect(() => setClient(new EidolonClient()), []);
  if (client === null) return null;
  return (
    <EidolonClientProvider client={client}>
      <CallControls baseUrl="http://127.0.0.1:7860" />
      <EidolonClientAudio />
    </EidolonClientProvider>
  );
}
```

## Avatar quick start

```ts
import {
  AvatarStage,
  bustBox,
  direct,
  directionOf,
  type DirectionEvent,
  directionState,
  loadAvatarModel,
  MouthMeter,
  resolveSetup,
} from "@laplace.live/eidolon-sdk/avatar";

const stage = new AvatarStage(canvas, { onError: () => showHerPicture() });
const model = await loadAvatarModel(canvas, new Uint8Array(await modelResponse.arrayBuffer()));
stage.show(model, resolveSetup(model.inventory));
const character = model.bounds(null);
if (character !== null) stage.frame(bustBox(model.bounds("HitAreaHead"), character));

// Each call event goes through direct(), with a tick every 100 ms; the stage follows the latest.
let state = directionState();
const step = (event: DirectionEvent) => {
  state = direct(state, event);
  stage.direct(directionOf(state));
};
client.on("botStartedSpeaking", () => step({ type: "bot-started-speaking", at: performance.now() }));
setInterval(() => step({ type: "tick", at: performance.now() }), 100);

// Her mouth follows the bot's track; make the AudioContext in the click that starts the call.
stage.mouth(new MouthMeter(botTrack, { context: audioContext }));
```

## License

AGPL-3.0-only. See [LICENSE](./LICENSE).

The avatar entry includes PSD2Live's web player, ported to TypeScript, and its runtime, both MIT:
see [LICENSE-psd2live](./LICENSE-psd2live) and [THIRD_PARTY.md](./THIRD_PARTY.md).
