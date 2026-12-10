# Subspace (亚空间)

Subspace connects LAPLACE Eidolon Desktop, the local web app (`@laplace.live/eidolon`), and future
mobile clients to a remote Eidolon server. Instead of merging conversations across hosts, switching
the active host in the sidebar targets the entire UI — Home, Call, Studio, Chats, Tasks, Jobs,
Usage, and server Settings — at that remote instance (`activeHostId` in `<data home>/subspace/servers.json`).
When a remote server is active, every conversation row in the sidebar shows an orbit badge
(`data-subspace-chat`).

## Connection modes

- **Unified Sharing & Automatic Relay Fallback:** Generating a pairing link in Desktop/Web or via `pnpm laplace-pair` listens on the Direct Network (`ws://<host>:<port>/v1/subspace`, suited for LAN or Tailscale) and, whenever signed in to a Subspace Relay account (`https://id.laplace.live` or a self-hosted relay), also connects to the Relay in the background and embeds both `endpoint` and `relay` in the pairing code. Already-paired Direct clients receive the host's Relay metadata in `e2ee_authenticated` once the host signs in. Clients try Direct first (~2.5 s open timeout) and fall back seamlessly to the Relay when off-network or blocked. In the macOS desktop app, LAN endpoints require **System Settings → Privacy & Security → Local Network** permission for `LAPLACE Eidolon`.
- **Direct Only & Relay Only:** Headless/CLI pairing supports `--relay` for Relay-only links without advertising a local IP, and `@eidolon/subspace` continues to accept explicit `mode: "direct"` or `mode: "relay"`. Through `apps/relay` (`@eidolon/relay`), run locally with `pnpm relay` or deployed as `ghcr.io/laplace-live/eidolon-relay` from [`apps/relay/Dockerfile`](../apps/relay/Dockerfile) via [`.github/workflows/relay.yml`](../.github/workflows/relay.yml) (default relay: `https://eidolon-relay.vrp.moe`, configured via `subspace.relayUrl` / `EIDOLON_SUBSPACE_RELAY_URL`), users authenticate via RFC 8628 device authorization against `https://id.laplace.live` (`subspace.authUrl` / `EIDOLON_SUBSPACE_AUTH_URL`, or auto-discovered from a custom relay's `/healthz`), exchange their session at `/api/auth/token` for short-lived JWTs, and splice opaque binary WebSocket frames (`SubspaceHost` ↔ Relay ↔ `SubspaceClient`) without storing accounts or seeing plaintext payloads.

## End-to-end encryption & multiplexing (`packages/subspace`)

`packages/subspace` (`@eidolon/subspace`) implements the transport, pairing store, UDP call
bridge, and host/client manager. The WebCrypto-only wire protocol under
`packages/subspace/src/protocol/` has zero `node:*` imports so browser and React Native apps can
share it verbatim:

1. **Pairing link / QR:** `eidolon://pair?code=<base64url>` embeds the host's pinned X25519
   public key, endpoint or `relayHostId`, display name, expiry timestamp, and a single-use pairing
   ticket.
2. **Handshake:** Dual-DH X25519 key exchange (`e2ee_hello` / `e2ee_ready`) verified against the
   pinned host public key, deriving directional 256-bit AES-GCM keys, 4-byte IV prefixes, and a
   channel-bound `authBinding` via HKDF-SHA-256 over the handshake transcript.
3. **Framing & mux:** Strictly monotonic 64-bit sequence numbers prevent replay/reordering;
   concurrent `MuxEndpoint` streams carry HTTP/NDJSON requests (`REQ_*`, `RES_*`, `REQ_ABORT`),
   keepalive `PING`/`PONG`, and `CALL_UDP_*` datagrams.
4. **SmallWebRTC audio bridge (`webrtc-bridge.ts`):** Rewrites remote `/api/offer` SDP answers and
   bridges UDP packets between loopback sockets and `MuxEndpoint` `CALL_UDP_*` channels so voice
   calls work even behind strict symmetric NATs.

The client half, `packages/subspace/src/tunnel/`, has no `node:*` imports either, and the phone
bundles it ([mobile.md](mobile.md#connecting)). The computer pairs with the same `pairDevice` on
`ws` sockets, and its `SubspaceClient` keeps the tunnel up with the same `TunnelClient`, adding the
local proxy, the UDP call bridges, and the `PATCH /api/offer` probe that follows a Direct call
through a tunnel drop.

## Local proxy & desktop isolation

- **Proxy bypass:** Requests to `/api/local/session`, `/api/local/subspace*`, `/api/local/ui*` (the
  app's look, layout and mods, [web-app.md](web-app.md#the-look)), or carrying `X-Eidolon-Target: local` always
  execute against the local computer, and the first three refuse a remote peer
  (`apps/bot/src/local/extension.ts`).
- **Desktop shell safety:** The Electron forwarder passes `X-Eidolon-Target: local` for quit checks
  and version probes; remote `POST /api/local/restart` replies tag `X-Eidolon-Subspace: remote` so
  the shell does not treat a remote restart as a local backend restart; `GET /api/local/tasks`
  carries `X-Eidolon-Subspace-Host` so `TaskWatch` resets its notification baseline cleanly across
  host switches; and `RouteError` offers direct local recovery actions when an active remote server
  is unreachable.

## Push notifications

A paired phone hears of her replies and tasks while its app is closed. The computer decides what to
tell and seals it for that phone; the Relay, Apple and Google carry ciphertext.

- **Registration (`apps/bot/src/local/routes/push.ts`):** Through its tunnel the phone sends
  `PUT /api/local/push` with `{platform, token, environment?, keyB64, locale, previews}`: `ios` or
  `android`, its APNs device token in hex or its FCM registration token, APNs's `sandbox` or
  `production` on iOS, 32 random bytes of its own in base64, `en` or `zh-Hans`, and whether a
  notice may carry her words. The answer is `{ok, relay}`, `relay` saying whether this computer is
  signed in to a Relay account. The registration belongs to the Subspace grant the tunnel
  authenticated as, which the host hands the route beside the request and no header can claim, so
  any other caller gets `403 forbidden`. It is kept in `<data home>/subspace/push.json` (0600), one
  a grant, until `DELETE /api/local/push` or the grant's revoke.
- **Notifier (`apps/bot/src/local/push/notifier.ts`):** The local server follows the chats' log
  and the tasks' snapshots by the desktop app's notification rules: a new reply of hers outside a
  call, in a group chat too, and a task that newly waits on the owner or ended. Each notice waits
  8 s (`PUSH_DELAY_MS`) and is dropped when the reply was read meanwhile
  (`POST /api/local/chats/:id/read`, which an open chat sends while its page is in front) or the
  task's wait was answered, so the phone stays quiet for what the owner is looking at. A notice is
  `PushNotice` (`apps/bot/src/local/api.ts`): JSON with a `title` and `body` ready to show in the
  phone's language, and the chat and seq, or the task, to open. With `previews: false` it names her
  or the group chat and says only "New message", "A task needs you" or "A task finished".
- **Sealing (`apps/bot/src/local/push/seal.ts`):** AES-256-GCM under the phone's key, a random
  12-byte nonce, and `eidolon-push-v1` as additional data; the wire value `e` is base64 of
  `nonce || ciphertext || tag`.
- **Relay gateway (`apps/relay/src/push.ts`):** The host sends
  `push_send {id, grantId, platform, token, environment?, e}` on its authenticated control socket
  and gets `push_result {id, ok, reason?}`. The Relay takes a push only for a device that host
  installed, allows a host 120 in any 10 minutes, and posts it to APNs (HTTP/2 with a provider
  token: a fixed "LAPLACE Eidolon / New activity" alert with `mutable-content`, which the app's
  notification service extension replaces once it opens `e`) or to FCM v1 (a data-only message
  holding `e`). It learns the push token, the platform and when a notice went, never its text.
  `reason` is `unconfigured`, `unregistered` (the host then forgets that registration),
  `rejected`, `rate-limited` or `failed`, and `/healthz` lists the platforms the Relay has
  credentials for as `push: {ios, android}`.

## CLI & self-hosting Relay

- **`pnpm laplace-pair` (`eidolon pair`):** Prints a terminal QR code and pairing link for the
  running local app, or starts a headless local server in the foreground (`--relay`, `--address`,
  `--port`, `--name`, `--rotate`, `--wait`/`--no-wait`, `--json`).
- **`pnpm laplace-subspace` (`eidolon subspace`):** Manages Subspace from the CLI (`status`,
  `login`, `logout`, `grants`, `revoke <id>`, with optional `--relay-url` and `--auth-url`).
- **Relay configuration:** Configure `EIDOLON_RELAY_PUBLIC_URL`, `EIDOLON_RELAY_DB_PATH`,
  `EIDOLON_RELAY_AUTH_ISSUER`, `EIDOLON_RELAY_AUTH_AUDIENCE`, and optional `EIDOLON_RELAY_JWKS_URL`
  (defaults to `<issuer>/.well-known/jwks.json`). Push notifications take
  `EIDOLON_RELAY_APNS_KEY` (the .p8 key's PEM, its line breaks as `\n` if the file holds one line a
  value), `EIDOLON_RELAY_APNS_KEY_ID`, `EIDOLON_RELAY_APNS_TEAM_ID` and `EIDOLON_RELAY_APNS_TOPIC`
  (the app's bundle id, default `live.laplace.eidolon.mobile`) for iOS, and
  `EIDOLON_RELAY_FCM_SERVICE_ACCOUNT` (the Firebase service account's JSON key) for Android; a
  platform without them answers `unconfigured`. Run with `pnpm relay`, `apps/relay/Dockerfile`,
  or `ghcr.io/laplace-live/eidolon-relay` (built by [`.github/workflows/relay.yml`](../.github/workflows/relay.yml),
  tagged `edge`, `sha-…`, and `X.Y.Z` / `X.Y` / `X` on release).
