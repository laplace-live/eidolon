# The local web app

Eidolon on your own computer, with a web app to set it up, build personas, and call or text them: a
setup wizard, a persona studio (identity, prompt, voice, appearance, facts, videos, glossary,
pictures), a call page, text chats, the tasks she runs on this computer when asked in a chat or on a
call in one, settings, and the offline chain's commands run as jobs. It is a second entry
point beside the bot, `apps/bot/src/local/`, serving the built app from `apps/web/` (Vite, React,
shadcn, Tailwind) on loopback only. The bot that `pnpm start` and the Docker image run never
loads it.

## Running it

```bash
pnpm install
pnpm app           # builds apps/web/dist when it has no index.html, then `local --open`
```

| Command | What it runs |
| --- | --- |
| `pnpm app` | `pnpm build:web` when the app isn't built, then `pnpm local --open` |
| `pnpm local` | `apps/bot/src/local/main.ts`: the supervisor and the server under it. Without a build it exits 2 and names `pnpm build:web` |
| `pnpm dev:local` | `apps/bot/src/local/server.ts` alone, under `node --watch` |
| `pnpm dev:web` | Vite on `http://127.0.0.1:5173`, proxying `/api` and `/mcp` to the server on `localhost:7860` |
| `pnpm build:web` | `apps/web/dist` |

The desktop app (`apps/desktop`) runs this server too, as its own backend, and shows the app in
its window with no link to open ([desktop.md](desktop.md)).

The server's flags: `--host` (default `localhost`; loopback addresses only), `--port` (default
7860; `0` picks a free one), `-v` (DEBUG; `-vv` TRACE; INFO without), and `--open`/`--no-open`
(default open, except over SSH, where `SSH_CONNECTION` is set). Its last boot line, written to
stdout and never through the logger, is the link that signs a browser in:

```text
Eidolon is ready: http://localhost:7860/#1762300800.Lb0Yx…
```

`pnpm local` keeps the server in a child process. When the server exits 75, which is what
Restart in the app (`POST /api/local/restart`) does, the supervisor starts a new one on the same
port without opening another tab; that is how settings read once at boot take effect. It passes
SIGINT and SIGTERM on, and otherwise exits with the server's code. On Windows it passes nothing
on: the server shares its console, which gives every process in it Ctrl-C and the window's
closing, and a `kill()` there is TerminateProcess, which would end the server in the middle of its
own stop. A data home runs one server,
which holds a lock in its `locks/`: starting again on the port it serves prints a fresh link to it
and exits 0, and on any other port exits 2, naming its pid and port. A port another program holds
exits 1. Once it listens, the server adds its `port`, `host` and `linkHost` to the lock's
`.info` (`locks/4273f434b594.info`, JSON beside its `pid`): `host` is the first loopback address
it bound, as a URL names it (`127.0.0.1`, `[::1]`), and `linkHost` the host its own links name,
`localhost` where it bound every address that name has. A second start asked for that port, and
the desktop app attaching to a server it finds there, reach it at `host` alone, since another
local account could hold the port on another loopback address. The second start proves there that
the server holds the token, and prints the link that server would print, never one on its own
`--host`: beside a server bound to `127.0.0.1` alone, a `localhost` link could take a browser to
`[::1]` first. Beside a server that records no `host`, from an older version, it exits 2 as on
another port.

`pnpm dev:local` has no supervisor, so Restart stops it, and every reload `--watch` makes
opens another tab unless you pass `--no-open` (`pnpm dev:local --no-open`). To work on the
app's pages with hot reload, keep the server on 7860, start `pnpm dev:web`, and open
`http://127.0.0.1:5173/#<code>`, where `<code>` is everything after `#` in the server's link. The
proxy rewrites `Origin` only for requests from that dev origin, so the server's Origin rule still
refuses every other page.

### From the npm package

`npx @laplace.live/eidolon` runs the same app with no checkout. The package's launcher,
`bin/eidolon.mjs`, starts its bundles on the Node running it, with `EIDOLON_NO_DOTENV=1` and
`EIDOLON_APP_ROOT` set to the package; on a Node older than 24 it says so and exits.
`dist/app.js` and `dist/server.js` are the supervisor and the server, which serves `web/` in place
of `apps/web/dist`, jobs run `dist/cli.js` in place of `apps/cli/src/main.ts`, and a task's scripts
`dist/codemode.js` in place of `packages/assistant/src/codemode/bootstrap.ts`
([assistant.md](assistant.md#scripts)).
`eidolon <command>` runs an offline command the same way.

The launcher exits as its child does. A terminal's Ctrl-C reaches the child directly, and SIGTERM
or SIGHUP sent to the launcher reach it as SIGTERM. A SIGINT sent to the launcher's pid alone is
ignored, so that Ctrl-C reaches a running command once. A SIGTERM sent to the whole process group,
as `timeout` sends one, reaches the child twice, directly and through the launcher; a command
counts a second signal within half a second as the first, and only a later one makes it quit
without finishing an index. A tool that stops the app should send SIGTERM.

Windows has no SIGTERM to send and no process groups. Ctrl-C and closing the console window
reach the launcher, the supervisor and the server alike, and the first two wait for the server's
own stop; Windows ends them all some seconds after the window closes. A process the app spawns
without `detached` sits in its parent's job object, which ends it when the parent ends, however
it ends: killing the launcher takes the supervisor and the server with it, without their stop.
The launcher refuses to start without the Visual C++ runtime that Zvec and onnxruntime-node
load (`VC_RUNTIME_DLLS`), and points to its installer. Assistant tasks' commands on Windows run in
PowerShell, and in bash too where Git Bash (from Git for Windows) is installed or Cygwin's /
MSYS2's bash is on `PATH`.

The first `npx @laplace.live/eidolon` run downloads the bundle plus Zvec and ONNX Runtime for the
platform. On Linux x64, npm 11 runs `onnxruntime-node`'s install script, which tries to fetch
~240 MB of unused CUDA libraries from NuGet; skip it with
`ONNXRUNTIME_NODE_INSTALL_CUDA=skip npx @laplace.live/eidolon` (npm 12 skips dependency install
scripts unless allowed).

## What stays out of production

- **Nothing in production imports it.** `main.ts` and the code it loads never import
  `apps/bot/src/local/`: a Biome rule forbids it and `apps/bot/test/local/boundaries.test.ts`
  follows `main.ts`'s import graph to prove it. `production.test.ts` pins what the bot answers
  without the local extension, the same as before it existed.
- **Nothing turns it on.** Local mode is the separate entry, not a flag, a setting or an
  environment variable, so no `settings.yaml` on a server's mounted data home can switch it on.
- **The image leaves it out.** `apps/bot/Dockerfile.dockerignore` excludes `apps/bot/src/local/`,
  `apps/bot/test/local/`, `apps/bot/scripts/local-smoke.ts` and `apps/web/` except its
  `package.json`, which the frozen install needs. `docker.yml` skips the image build for changes
  under `apps/web/**` and `apps/bot/src/local/**`.
- `local.viewerName` (`EIDOLON_LOCAL_VIEWER_NAME`) and `EIDOLON_LOCAL_ALLOWED_ORIGINS` are read in
  local mode only.
- **The app's chats stay out too.** Only `apps/bot/src/local` imports the JSONL chat store
  (`@eidolon/chat/jsonl`); the same Biome rule and `boundaries.test.ts` hold it. Production runs
  the turn engine only for its own chat endpoint, which keeps no transcripts and is off until
  `EIDOLON_CHAT_SECRET` is set ([chat.md](chat.md#production-the-browser-keeps-the-chat)). Until
  then, production's offer never binds a call to a chat, whatever its request data says, which
  `production.test.ts` pins.
- **So does the assistant.** Only `apps/bot/src/local` and `apps/cli` import `@eidolon/assistant`,
  which Biome and `boundaries.test.ts` hold, and production's chat endpoint never offers her task
  tools or the status block of her tasks ([assistant.md](assistant.md)).

## Security

A session runs programs as you (every job is the CLI, and downloads run yt-dlp), spends your
providers' credit, and can send your keys to whatever API base it saves. The checks below, and
the secret behind them, are the only boundary, so treat the link, the cookie, the proof and
`local-token` like a password for this computer.

- **Loopback only.** Every address `--host` resolves to must be loopback (127.0.0.0/8 or `::1`),
  or the server exits 2. There is no remote mode. From another computer, forward the port and open
  the printed link there:

  ```bash
  ssh -L 7860:localhost:7860 <host>
  ```

  Through the tunnel the browser still talks to `localhost`, which passes the Host check and is
  the secure context the microphone needs; SSH encrypts the rest.
- **The guard** runs before any route, on every request:
  - the socket's peer must be loopback; forwarded-for headers never count;
  - `Host` must be `localhost`, `127.0.0.1` or `[::1]` (or the bound IP literal) with the bound
    port, else 421 `misdirected`, which stops DNS rebinding;
  - every `OPTIONS` gets 405, and no answer carries a CORS header, except a listed origin's
    (below);
  - under `/api` and `/mcp`, an `Origin` other than `http://<Host>` gets 403, and so does a
    `Sec-Fetch-Site` other than `same-origin` or `none`, since every localhost port is the same
    site to a browser;
  - a change (any method but GET and HEAD) made with the cookie must carry `Origin`;
  - HEAD on a GET API route gets 405, and `/api/local` answers are `Cache-Control: no-store`,
    except a chat's files and a character model's file, served under their content's hash, which
    are `private, max-age=31536000, immutable`.
- **Listed origins.** `EIDOLON_LOCAL_ALLOWED_ORIGINS`, comma-separated and read at boot, lets
  another site's pages, such as one built on `@laplace.live/eidolon-sdk` at
  `http://localhost:3000`, call the bot's API: `/api/ice-servers`, `/api/offer`,
  `/api/memories`, `/api/chat/*`, `/api/selfie` and `/mcp`, with their preflights answered and CORS
  headers on every answer. It gets them as a deployment serves them: an offer is a stranger's,
  within the anonymous quota, or a LAPLACE login's, and memories take a LAPLACE token, so the
  cookie that rides along never makes it the local viewer. `/api/local` stays the app's own, its
  chats and tasks included, and the app's own origin stays the local viewer's even when listed. An
  entry with no http(s) origin, `null` included, is ignored with a warning. While any origin is
  listed, a selfie also loads as an `<img>`, which sends no `Origin`, from any page: its
  unguessable id is the key, as on a deployment. Blank, the default, lists none.
- **The secret** is `<data home>/local-token`, made at the first start, mode 0600 from creation.
  The server refuses to start (exit 1) when it isn't a regular file, another user owns it, its
  mode lets other users in, or it holds no valid token. It never reaches a browser.
- **The link code** in the printed link's fragment is `<unix seconds>.<HMAC(secret, "link:" +
  seconds)>`: good for 10 minutes, survives restarts, and never reaches an access log or a
  `Referer`. The page trades it for the cookie and the proof once (`POST /api/local/session`) and
  removes it from the address bar. A refused code sets nothing, so a stale link never signs out a
  working session.
- **The cookie** is `eidolon_session_<port>=<HMAC(secret, "session")>; HttpOnly;
  SameSite=Strict; Path=/; Max-Age=2592000`, so the app stays signed in for 30 days across browser
  restarts. Every copy of it in the `Cookie` header is checked, because cookies ignore ports and
  another localhost app can plant a decoy. No token is ever read from a query string.
- **The proof.** Cookies ignore ports, so a service on any other localhost port receives the
  cookie with every request a page makes to it, and could replay it with a forged `Origin`. So
  `POST /api/local/session` also answers with a proof, `{"ok": true, "proof": "…"}`, where the
  proof is `HMAC(secret, "proof")`. The page keeps it in `localStorage` under
  `eidolon_proof_<port>`, which no page on another port can read, since storage is per origin, and
  sends it as `X-Eidolon-Proof` on every request under `/api`, `/api/offer` and `/api/memories`
  included. Every route that takes the session needs the cookie and the proof, compared as SHA-256
  digests in constant time; the cookie alone is 401 `proof-missing`, and the page shows the
  sign-in screen, which asks for the link. The two pictures the page shows as `<img>`, which can't
  send a header, take the cookie alone: a persona's avatar and her reference images, and only to
  read them. A character model's file is not one of them: the page fetches it with the proof, so
  a service on another port that holds the cookie can't read a model the owner may not
  redistribute. A Bearer token needs neither, and `/api/selfie/:id` stays gated by its own
  unguessable id.
- **Bearer.** A CLI or a test that can read `local-token` sends it as `Authorization: Bearer
  <secret>`; a header can't ride along on a cross-site request, so it needs no `Origin`:

  ```bash
  curl -H "Authorization: Bearer $(cat ~/.laplace/eidolon/local-token)" \
    http://localhost:7860/api/local/status
  ```

- **Rotation.** Delete `local-token` and restart: every browser, link, proof and Bearer caller is
  signed out, and the next start makes a new secret.
- **The app's own files** are read into memory from `apps/web/dist` once at boot. A request path
  is looked up in that map, never joined to a filesystem path; an unknown one gets `index.html`.
  Every page carries a strict `Content-Security-Policy` (`frame-ancestors 'none'`),
  `X-Frame-Options: DENY`, `nosniff` and `Referrer-Policy: same-origin`. Its `script-src` adds
  `'wasm-unsafe-eval'` for PSD2Live's runtime and VRM's Draco/Meshopt decoders, which lets a page
  compile WebAssembly and nothing
  more: no `eval`, and no script from anywhere but the app. The page runs no JavaScript that came
  with a model, only the runtime the app ships.
- **What a request may name on disk.** Persona ids are slugs, `^[a-z0-9][a-z0-9_-]{0,63}$`; job
  ids are minted by the server and only looked up; a fact or picture name is one plain path
  segment with an allowed extension: `.txt` for a fact, `.png`, `.jpg`, `.jpeg` or `.webp` for an
  upload, and any image type the selfie tool reads for a picture listed, shown or deleted. Writes
  go only into the data home, never into a template under `personas/`, through a temporary file
  and a rename. Uploads are recognized by their bytes (PNG, JPEG, WebP) and capped at 20 MiB, and
  only a picture whose bytes are one of the three is served. A persona's path settings must stay
  inside her folder, and `sources.ytDlp` can't be set through the API.
- **Character models.** A model's id is a slug the server makes from the uploaded file's name,
  and then its folder's name, never a path the request gives or a value its `model.json` holds;
  every route checks one it is sent before looking it up. An upload is recognized by the `.p2lrt`
  or `.vrm` (GLB 2.0) header, capped at 200 MiB counted as it streams, and validated before
  anything is written: `.p2lrt` by PSD2Live's runtime wasm (every chunk's CRC checked and every
  texture an embedded PNG) and `.vrm` by `vrm.ts` (VRM 0.x/1.0 humanoid and embedded PNG/JPEG/WebP
  textures). Models are kept only in the data home, and `appearance.model` takes only the id of one
  she has.
- **Secrets at rest.** `credentials.json` is written 0600 from creation; no answer returns a key
  or quotes what a request sent; the data home, `jobs/`, `locks/` and `chats/` are created
  0700, and a chat's files 0600.

## The API

Under `/api/local`, JSON in and out; the wire types are `apps/bot/src/local/api.ts`, which the app
imports type-only. An error is `{"error": {"code": "…", "message": "…"}}`: the app shows its own
string for `code`, in English or 简体中文, and the English `message` only as detail. A 5xx's
message is fixed and never carries an exception's text or stack; it adds `"id"`, which names the
server log's line that holds what went wrong, and the app shows it beside the detail.

| Area | Routes | What |
| --- | --- | --- |
| Session | `POST session`, `GET session` | Trades a link code for the cookie and the proof; GET says whether the caller is signed in, or with `?probe=` proves this server holds the secret, for a second start |
| Status | `GET status`, `POST restart` | Readiness, polled by the home page and never waiting on a remote probe: the keys her call roles need, each role's provider and model or what is wrong with them, her voice, and `assistant: { enabled, ready, problem, running, search, kinds }`, Assistant Mode's state, why it isn't ready, how many tasks run, whether tasks can search the web (`{ on, problem }`), and why each kind of task runs on Assistant Mode's own model, if it does; restart is refused during a call, or while one is connecting |
| Settings | `GET settings?persona=`, `PUT settings` | Every `SETTINGS` row: the value the files give it and which file, the environment's value and the variable it comes from, and whether that overrides the file's, as only an app row's does (a persona's own value wins, and without one she inherits the environment's, a model or voice only while the environment's provider is hers); and her voice styles, with each one the environment sets and whether she inherits it, replaces it with one of hers, or ignores it while her voice isn't the environment's; PUT `{scope, persona?, values}` is checked by kind, a provider against the catalog, the time zone as an IANA zone, `appearance.model` against her character models, `call.sound` against the bundled sounds, `none` and her own file, and written to `settings.yaml` or her `persona.yaml`; one that turns Assistant Mode off, as the environment and the file decide it, answers once every live task is cancelled |
| Accounts | `GET`, `POST accounts`, `PUT`, `DELETE accounts/:id`, `POST accounts/check`, `GET accounts/:id/models?category=` | Every provider account: `credentials.json`'s, and each provider's default that the environment configures or her calls need, with where its key comes from and never the key, its API base and settings, and which settings name it; a new one takes its provider's id while that is free, else `<provider>-2` and on; an API base is refused for a provider without a base variable; DELETE is refused while a settings file names it; the check asks the provider about a typed or the saved key, where the catalog says how: a free listing, never a model call; models lists what the provider's API offers now ([providers.md](providers.md#model-lists)) |
| Credentials | `GET`, `PUT credentials`, `POST credentials/check` | The secrets `credentials.json` keeps under variable names, `{NAME: {set, source}}`, never a value; `credentials/check` verifies a provider's saved or typed key |
| Personas | `GET`, `POST personas`, `PUT personas/active` | List, create (with a voice, the providers and models the active persona's `persona.yaml` sets for `hearing`, `mind`, `voice` and `knowledge.gate`, and a starter `prompt.md`), switch (refused during a call, or while one is connecting). A new persona's voice is her voice provider's: a Fish Audio voice id, or for another provider one line of text |
| Persona files | `GET`, `PUT personas/:id/{prompt,glossary,identity}` | Her copy in the data home, copied from the template on the first write; a glossary that doesn't parse isn't saved |
| Voice styles | `PUT personas/:id/voice-styles` | `{styles}`: all of hers, in order, each with a name of its own, a voice and a hint, replacing her `persona.yaml`'s `voice.styles`; answers as `GET settings` does. Any name her file can hold passes, since a save sends back those a hand-written file gave her; the studio names a new style with a lowercase letter, then letters, digits or `_`, never `default` |
| Pictures | `personas/:id/references/:kind/:name`, `personas/:id/avatar`, `GET personas/:id/notification-avatar?group=` | Outfits and friends under `references/`, the avatar `avatar.*` at the root of her folder (where selfies never take it for an outfit), and a 256×256 transparent circular PNG (or 2–3 persona group composite) rendered for desktop notifications with ETag/304 support and Bearer/session-proof auth; a template's pictures can't be deleted |
| Calling sound | `GET personas/:id/call-sound`, `GET`, `PUT`, `DELETE personas/:id/call-sound/file` | `{sound, file}`: what her calls play while they ring, her `call.sound` as it resolves, and her own `call-sound.<ext>` at the root of her folder, the user's copy first. PUT takes an MP3, AAC, M4A, Ogg, WAV, FLAC or WebM of up to 5 MB by its bytes, replacing hers, and sets `call.sound: own`; DELETE removes hers, and her `call.sound: own` with it; a template's can't be deleted. A bundled sound or none is picked through `PUT settings` ([personas.md](personas.md#personayaml)) |
| Character models | `GET`, `POST personas/:id/models?filename=`, `PUT personas/:id/models/:model/file`, `PATCH`, `DELETE personas/:id/models/:model`, `GET personas/:id/models/:model/file?sha256=` | Her PSD2Live (`.p2lrt`) and VRM (`.vrm`) models, each in `models/<model>/` of her folder in the data home, never a template's ([avatar.md](avatar.md)): POST takes a `.p2lrt`'s or `.vrm`'s bytes, validated before they are kept, under an id and a name made from `filename`, the name numbered past her other models' (`tml 2`), and never makes it the one she shows, which is `appearance.model`, set through `PUT settings`; GET's `active` is that model, while she has it. PUT puts a new file in place, keeping the model's framing when its kind is unchanged and the settings that still name what it holds; PATCH replaces its name, framing, `look` (how far her gaze turns her, 0 to 1), moods, `moodParameters` (up to eight parameters a mood holds, each in its range), gestures, outfits, outfit or `motions` (a VRM model's pools: a category to up to 16 of her motions or the bundled ones, each once), and checks the moods, mood parameters, gestures and outfits against what the file holds and the pools against her motions; DELETE also clears her `appearance.model` when it names the model. The file is served under its sha256 as immutable, which a browser keeps for good and the desktop app's page fetches again on each full load. An import or a new file is refused during a call, or while one is connecting (409 `call-active`). A persona's summary and status' `persona` carry `appearance.model`: the active model's id, name, kind, sha256 and `updatedAt`, or null |
| Motions | `GET`, `POST personas/:id/motions?filename=`, `DELETE personas/:id/motions/:motion`, `GET personas/:id/motions/:motion/file?sha256=` | Her VRM Animation (`.vrma`) motions, each in `motions/<motion>/` of her folder in the data home, which her VRM models' pools name ([avatar.md](avatar.md#vrm-motions)): POST takes a `.vrma`'s bytes, up to 32 MiB, checked before they are kept, under an id made from `filename`, never a bundled motion's, and a name numbered past her other motions'; DELETE also takes it out of her models' pools. The file is served under its sha256 as immutable |
| Knowledge | `personas/:id/facts[/:file]`, `GET personas/:id/index` | Fact files with whether the patterns pick them and whether they changed since the last index; the index from its build records |
| Videos | `POST personas/:id/batches` | `{urls}` → a new batch of the URLs her lists don't have yet |
| Voices | `GET voices/search?q=&language=&page=`, `GET accounts/:id/voices?q=&visibility=&page=` | Fish Audio's public voices, searched without your key; a Fish account's own, private and unlisted ones included, newest first, listed with its key, and `status` saying when it has no key or Fish refuses it |
| Jobs | `POST jobs`, `GET jobs`, `GET jobs/:id`, `…/events?after=`, `…/log`, `DELETE jobs/:id`, `POST jobs/:id/resume` | [Jobs](#jobs) |
| Memories | `GET`, `DELETE memories?persona=` | One persona's memories of you |
| Usage | `GET usage?from=&to=&persona=` | The usage ledger's spend summed by day, persona, provider, task and model, every persona and provider it knows, and whether it records at all ([providers.md](providers.md#usage-and-cost)) |
| Chats | `GET`, `POST chats`, `GET`, `PATCH`, `DELETE chats/:id`, `POST chats/:id/messages`, `GET chats/:id/live`, `POST chats/:id/stop`, `PUT`, `DELETE chats/:id/call/screen`, `POST chats/:id/typing`, `POST chats/:id/read`, `POST chats/:id/participants`, `GET chats/:id/files/:name` | [Chats](#chats) |
| Tasks | `GET tasks?chat=`, `GET tasks/:id`, `GET tasks/:id/events?after=`, `POST tasks/:id/approve`, `POST tasks/:id/continue`, `DELETE tasks/:id` | The app's tasks, which she starts in a chat with `start_task`, and the answers and Stop of each one's card; no route starts, steers or deletes a task ([assistant.md](assistant.md#the-routes)) |
| Commands, trust and MCP | `GET assistant/commands`, `DELETE assistant/commands/:id`, `GET assistant/trusted-folders`, `DELETE assistant/trusted-folders/:id`, `GET mcp`, `PUT mcp/servers/:name` | The commands tasks run without asking, and taking one back; the owner's answers on whether tasks load a folder's own skills, and forgetting one; the MCP servers `mcp.json` gives tasks, never an `env` value or a secret, and turning one on or off or taking back a tool's Always, which only a card adds ([assistant.md](assistant.md#the-routes)) |
| Look | `GET ui`, `GET ui/live`, `GET ui/mods/:name/main.js`, `PUT ui/mods/:name`, `PUT ui/mods/:name/error` | `{theme, themeProblem, layout, layoutProblem, mods, modsProblem}`: `ui/theme.json` and `ui/layout.json` as each last checked out, every mod with how this computer runs its server.js, and why a file doesn't check out now; `live` streams it as NDJSON at once and at each change; a mod's main.js, turning one on or off, and what a page found wrong with one ([The look](#the-look), [Mods](#mods)) |
| Mods | `GET mods/live`, `GET`, `PUT mods/:name/store`, `POST mods/:name/actions/:action` | Each mod's store, a line each and then each change; reading and setting one (`{value}`, at most 1 MiB of JSON); running an action its server.js registered (`{input}` → `{value}`). Outside `ui`, so under Subspace these are the active server's ([Her side: server.js](#her-side-serverjs)) |

The bot's own routes stay, behind the guard: `POST /api/offer` and `/api/offer/preflight` take
the session and call as [the local viewer](#the-local-viewer-and-memory), with no quota;
`GET /api/memories` and `POST /api/memories/forget` take the session and act on the active
persona; `PATCH /api/offer`, `/api/selfie/:id`, `/api/ice-servers` and `/mcp` are unchanged. An
offer counts as a call from the moment it is admitted, before its session starts, so a persona
switch, a `persona` setting or a restart sent meanwhile is refused `call-active` too. An offer
whose `requestData` names a `chatId` and a `persona` calls her inside that chat, as herself,
whether or not she is the active persona ([chat.md](chat.md#calls)).

`ERROR_CODES` in `api.ts`:

| Code | Status | When |
| --- | --- | --- |
| `bad-json` | 400 | The body isn't JSON |
| `bad-request` | 400 | A body, query or path segment of the wrong shape: for a task, an id that isn't a lowercase UUID, an `after` that isn't a byte offset, a model `createMind` refuses, or an Always on a folder `assistant.folders` can't hold |
| `unauthorized` | 401 | No session and no Bearer token, or a link code that isn't this Eidolon's |
| `link-expired` | 401 | A link code over 10 minutes old |
| `proof-missing` | 401 | The session cookie without its `X-Eidolon-Proof`, or with a wrong one |
| `forbidden` | 403 | The guard: a peer off this computer, another page's `Origin` or `Sec-Fetch-Site`, a cookie change without `Origin` |
| `misdirected` | 421 | A `Host` other than a loopback name with the bound port |
| `not-found` | 404 | No such route, file or picture |
| `method-not-allowed` | 405 | Another method, any `OPTIONS`, HEAD on a GET route; `Allow` names the right one |
| `conflict` | 409 | A file that doesn't read as it should (`credentials.json`, a `persona.yaml`, a hand-made URL list, a `settings.yaml` an Always answer would write), a persona `EIDOLON_PERSONA` pins, a job an earlier server started |
| `payload-too-large` | 413 | A body or upload over its cap |
| `unsupported-media-type` | 415 | An upload that isn't one of the image, audio or text types its route takes, or a model that doesn't start as a `.p2lrt` or `.vrm` (GLB 2.0) does, by its bytes |
| `unavailable` | 503 | Memory is off or lacks its keys; Fish Audio doesn't answer a voice search |
| `upstream-failed` | 502 | Mem0 or Fish Audio failed |
| `internal` | 500 | A bug; the server log's line with the answer's `id` has the details |
| `invalid-persona-id` | 400 | A persona id that isn't a slug |
| `unknown-persona` | 404, 400 | No persona has that id; 400 in a job's body |
| `persona-exists` | 409 | Creating a persona with an id in use |
| `call-active` | 409 | Switching persona, restarting, or importing or replacing a character model during a call, or while one is connecting |
| `unknown-setting` | 400 | A path no setting of that scope has |
| `invalid-setting` | 400 | A value its setting's kind refuses, or a voice style without a name of its own or a voice |
| `read-only-setting` | 400 | `sources.ytDlp` |
| `invalid-path` | 400, 409 | A persona path that is absolute or leaves her folder; 409 when her saved `prompt` setting does |
| `unknown-credential` | 400 | A name `credentials.json` doesn't take |
| `unknown-account` | 404, 400 | No provider account has that id; 400 for a provider the catalog doesn't have, or an account a task's approval picks that Eidolon doesn't know |
| `account-in-use` | 409 | Removing an account a persona's or the install's settings name |
| `invalid-file-name` | 400 | A fact or picture name that isn't one plain segment with an allowed extension |
| `template-file` | 409 | Deleting a picture or a calling sound the template ships |
| `invalid-toml` | 400 | A glossary that doesn't parse |
| `invalid-url` | 400 | A link that isn't http(s), holds whitespace or a control character, or is over 2048 characters |
| `unknown-command` | 400, 404 | A job command outside `JOB_COMMANDS`; 404 for taking back a command no longer allowed for good |
| `invalid-option` | 400 | A job option the command doesn't take, of the wrong type, starting with `-`, or naming an unknown batch or video |
| `unknown-job` | 404 | No job has that id |
| `job-not-running` | 409 | Cancelling a job that ended |
| `job-not-resumable` | 409 | Resuming a running or succeeded job, or one resumed already |
| `unknown-chat` | 404 | No chat has that id |
| `missing-key` | 409 | Starting a chat, or sending in one, while her mind's provider takes a key and has none |
| `chat-in-call` | 409 | Sending a message or a voice message, deleting the chat, or calling into it while it is in a call |
| `assistant-off` | 409 | Answering a task's card while Assistant Mode is off; Stop and a Deny at its start still work |
| `assistant-not-ready` | 409 | Allowing a start, answering a path, a site, a command, a script, an MCP call or a trust question, or Continue while the assistant role lacks an account, a model or a key, or an assistant folder is or holds the home folder; the message is status' `assistant.problem` |
| `unknown-task` | 404 | No app task has that id, a `laplace-task` task's included |
| `task-locked` | 409 | Another process, such as `laplace-task`, holds the task |
| `nothing-pending` | 409 | Approving a task that waits for no answer, runs, or asks something other than the question the answer names |
| `not-paused` | 409 | Continuing a task that isn't paused or interrupted |
| `pending` | 409 | Continuing a task that waits for an answer |
| `unknown-trusted-folder` | 404 | Forgetting a folder's answer that is no longer saved |
| `range-not-satisfiable` | 416 | A task's events asked for from past the transcript's end |
| `unknown-mcp-server` | 404 | Changing a server `mcp.json` doesn't hold; the message never names what was sent |
| `invalid-mcp-config` | 409 | Changing `mcp.json` from Settings, or answering Always on an MCP call's card, while it doesn't parse |
| `linked-mcp-config` | 409 | The same, while `mcp.json` is a symbolic or hard link to another file, which a write would replace with a copy |
| `invalid-model` | 400 | A `.p2lrt` or `.vrm` the upload check refuses — a cut-off file, a failed chunk CRC, missing VRM humanoid bones, unembedded or unsupported textures, or an inventory passing 1 MiB; the message says why, without control characters, at most 200 characters |
| `unknown-model` | 404 | No character model of hers has that id |
| `invalid-motion` | 400 | A `.vrma` the upload check refuses — not a VRM Animation, or one whose animation moves no humanoid bone; the message says why |
| `unknown-motion` | 404 | No motion of hers has that id |

## The setup wizard

`/setup` runs five steps: keys, persona, voice, memory and done. While a key it requires is missing
(her mind's, or her realtime model's), every page but Settings sends you to its first, except
during a call, which opening setup would end (`firstRunRedirect`). The keys only her calls need,
her hearing's and her voice's, can wait: until they're added, `/call` and a chat's **Call** name
them and place no call, a chat's microphone is off, and her replies are text.

- **Keys** picks an account for each role, in three groups: Required Providers, her mind, which
  every chat runs on; Recommended Providers, her hearing and voice, which can be set to `Off` for
  text-only chats; and Optional Providers, embeddings, for every persona, and her retrieval gate's decision
  model. Each offers every provider in the catalog that fills the role
  ([providers.md](providers.md#roles)), its default marked Recommended, and the other accounts
  Settings → Providers has, plus `Off` on optional roles (`hearing` and `voice`). Custom endpoints (`openai-compatible` and self-hosted `fish-speech`) show inline **API Base** (and **Speech Recognition Transport** for `openai-compatible` hearing) and optional API key fields directly in the step, and a pick with no default model asks
  for one. A role whose provider or model the environment sets is locked, naming the variable:
  the environment's model would go to whichever provider took the role. Then it asks for one key per
  account the picks name, and the accounts her reranking (unless turned off), Assistant Mode and
  web search (unless turned off) and selfies (once she has an outfit) run on, saying what each is
  used for:
  an account her mind uses is required, and listed first; one only her hearing or voice uses is
  recommended, and says calls can't start without it; any other is optional and says what stays
  off without it. Ollama takes no key and MiniMax also takes its group id. Saving writes the picks to her
  `persona.yaml` and `embeddings.provider` to `settings.yaml`, clears the models and voice the
  replaced providers owned, asks before another embedding provider on an install that isn't new,
  then saves and checks every key. A persona on a realtime model is asked for its account's key in
  place of the three, as a required one.
- **Persona** keeps the active persona, takes the demo, or creates one. The wizard skips the Voice
  step automatically when realtime is active, `voice` is off, or the chosen voice account requires
  a key that hasn't been configured yet.
- **Voice** offers the voices of the provider she speaks through: on Fish Audio, the voices of her
  account, private ones included, beside the public library (plus entry by raw voice ID, with no
  eager library prefetch before switching to it); one of OpenAI's fixed set; or for another
  provider the id or optional reference ID of a voice, plus **Skip for Now** when left empty. A new persona
  starts on the active persona's providers, so hers is that persona's voice provider, as it is in
  **New Persona** outside the wizard (where voice is also optional). The library needs no key.
- **Done** offers to call her, or **Start Chatting** while calls are off, lack a key or voice, or have another call configuration problem (when her chat model is ready).

## The local viewer and memory

Whoever holds the session is the local viewer: a logged-in viewer with UID 0, which no Bilibili
account has, so a memory store shared with production can't mix their memories with anyone's. Only a
valid cookie or Bearer token grants it, never a request body. Their name is `local.viewerName`,
read at every call, and the persona's prompt names them through `identity.localViewerLine`, which
has no UID. The anonymous quota doesn't apply.

Memories are kept per persona: Mem0's user id is `0`, and while `memory.agentId` is unset its
agent id is the active persona's id. That default is set in code, never written into a
`persona.yaml`, because production's milky-green memories carry no agent id. Home lists what the
active persona remembers and forgets it on request, through `GET` and
`DELETE /api/local/memories?persona=<id>`; other personas keep theirs.

Memory runs in-process over a local Zvec collection (`memory.dir`, default `mem0/vectors` in the
data home); viewer memory is on by default (`memory.enabled`, `MEM0_ENABLED`). The wizard's memory
step (`/setup?step=memory`) lets you keep it on or turn `memory.enabled` off (or turn it back on),
with no external container or port to run. Turning memory on or off needs no restart: the next call
or chat turn reads the saved setting.

## The layout

The app is a sidebar and the page beside it, as a desktop chat app is (`components/app-shell.tsx`
and `components/app-sidebar.tsx`, on shadcn's `Sidebar`). From `md` up the sidebar sits on its own
ground, with no border, and the page in a card with a hairline border and a rounded top left
corner, 0.5rem down in a browser, below the title strip on Windows, and full-height edge-to-edge
beside a full-height sidebar on macOS ([In the desktop app](#in-the-desktop-app)):

- **The sidebar**, top to bottom: the logo, which leads home, and the button that collapses it;
  the persona calls reach, whose menu switches her and has **New Persona** and **Open the
  Studio**; **New Chat**; Home, Call, Studio, Tasks ([Tasks](#tasks)), Jobs and Usage, then the
  pages mods add ([Mods](#mods)); the chats ([Chats](#chats)), under a heading that leads to
  `/chats`; and at its foot Settings, the language and the theme.
- **`<data home>/ui/layout.json` arranges it**, through the folder and stream that carry
  `theme.json` ([The look](#the-look)):

  ```json
  { "start": "chats", "sidebar": { "order": ["call", "tasks"], "hidden": ["jobs", "usage"] } }
  ```

  `start` is the page the app opens on, where `/`, the logo and every link home lead: `home` (the
  default), `call`, `chats`, `studio`, `tasks`, `jobs`, `usage` or `settings`. While it names
  another page, Home moves to `/home`; while the page it names can't show, as Tasks can't with her
  assistant off, `/` stays Home. `sidebar.order` lists pages to put first, the rest following in
  the app's order; only the pages move. `sidebar.hidden` leaves out pages, `new-chat` or `chats`,
  never Settings, and a page left out still opens from its links. `pnpm laplace-layout`
  (`eidolon layout`) prints the sidebar as the file arranges it; `set` checks each
  `start=<page>`, `sidebar.order=<pages>` or `sidebar.hidden=<names>`, names separated by commas,
  before it writes any, and `unset` and `reset` work as `eidolon theme`'s. The names and the check
  are `@eidolon/config/ui-layout` (`packages/config/src/ui-layout.ts`), which
  `lib/ui-layout.test.ts` holds the page's to. The page keeps the last layout in `localStorage`
  (`eidolon.uiLayout`) and lays the sidebar out from it at boot, before the stream answers; `/`
  waits for the server's word, up to 1.5 s, before it opens a page the kept layout names, since a
  save while no page was open may have changed it.
- **Collapsed and resizable**, it keeps the icons and the chats' avatars when collapsed, each named
  in a tooltip. Dragging its edge (`react-resizable-panels`) resizes it between `12rem` and `26rem`
  (`localStorage`'s `eidolon.sidebar.width`) and double-clicking resets to the `16rem` default; the
  logo, the desktop app's strip, and ⌘B on a Mac or Ctrl+B elsewhere toggle collapse
  (`eidolon.sidebar.collapsed`).
- **On a phone**, below 768 px, it is a sheet, opened from the bar above each page or the button in
  a chat's or the call's header, or in a narrow desktop window from the strip, and following a link
  in it closes it.
- **The page:** a chat, `/chats` and the call page fill the window beside it under their own
  headers; every other page scrolls in a column there, and the window itself never scrolls. A
  layout that sits side by side when wide, such as the studio's and Settings' sections, or a model
  beside its tabs in the studio's Appearance, goes by the width it is given, through a container
  query, not the window's, which the sidebar shares.
- **The call bar,** **Ongoing Call**, sits at the foot of the page while a call is up and nothing
  on the page shows it (`features/call/call-bar.tsx`): whom the call is with, her picture ringed
  while she speaks, the call's state line and timer, its notices, the mic's toggle, **Hang Up** and
  **Return to Call**. A call that ended on its own keeps its reason there, with **Return to Call**
  and **Close**, until **Close**; one the viewer hung up leaves nothing. It shows her picture, never
  her model, and is never a drag row.
- **The app's one call belongs to its shell.** `CallProvider` (`features/call/call-provider.tsx`)
  inside `AppShell` owns the call and its `<audio data-call>`: pages read it via `useShellCall()`
  and `useCallPresence()`, never call `useCall()` or mount another call audio element, so
  navigating never hangs up. Stage views register via `useShowsCall()` so the non-WebGL call bar
  shows everywhere else (each stage view keeps its own error boundary so a WebGL throw never hits
  `AppShell` and drops the call). Actions that would break or be refused during a call (setup
  links, restart, persona switch, model import) wait while a call is up.
- **The calling sound** plays from **Calling…** until she first speaks, looped on the shell's
  `AudioContext`, which the Call click makes or resumes, so the browser plays it without another
  click; it fades out as she answers and stops as the call ends (`features/call/ring.ts`). The
  click reads her `call.sound` ([personas.md](personas.md#personayaml)), the host's on a group
  call, which rings only while it connects, and decodes it. Her own file the browser can't decode
  rings with the default, and a sound that fails to load leaves the call silent. Studio's Voice
  section picks it, plays each sound once, and uploads her own.

## The look

The app's colors and corner radius are `index.css`'s tokens (`--background`, `--sidebar`,
`--primary`, `--radius` and the rest), and `<data home>/ui/theme.json` sets any of them over it,
for the light theme, the dark one or both:

```json
{ "light": { "sidebar": "oklch(0.96 0.02 75)" }, "dark": { "sidebar": "oklch(0.24 0.02 60)" } }
```

- **Who writes it:** the owner, any agent they point at the folder, or her, in a task, through the
  built-in `customize-ui` skill ([assistant.md](assistant.md#the-built-in-skills)), which runs
  `eidolon theme` behind the task's card. `pnpm laplace-theme` (`eidolon theme`) prints every token
  with what it colors, its defaults and what the file sets; `set` checks each
  `light.<token>=<color>`, `dark.<token>=<color>` or `radius=<length>` before it writes any, `unset`
  puts values back to their defaults, and `reset` removes the file. At each start the server writes
  `ui/AGENTS.md`, the rules of `theme.json` and `layout.json` ([The layout](#the-layout)) with
  every token's defaults and every place on the sidebar, for an agent working in the folder, and a
  `CLAUDE.md` that imports it. The tokens, their defaults and the check are
  `@eidolon/config/ui-theme` (`packages/config/src/ui-theme.ts`), whose `UI_TOKENS` its test holds
  to `index.css`.
- **What it takes:** colors alone, each read whole as CSS writes it: `oklch()`, `oklab()`,
  `lch()`, `lab()`, `rgb()`, `hsl()`, `hwb()`, `color()`, `color-mix()`, a hex color, a color name,
  or `var(--token)` for another token's color. No `url()`, `env()`, `attr()` or other value that
  could make the page load something, and no `var()` chain that leads back to its token, through a
  default too. `radius` is a length in `rem`, `px` or `em`. Every reason a file doesn't check out is
  named, one to a line.
- **Live:** the server stats `theme.json` and `layout.json` every 300 ms (`UiFolder`,
  `apps/bot/src/local/ui.ts`), reads them 80 ms after either changes, and `GET /api/local/ui/live`
  streams each new state as an NDJSON line to every page that follows it. It polls because macOS's folder watch hands it a save late:
  some 200 ms when idle, and past 20 s on a loaded test run. A page follows while it shows and lets
  the stream go while its tab is hidden, since a browser keeps six connections per server across
  all its tabs; it reconnects as it shows again, and after a restart (`hooks/use-ui.ts`,
  `lib/ui-live.ts`).
- **Applied** as a style element after `index.css`, with a rule for `:root:not(.dark)` and one for
  `:root.dark`, so each theme's values follow the theme switch; each declaration is set through the
  CSSOM, where a value can't close its rule. The last theme applied is kept in `localStorage`
  (`eidolon.uiTheme`) and applied at boot, before the first paint.
- **A file that doesn't check out** changes nothing: the server keeps what it last set, writes why
  to `ui/theme.error` or `ui/layout.error` and deletes it once the file checks out, and the page
  says so once in a toast; one that hasn't checked out since the server started leaves the page
  what it shows. `eidolon theme` and `eidolon layout` name the same reasons and exit 1.
- **This computer's own:** `/api/local/ui` and `ui/live` answer locally while Subspace points the
  app at another server, and refuse a remote peer ([subspace.md](subspace.md#local-proxy--desktop-isolation)).
- **Not covered:** fonts, spacing, and any layout but [layout.json's](#the-layout). The desktop
  window's frame, and its ground before the
  page paints, keep their light or dark colors, and under macOS vibrancy or Windows Mica the
  expanded sidebar mixes its own `sidebar-accent` and `sidebar-border` from `sidebar-foreground`.

## Mods

A mod is code the app runs, for what [theme.json and layout.json](#the-look) can't do: a page of
its own, a section at the foot of Home, CSS beyond the colors. Each is
`<data home>/ui/mods/<name>/main.js` (lowercase letters, digits and hyphens), an ES module whose
default export gets the app's API: `page`, `section`, `style`, `toast`, `navigate`, `api` (the
local API with the page's session), `onStop`, the app's `React` and some of its components
(`app.ui`). The server writes the API as TypeScript to `ui/mods/eidolon.d.ts` at each start, and
the folder's `AGENTS.md` says how mods work; `@eidolon/config/ui-mods`
(`packages/config/src/ui-mods.ts`) holds both and the folder's rules. A mod can also have a
`server.js`, which the local server runs, giving her text and tools ([below](#her-side-serverjs)).

- **On only while `ui/mods.json` turns it on** (`{"on": ["notes"]}`, in the order mods load). A
  `mods.json` that doesn't check out keeps the mods it last turned on, with `ui/mods.error`, as
  the other files do.
- **Who writes them:** the owner, any agent they point at the folder, or her through the built-in
  `ui-mod` skill ([assistant.md](assistant.md#the-built-in-skills)). `pnpm laplace-mod`
  (`eidolon mod`) lists them with what a page found wrong; `new` writes a first main.js; `add
  <name> <file>` copies one in after Node checks it parses as a module (`node --check`, saying
  where it doesn't), and `add <name> <folder>` a folder's `main.js` and `server.js`, either of
  which it may lack, removing what it lacks, or a shared mod's folder, which holds them in
  `mods/`: `mods/<name>/`, or its only mod, which a name taken here adds under another;
  `show <name> --server` prints a server.js; `on`, `off` (`--all` whatever `mods.json` holds) and
  `remove`. A task's command that could change a mod asks the owner at every permission level,
  unreviewed, and never for good ([assistant.md](assistant.md#approvals)).
- **Shared mods** live on GitHub: a folder holding `mods/<name>/main.js` (and `server.js`), a `RECIPE.md` (the
  brief to build it from scratch) and a `preview.png`, in a repository with the topic
  `eidolon-mod`, which lists them. `eidolon mod show <name>` prints a mod to share. Adding one is
  an agent reading it first: the folder's `AGENTS.md` and the `ui-mod` skill have it clone the
  repository, run nothing from it, read the recipe, main.js and any server.js, and tell the owner
  what it does, before `eidolon mod add <name> <folder> --from <folder URL at a commit>`. `--from`
  takes a commit, never a branch, writes `ui/mods/<name>/origin.json` (the folder, and the hashes
  of the main.js and server.js added from it), and won't replace a mod made here or one from
  another folder. `eidolon mod` and Settings → Mods show where each came from, and whether its
  files changed here since.
- **How a page runs one** (`lib/mods.ts`): `GET /api/local/ui/mods/:name/main.js` with the session's
  proof, then `import()` from a `blob:` URL, which the app's policy allows and which an import of
  the route itself couldn't send the proof to. Every open window runs a mod again as soon as its
  `main.js` is saved, after stopping the last version: what it added goes, and what it handed
  `onStop` runs. Its pages are at `/mods/<name>/<id>`, on the sidebar after the app's pages, which
  `layout.json` doesn't move or leave out.
- **What goes wrong** stays in that mod: a failed import or setup leaves it off in that window,
  and each page and section renders inside its own boundary. The page shows the error once in a
  toast and sends it to `PUT ui/mods/:name/error`, which keeps it in `ui/mods/<name>/main.error`
  with the hash of the `main.js` it is about, the mod's own stack frames alone; a `main.js` saved
  since starts with none. Settings → Mods lists every mod with its switch, which writes
  `mods.json` (`PUT ui/mods/:name`), and its error.
- **Safe mode:** `?safe` in the app's address (any page) runs no mods in that tab, through its
  reloads, until **Turn Mods Back On** on the bar it shows (`lib/safe-mode.ts`); Settings → Mods
  has **Reload without Mods**, and the desktop app has it in the View menu on macOS and the tray's
  menu on Windows, which work while a mod has the page frozen.
- **Trusted, not sandboxed:** a mod runs on the app's origin with all of its power, so it can do
  anything the owner can in the app, answering a task's card included. `connect-src 'self'` keeps
  its `fetch` and sockets to the app's own server, but an image or media from any https address
  still loads, and its address can carry data out. The routes are this computer's under Subspace
  and refuse a remote peer, as the look's are.
- **Not covered:** a mod that hangs the page's thread freezes that window until it is reloaded
  without mods; a task under Full Access writing a mod by a way the gate doesn't recognize, which
  a command run as the owner can; Tailwind classes the app's own pages don't use, which a mod
  styles with `app.style()`.

### Her side: server.js

`<data home>/ui/mods/<name>/server.js` is the mod's server half: an ES module whose default export
gets `mod` (eidolon.d.ts's `EidolonMod`) and keeps running while the mod is on, whatever window is
open or none, so a simulation goes on, and she gets its text and tools wherever she runs.

- **What it registers:** `mod.context(fn)`, text for each turn of hers; `mod.tool(spec, fn)`, a
  tool she calls as `mod__<name>__<tool>` (the name's hyphens as underscores, shortened with a
  hash past 64 characters); `mod.action(name, fn)`, what the mod's pages ask; `mod.store`, one
  JSON value; `mod.log` and `console.*`, Eidolon's log under `[mod <name>]`, 120 lines a minute.
- **Her follow-ups:** `mod.followUps.schedule({ chat, persona, at, note, autoPlay })`,
  `cancel(chat, id)` and `pending(chat)` plan, call off and list the mod's own, the one way a mod
  has her speak at a time ([chat.md](chat.md#follow-ups)); `autoPlay: true` has her voice message
  play as it arrives, the desktop app's window hidden included. The child's calls reach
  `chats/mod-follow-ups.ts` by name, through `mods/servers.ts`.
- **How it runs** (`apps/bot/src/local/mods/servers.ts`, `ModServers`): the ui folder hands it
  each list it finds, and each mod `mods.json` turns on with a `server.js` gets a child of its
  own, `jsRuntime()` (Electron's Node in the desktop app) with `--permission`, read access to
  the mod's folder by its real path (the ES loader resolves a module's path one part at a time,
  and a link on the way, macOS's `/var` among them, is a read the model refuses), no
  writes, child processes, workers, addons, WASI or inspector, `--max-old-space-size=128`, and
  an environment of `TZ`, `LANG`, `LC_ALL` and Windows' `SystemRoot` alone. The bootstrap
  (`mods/child.ts`) is plain JS run with `--input-type=module -e`, so no bundle ships a file for
  it; it talks over Node's IPC channel and exits as the channel closes. Measured on Node 24.22 and
  Electron 45.5's Node: home reads and spawns are refused, the folder is read, the network stays
  open (Node 24 has no network flag), and Node's docs call the model a seat belt for trusted
  code: the owner's approval of every mod change is still the gate.
- **Its life:** saved again, it stops and starts anew; turned off or the app stopping, it stops
  (SIGTERM, then SIGKILL after 2 s). A throw as it sets up, or 10 s without finishing, leaves it
  failed until it is saved again or turned off and on; a crash after that starts it again, after
  1 s and then 2 s, and the third within a minute leaves it failed. What went wrong lands in
  `ui/mods/<name>/server.error`, its last line `server.js sha256:<hash>` as main.error's is;
  a run that sets up takes it back. Settings → Mods shows each server half's state, its tools,
  its error and the last text it gave her (`UiMod.server`).
- **Her turns** (`mods/turns.ts`): the runner hands every turn of hers in a chat (an answer, a
  greeting, a report, a follow-up) and on a call of one the `Mods` provider, first, so its
  blocks sit farthest from the owner's line: each running mod's text, trimmed and cut at 2,000
  characters, as a developer block `模组 <name>：` and the text, just before the view's last
  user message, replaced every turn as the status block of her tasks is
  ([chat.md](chat.md#the-format)). A turn waits 1.5 s for it, a call's reply 400 ms; a mod that
  fails or misses it is left out and logged. A call's seed and a group call's opening drop the
  blocks the chat stored, as they do the status block: a group call, or one on a realtime model,
  asks for none. Its tools go only to her answers to the owner's lines in a chat, as her
  follow-up tools do, never to a report, a follow-up or a call; each call waits 10 s, and what
  the tool throws, or a mod that stopped, she reads as `{error}`.
- **Its store** is `ui/mods/<name>/store.json` (at most 1 MiB of JSON, written 250 ms after a
  change), which the ui folder's poll doesn't follow. The server keeps it and counts its changes:
  a set from the child names the last count it heard, and one made before a page's set reached it
  gets the value that stands back. Pages follow every store over `GET mods/live` (one stream for
  all of a page's mods, opened while one listens and the page shows) and read them with
  `app.store` and `app.useStore()`, which `lib/mod-stores.ts` keeps; `app.call(action, input)`
  runs an action (`POST mods/:name/actions/:action`, 404 `unknown-mod-action`, 503
  `mod-not-running`, 422 `mod-action-failed` with the mod's own message).
- **Under Subspace** the `mods/` routes are the active server's, where her side runs, while a page
  runs only this computer's main.js: a host never sends code to another computer's page. Her
  side needs the mod on the host; its panel needs it on the computer that shows it.

## In the desktop app

The desktop app (`apps/desktop`) shows this same app in its own window, at `eidolon-app://app/`,
and its main process adds the Bearer to every request, so the page never signs in
([desktop.md](desktop.md) has the app itself). Its preload gives the page three things; a browser
has none of them, and without them nothing below happens.

- **The bridge**, `window.eidolonDesktop` (`lib/desktop.ts`): `{platform, version, serverVersion,
  setTheme(setting), setLanguage(language), onCommand(callback)}`, `platform` being Node's name for
  the OS (`darwin`, `win32`). The page reports the theme *setting* (`light`, `dark` or `system`,
  never the theme System resolves to) and the active language (`en`, `zh-Hans`) once at start and on
  every change. `onCommand` hands it the menus' and the notifications' commands: `settings` opens
  `/settings`, `tasks` `/tasks`, `call` `/call`, `check-updates` triggers `checkForUpdates()`,
  `open-chat:<chat>` `/chats/<chat>`, and `open-task:<chat>:<task>` `/chats/<chat>?task=<task>` when
  the ids are valid, and `play-voice:<chat>:<seq>` plays her voice message that asked to play
  (`subscribePlayVoice`); one it doesn't know is ignored (`runCommand` in `lib/desktop.ts`). The members
  added since the first desktop release are optional, since a terminal's server can serve this page
  to an older app, and the page looks for each before it uses it: `chooseFolder()`, `loginItem()`,
  `setLoginItem(on)`, `terminalCommand()` and `setTerminalCommand(action)`, each a promise of main's
  answer
  ([desktop.md](desktop.md#the-window)); `unsaved(held)`; `revealModel({persona, model})`, which
  shows a character model's file in Finder or Explorer (Studio's Model Options offers it as Show in
  Finder or Show in Explorer); the [desktop updater](desktop.md#updates)'s `onUpdateState(callback)`
  (reads the initial `UpdateState` synchronously and subscribes to pushes), `updateCheck()`,
  `updateDownload()`, `updateInstall()`, and `updateSkip()`; the OS permissions panel's
  `permissions()`, `requestPermission(id)`, `openPermissionSettings(id)`, and `testLocalNetwork(target)`; and
  the [desktop companion](desktop.md#the-desktop-companion)'s: `companion()`, `setCompanion(change)`,
  `popOut()` and `resetCompanionPlace()`, each a promise of her state (`on`, `showAtLogin`, and
  `background`, true while background mode keeps her off screen); `linkCompanion()`, which asks main
  for a port to her page, and `feedingCompanion(feeding)`, whether a call she is on is up here;
  `onCompanionPick(callback)`, which hands the page her menu's picks for the call, `call`, `hang-up`,
  `mute` or `unmute`; and `onWindowShows(callback)`, whether the window shows, at once and at each
  change. `connectDesktop` passes each pick to whoever
  listens through `subscribeCompanionPick` at that moment, and drops one nobody does, and keeps
  the window's showing as a store (`windowShows()`, `subscribeWindowShows`), true in a browser, by
  which the call's provider and Studio's preview hold their stages while the window doesn't show, and
  `main.tsx` marks `<html>` with `data-window-hidden`, under which `index.css` pauses every
  animation. A studio text editor or Appearance's model draft with unsaved edits holds them through
  `holdUnsaved()`, counted, so the app hears `true` as the first hold starts and `false` as the
  last ends, for its quit and restart boxes.
- **The port** to her page, which isn't a bridge member, since the preload posts it: a window
  message from this window itself, tagged `{eidolon: "companion-port"}`, with one port, which
  `onCompanionPort` hands on. Main pairs the app page and hers once both have asked, and again
  whenever either asks. Over it this page tells her the active persona, the call and her chat
  ([avatar.md](avatar.md#the-desktop-companion)); the one thing her page asks of it is
  `appearance`, after her menu changed her model or her outfit, which has this page read her
  models, the personas and status again. Her menu's call picks never cross it: they come from main.
- **The marks** on `<html>`: `data-shell` (`mac` or `win`), `data-shell-glass` when macOS vibrancy
  or Windows 11 22H2+ Mica backs the window, and on macOS `data-fullscreen` while the
  window is fullscreen. The preload sets `data-shell` and `data-shell-glass` as `<html>` is created,
  before the page's script runs and before its first paint, and `data-fullscreen` as the window
  enters and leaves fullscreen; nothing in the page depends on when a mark lands. The chrome they
  turn on is in `index.css`, at its end, and the `shell:`, `mac:` and `win:` variants there style
  components in the desktop app and per OS. The desktop companion's page gets `data-companion`
  instead, never `data-shell`, `data-shell-glass` or `data-fullscreen`, and
  `window.eidolonCompanion` instead of `eidolonDesktop`, so `desktop()` is null there and her page
  asks `companion()`.

**The chrome.** The window has no title bar. A strip at its top stands in for it
(`components/title-strip.tsx`), with the window's own buttons, then **Go Back**, **Go Forward** and
the sidebar's toggle, plus a `<UpdateVersion />` badge when an update is available,
downloading, downloaded, installing, or in error (clicking it opens `<UpdateDialogHost />` mounted
in `router.tsx`; `<UpdateVersion />` also appears in Setup's header, and `lib/update-check.ts`
handles manual checks with Sonner toasts when idle). When `data-shell-glass` is set, `<html>` and
`<body>` keep a fixed transparent ground (`color-scheme: normal` on `<html>` so Blink paints no
opaque dark canvas and never flashes the window or titlebar on toggle) while standalone screens
paint `#root` solid; from `md` up while the sidebar is expanded, `[data-slot="sidebar-wrapper"]`
tints with `--shell-glass` (`color-mix(in oklab, var(--sidebar) 65%, transparent)`) over macOS
`vibrancy: "menu"` or Windows 11 22H2+ `backgroundMaterial: "mica"` (older Windows builds omit
`data-shell-glass` and keep `--sidebar` solid). On macOS from `md` up both the sidebar (`pt-(--strip)`)
and `#main` run full height edge-to-edge (`mt-0 rounded-none border-0`) with a full-height vertical
`::before` divider; on Windows the full-width top drag strip and the sidebar below it keep their
layout. When the sidebar is collapsed, `[data-slot="sidebar-wrapper"]` transitions to solid
(`--background` on macOS, `--sidebar` on Windows), and on macOS `#main` and `[data-main-header]`
stay at `top: 0` while `[data-main-header]` shifts `padding-inline-start` past the strip buttons
and the divider starts below `--strip`. Go Back and
Go Forward step through the Navigation API's entries, which hold the app's own pages alone, never
the loading page main showed before the first, and are disabled where there is none. The strip is
2.75rem tall, the row main centres the traffic lights on and Windows' caption buttons' height, or as
tall as the Window Controls Overlay's area for them where that's taller (`--strip` in
`index.css`). Its toggle stands in for the sidebar's own, the button in a chat's or the call's
header and `MobileBar`, none of which shows. A row marked `data-window-drag` stands in for the
title bar: the window drags by it, while its links, buttons and fields keep their clicks. The rows
are the strip, setup's header, and the strip atop an error, the sign-in screen and the loading
spinner outside the frame (`WindowDragStrip`, which renders nothing in the card: `BelowTitleStrip`).
No row of a page or of the sidebar is one, and the call bar never is. On Windows, and below `md`, a
page scrolls in the card below the strip, as setup's does below its header, so no scrollbar runs
under Windows' caption buttons, which take every press over them; on macOS from `md` up `#main`
scrolls full height under `PageLayout`'s sticky `--strip` frosted scrim or `[data-main-header]`. The
rows keep clear of the window's buttons, whose place
the overlay gives as `env(titlebar-area-*)`:

- **macOS:** the traffic lights sit at the strip's left, its buttons just after them, and setup's
  header starts after them too. Where they end is read off the area's width, since Electron reports
  its x 7 px short for the first frame of each resize. Fullscreen hides them, and drops every inset.
- **Windows:** the caption buttons sit at the strip's right, and setup's header ends before them.
- A sheet at either side opens below the strip, as the sidebar's does in a narrow window, and a
  dialog centres below it, so a tall one clears the window's buttons.
- Menus, popovers, dialogs, sheets and tooltips portal out of `#root` and never drag. A press on a
  drag row never reaches the page, so while one of them is open no row drags, and a press there
  closes it.

**What else differs:**

- **Home's footer** names both versions, as in `LAPLACE Eidolon 0.1.0 · server 0.13.0`: the desktop app's
  own, from the bridge, and the server's, from status, which may be a terminal's server it attached
  to.
- **Settings → Desktop** (`features/settings/desktop-card.tsx`), last before Advanced, shows only
  when the bridge has all four of `loginItem`, `setLoginItem`, `terminalCommand` and
  `setTerminalCommand`, or both of `companion` and `setCompanion`; elsewhere `?tab=desktop` leads to
  the default section. Its Desktop App card, "What LAPLACE Eidolon can add to this computer, each only when
  you choose it.", asks the bridge, never the server, and acts at once, its rows in this order, each
  only when the bridge offers it: **Open at Login**'s switch, with a note to turn LAPLACE Eidolon on under
  System Settings → General → Login Items while macOS waits for that, read again every 3 s until it
  does; **Desktop Companion**'s switch, which shows and hides the [desktop
  companion](desktop.md#the-desktop-companion), **Show at Login**'s, which has a launch at login
  show her before the window, disabled while she is off, and **Her Position**'s Reset Position,
  which stands her at the bottom right of the main display again, wherever she was dragged; and
  **Terminal Command**'s Install or Remove, with where it goes or is (on Windows a folder on the
  PATH, which a new terminal sees; on macOS a link, whose Install may ask for a password), or that
  another `eidolon` is there, which disables Install. A copy that can't offer Open at Login or the
  terminal command says why under each, its control disabled (`desktop-notes.ts`): background mode,
  a build that isn't the installed app, or a Mac copy outside the Applications folder. Under Desktop
  Companion it says when background mode never shows her, and while status names no active model for
  her, that she shows as her picture; her switches stay usable in background mode, where main keeps
  her off screen. The card reads her again every 2 s while it shows, since her menu's Hide, the
  tray, the Window menu and Pop Out switch her too. A failed change toasts where Show Logs is, and a
  cancelled password prompt says nothing ([desktop.md](desktop.md#open-at-login), [the terminal
  command](desktop.md#the-terminal-command)).
- **Settings → Permissions** (`features/settings/permissions-card.tsx`), after Desktop before
  Advanced, shows when the bridge offers `permissions`, `requestPermission`, `openPermissionSettings`,
  and `testLocalNetwork` (`offersPermissions`). It reads Microphone, Notifications (via
  `mac_notify.node` `UNUserNotificationCenter`), and macOS Local Network, plus Assistant Tools
  (Screen Recording and Accessibility on macOS), refreshes automatically on window focus, lets the
  owner trigger OS prompts or jump to System Settings, and includes a collapsible LAN **Test
  Connection** probe (with one-click fill from paired Direct Subspace servers).
- **Pop Out,** on the video screen of a call the active persona is on, while the bridge has
  `popOut` (`features/call/video-call.tsx`), before Hang Up: it turns the desktop companion on and,
  once she is drawn, main hides the window and the call goes on in it, the screen mounted; her
  menu's Open LAPLACE Eidolon, the Dock or the tray brings the window back.
- **The desktop companion's page,** `/companion` (`features/companion/route.tsx`): a route of the
  same `index.html`, outside the app's shell and its session gate, which would send a fresh install
  to `/setup`, lazy, with `Nothing` and `CompanionError` static on the route, so a chunk that fails
  to load still has a boundary, which tells main she isn't drawn. In a browser it renders nothing.
  In her window it paints nothing but her (`index.css`'s `html[data-companion]` rules: a transparent
  page whose `color-scheme` stays normal over the theme's, never a dark backdrop), draws the active
  persona's model, or her picture, and tells main when she is drawn
  ([avatar.md](avatar.md#the-desktop-companion)).
- **The desktop companion's feed,** `CompanionFeed` (`features/companion/feed.tsx`), in the shell's
  `CallProvider`: it renders nothing, and runs only while the bridge has `linkCompanion` and
  `feedingCompanion`. It asks for her port as it mounts, and over each new port tells her the active
  persona with her active model's stamp, then the call. It passes on her messages as they reach the
  open chat (`saidFacts` in `features/companion/chat-facts.ts`): only the active persona's, only
  what extends the log the page held, so nothing the page read and nothing a replay repeats is
  told, her words before a tool call included, a call's lines left to the call; and her voice
  messages as their bubble plays, pauses and ends (`VoiceBubble`'s `fact`). While a call of hers is
  up it tells main so (`feedingCompanion`), sends the call's direction as it changes, and reads a
  second meter on the call's track for her mouth about 30 times a second, in a group call only while
  her direction speaks. Her menu's call picks act here, as main hands them over: Call places
  `/call`'s call with her when `/call` can call (`callBlocker`) and opens `/call`, Hang Up hangs up,
  and Mute and Unmute set the microphone.
- **Choose Folder,** under Settings → Assistant Mode's folders while the bridge has
  `chooseFolder`: the native folder dialog, whose pick joins the draft on a line of its own unless
  a line already holds it (`appendPath`); saving decides, as for a typed one. A pick the list
  can't hold as it is, its path with a comma, a control character such as a line break, or
  whitespace at an end, joins nothing, and a toast says why.
- **Pictures and files open in place.** The window has no tabs: a picture in a chat or a call, the
  owner's or hers, opens in a viewer over the page with **Save** (`components/picture-viewer.tsx`),
  and a text file saves through `<a download>` (`features/chats/attachments.tsx`), which the desktop
  app turns into a Save dialog.
- **No terminal.** Where the browser's text sends you to the terminal, the desktop app's says to
  quit and reopen Eidolon, or where its logs are: **Show Logs**, in the Help menu on macOS and in
  the tray icon's menu on Windows (`DESKTOP_ERRORS` in `lib/labels.ts`, the restart's toast, a
  call refused for its session). Without a session, the sign-in screen asks for no link: it says
  the window isn't signed in, to quit and reopen Eidolon, and offers **Try Again**.
- **Nothing depends on an http(s) origin.** API calls are root-relative; the proof's key is
  `eidolon_proof_` there, with no port, and nothing writes it, since the window never trades a link
  code; and `eidolon-app:` is a secure scheme, so the notice that the microphone needs a secure
  page never shows.

## Chats

`/chats` talks with the personas, one or several at once, in text and voice messages or on a call
inside the chat, and keeps every chat in the data home (`<data home>/chats/`). The format, the
turn, the director, voice messages, calls and the API are in [chat.md](chat.md).

- **The page:**
  - The chats are in the sidebar ([The layout](#the-layout)), newest first, each with who it is
    with (her circle avatar alone, or a rounded-square grid of up to nine participants' avatars for
    a group), its name, its last line, when, and a badge (or dot when collapsed) for unread items of
    hers — messages, spoken tool calls and turn failures — that arrive while another view is open;
    the list polls every 2 s while any chat is active and every 15 s otherwise, and opening a chat
    marks its latest event read (`POST chats/:id/read`). The open chat fills the rest of the window,
    its lines in a centered column. With none open, `/chats` offers **New Chat**.
  - **The message box** floats at the foot of the column, with no bar behind it: the lines scroll
    under it and fade out above it, and the waiting bar, the call's dock and a reply that couldn't
    start stack above it, while a call with her model shows its screen over the column in the
    dock's place. Under the text is a row: the chat's permission picker
    ([Tasks](#tasks)) or whom the line mentions, then **Stop** while a reply runs, and the
    microphone or **Send**. A press anywhere in the box off its buttons puts the caret in the text.
  - **New Chat**, in the sidebar or on `/chats`, ticks one to six personas, the active one listed
    first, then **Start Chat** or **Start Group Chat**. One persona's greeting then streams in, the
    way a call greets; a group starts quiet, named by the short names of whoever is in it until it
    is renamed.
  - A row and the chat's header each have a menu with **Rename** and **Delete**; a row's shows in
    place of its time while the pointer is over it or it has the keyboard's focus, and always on a
    touch screen. Delete confirms in the page. The header's menu also has **Chat Settings**, a
    sheet saved as soon as a value is picked: **Reply Mode** (Auto, Text or Voice), which overrides
    every persona's own until it is changed; **Task Display** (Focus, Normal or Verbose), how much
    of her tasks the chat shows ([Tasks](#tasks)), which until it is chosen names the display
    Settings gives it; **Task Permissions** (Ask for Approval, Approve for Me or Full Access), what
    her tasks there may do without asking ([Tasks](#tasks)), which until it is chosen names the
    level Settings gives it; in a group, **Wait While I Type**, a switch, on until it is turned
    off ([chat.md](chat.md#the-chain)); and **Replies between Personas**, 0, 1, 5, 10 or 100
    (keeping an older custom value visible until changed), the chain limit. Task Display shows in
    every chat, and is the one way to change it during a call.
- **Commands:** the composer runs `/focus`, `/normal`, `/verbose` and `/stop` typed alone, in any
  case, after `/` or `／` ([Tasks](#tasks)). A command is never sent to her: a display command
  stores the chat's display, with a toast, and starts no reply, and one for the display the chat
  has set already only says so. A known command with anything after it (`/stop 2`), or a slash and
  ASCII letters alone that name no command and no skill the list below offers (`/foo`), is refused
  with a toast, and the draft stays. Anything else that starts with a slash, a path, a slash before
  words or a skill's name, is a line like any other (`features/chats/commands.ts`).
- **The `/` list:** a `/` or `／` that starts the draft opens a list above the box: the commands,
  each with what it does, while nothing follows the slash word, since they run alone; then, in a
  chat of hers alone while Assistant Mode is on and ready, the owner's skills her `start_task` can
  name, each with its description (`nameableSkills`, from `GET skills`), less one named as a
  command. Typing narrows it to the names that begin with what follows the slash, then those that
  hold it. The arrow keys move through it, Enter runs a command or puts a skill in, Tab puts either
  in, a click is Enter, and Escape closes it. A skill goes in as `/name ` before what the draft
  says, so the line names it for her task ([assistant.md](assistant.md#skills)); a pick closes the
  list, as a mention's does. A slash anywhere else, a path's or a sentence's, opens nothing
  (`slashAt`, `features/chats/autocomplete.ts`).
- **A group chat:**
  - The header's avatars open **In This Chat**, with **Add Persona** and **Remove Persona**.
  - Each run of a persona's lines starts with her avatar and short name, and the streaming text
    and the thinking dots name whoever answers next, from the decision before her turn.
  - The composer offers the participants' names after `@` (arrow keys, Enter or Tab, Escape),
    inserting one `parseMentions` reads back: her short name, or her name when another
    participant answers to the short one too. A pick closes the list, so the next Enter sends, and
    a quiet line in the box names whom the message mentions.
  - **Stop** and the thinking dots stay up across the whole chain, while the director decides
    between turns.
  - **While you type:** with Wait While I Type on, each change to a draft that holds words tells
    the server you are typing (`POST chats/:id/typing`), at once and then at most once a second,
    a key pressed since the last going out at the end of that second (`features/chats/typing.ts`).
    An answer waiting for you to be quiet waits on, with the thinking dots and **Stop** up.
  - A chain that ends with no one answering shows nothing more.
- **Why She Answered:** a quiet info button beside each reply the director chose opens
  **Why <name> Answered**, its decision: the source (mention, model or fallback), whose line she answered, and each persona's
  Addressed and Interested scores, with Invites a Reply.
- **Voice messages** ([chat.md](chat.md#voice-messages)):
  - **Recording:** while the text box is empty, a microphone takes the Send button's place.
    Holding it 350 ms or more records until it is let go, then sends; letting go off the button,
    Escape (unless it closes a menu or sheet) or the cancel button throws the take away. A shorter
    press is a click: it records until the next click, Enter or Space. A bar replaces the text box
    while it records, with its time out of 2:00, where it sends itself. A take under 0.5 s is
    dropped with a toast.
  - **What is recorded:** `audio/webm;codecs=opus`, else `audio/mp4` on Safari, sent to
    `POST voice` with the recorder's clock as `durationMs`.
  - **Without a hearing key** (`ChatContents.hearingRefusal`) or a browser that records, the
    microphone is disabled, with a tooltip linking to Settings → Providers. A take already
    recording can still be sent.
  - **The bubble:** play and pause, a seekable bar and the length, and the transcript folded under
    it, her cues as chips. Only one bubble plays at a time. The viewer's own shows **Transcribing…**
    until it is stored, then its transcript, or that no words could be heard in it; one the server
    refused stays, marked **Not sent**, with **Retry** sending the same recording again.
  - **Her voice replies** show **Recording a voice message…** while her voice speaks them, and
    play on their own, in order, when they answer a send from this tab while it has the focus.
    One that asked to play as it arrives (`autoPlay`, a mod's reminder) plays whatever page shows,
    each once (`takeAskedPlay`) and never while a call is up: the open chat's bubble takes one its
    stream brings while its tab has the focus, and plays it on without the focus in the desktop
    app, or in a tab that shows, and `VoiceAutoPlay` (`features/chats/voice-auto-play.tsx`) the
    rest, at the desktop app's `play-voice` with its window hidden too (rereading the chat list,
    so an open chat shows it as it plays), or in a browser from the chat list while the tab
    shows, a chat made since read from its start. Hidden, the tab starts none and keeps no list,
    and back in view it reads one at once to start from, so one that landed meanwhile never plays
    late. The shell mounts it anew for each host, and leaving one stops what plays and waits.
    Pausing one, or playing another, stops the rest. One whose voice failed is text, marked
    **Sent as text**.
  - **Retry** after a failed reply sends a voice message's transcript as text.
- **Images and text files** ([chat.md](chat.md#the-viewers-files)):
  - **Adding one:** the paperclip in the message box's row picks images and text files, a paste of
    a copied image or file into the text adds it (a copied page's words still paste), and a drop
    anywhere on the chat adds what is dropped, under a **Drop to Attach** cover while it is dragged
    over. A call takes none.
  - **On its way:** each is sent to `POST files` at once, as it is (`use-draft-files.ts`), a text
    file as `text/plain`, and the server makes an image ready, upright, stripped and scaled, and
    checks a text file is UTF-8. It shows over the text, an image as a thumbnail and a text file by
    its name, with a spinner until it is kept and an × to take it out. One the server refuses is
    dropped with a toast saying why; past 8, the rest are left out with a toast to send them with
    the next message.
  - **Sending:** Enter or Send takes the words and the files, or the files alone, once every file is
    up; the microphone shows only while there are neither. The line shows its images and files above
    its words, each opening its file from the chat's `files/`, and **Retry** sends them again.
- **The studio's Chats section** edits a persona's `chat.replyMode`, `chat.interests` and
  `chat.talkativeness` ([personas.md](personas.md#personayaml)), showing where each value
  comes from. Her `chat.maxRounds`, **Rounds per Reply**, is in its Advanced card.
- **Her lines** render through the SDK's `parseMarkup` like a call's transcript: cues as chips and
  tags as styles, never as HTML. A selfie shows as a photo, served from the chat's `files/`.
- **Her directions,** the free-form `[懒洋洋的，带点笑意]` most of her replies open with, show as
  small labels only under **Developer Mode**, the switch atop Settings → Advanced, which this
  browser keeps (`localStorage`'s `eidolon.developerMode`, `lib/developer-mode.ts`):
  - **Off,** the default, her bubbles, voice transcripts and call lines leave them out, in a chat
    and on `/call` alike (`withoutDirections` in `features/call/transcript.ts`), with the whitespace
    one would leave: no blank before her first words, no space her words don't need, no empty
    line. A line of hers that is a direction alone, as her words before a tool call can be,
    doesn't show, and a reply streaming in keeps the thinking dots until words follow its
    direction.
  - **Every open view** follows the switch at once, other tabs included.
  - **The same either way:** the log, what her voice reads, the chat list's last line and the
    desktop app's notifications, which both always leave directions out.
- **Her follow-ups** ([chat.md](chat.md#follow-ups)): while a persona in the chat has one planned,
  a quiet clock with how many sits in the header before **Call**, opening **Follow-ups**: each
  one's time on this computer's clock (Today, Tomorrow or Yesterday, else its weekday and date),
  whose it is in a group, **From the <name> mod** when a mod planned it, and her note, with an ×
  that cancels it (**Cancel Follow-up**, `features/chats/follow-ups-menu.tsx`). Her line telling
  a mod's is marked **From the <name> mod** under it, with a puzzle piece, so the owner knows what
  set it off. While `chats.followUps` is off it says none will be sent, linking to Settings →
  General, whose **Chats** card holds **Follow-ups**. They are read under the chat's own query
  key, so each read of the log reads them again. While one of her follow-up tools runs, her
  reply's quiet line reads **Planning a follow-up…** or **Calling off a follow-up…**, in every
  display, as her other tools' lines do; the log stores them as no card.
- **While she replies:**
  - Her words stream in, and a quiet line names the tool she is using, her task tools' included
    ([Tasks](#tasks)). Once a round of hers ends in a tool call, its words stay where she said
    them, as a line of hers above the tool's card, with no Why She Answered, and her next words
    stream in below it.
  - **Stop** cuts everyone off at once, even one finishing her message before a line just sent:
    what she said stays, marked **Interrupted**, and no line still waiting is answered.
  - Sending while she replies is allowed, and cuts no one off mid-sentence: a persona whose words
    have started streaming finishes her message, voice included, and the reply stops there; a
    reply still thinking or deciding who answers stops at once. Everyone chosen still answers:
    whoever an earlier line chose and hadn't answered goes first in the next reply, oldest line
    first, then whoever the new line chooses, each once. A line the director hadn't decided is
    decided again, and in a chat of one her next reply answers them all. A server restart forgets
    what it owes.
  - Each line sent shows below her words until it is stored, after the message she finishes, and
    one that fails stays, marked **Not sent**, with **Retry**.
  - A send supersedes the streams open before it once its own starts, with the viewer's stored
    line: until then the older one carries the words she is finishing, and after it only stores
    what it brings.
  - A selfie she was taking when Stop or a send stops her keeps rendering. Its quiet line stays,
    and the photo arrives later as a message of its own ([chat.md](chat.md#the-local-api)).
- **When a reply goes wrong:**
  - A failed reply shows its error with **Retry**, which sends the viewer's last line again.
  - A reply her provider stopped short, at its token limit or refusing, is marked **Cut off**, with
    the same **Retry**.
  - Neither offers **Retry** once that reply started a task: sending the line again would start
    another. A failure offers it only when no line of hers stands between it and the viewer's,
    her words before a tool call included; a reply cut off offers it past those words.
  - A mind with no key shows a notice with a link to Settings → Providers.
- **Reopening a chat mid-reply** picks the reply up again through `GET chats/:id/live`. The reply
  keeps running when the tab closes.
- **A call in the chat** ([chat.md](chat.md#calls)):
  - **Call** in the header calls her in a chat of one; in a group it opens **Who to Call**. She
    needn't be the active persona. It is disabled while the chat is in a call, by this tab's word
    or by `ChatContents.call`, and unavailable, with a tooltip saying so, while this tab is on a
    call anywhere else, or while no one in the chat can be called for want of a key, the tooltip
    naming the accounts (`ChatContents.missingCallKeys`).
  - **The dock** above the composer shows her avatar, ringed while she speaks, the call's state
    line, the call's notices, the mic's mute toggle, **Share Screen** and **Hang Up**. Hanging up
    closes it. A call
    that ends any other way stays docked with why, **Call Again** and **Close**. With her model,
    its picture is her model live, and **Expand** opens the screen.
  - **Her model:** when the persona called (anyone, on a group call) has an active model
    ([avatar.md](avatar.md#the-call-screen)), the call opens as a video call over the chat's
    column, named as the dock is: her model bust-up, or a tile per persona on a group call, the
    speaker's lit and moving her mouth, her picture for anyone without one; her name and the timer
    on top; a caption of the last thing said, dimmed once said, on or off as `localStorage`'s
    `eidolon.call.captions` remembers; her latest photo; the mic's mute toggle, **Captions**,
    **Shrink**, **Share Screen** and **Hang Up**; and the call's notices, the mic's pill and the
    waiting bar. The log
    under it is inert. **Shrink** docks the call, and a call that ends docks as one without a model
    does. A model that fails to load shows her picture, and the call goes on; when no one's model
    draws, the call shows as one without a model.
  - **Share Screen**, in a browser that can share a screen and in the desktop app, shows her a
    screen or a window as she answers, until **Stop Sharing Screen**, the browser's own Stop Sharing
    or the call's end ([voice-engine.md](voice-engine.md#the-shared-screen)). A browser asks which
    to share, and so does macOS's own picker in the desktop app on macOS 15 and later; elsewhere the
    desktop app shares the screen its window is on, without asking. A pill
    over the controls says **Sharing your screen**. A notice says why when it can't be shared, with
    **Open System Settings** in the desktop app on macOS, or when her realtime voice model on the
    call is shown no images.
  - **A group call** is answered as it connects, since no one greets on one: its state line never
    waits for an answer, and until the viewer speaks the log says everyone can hear them.
  - **The composer** waits, disabled and reading **In a call**, keeping any draft; Stop and the
    microphone are hidden, and a recording under way is thrown away. It takes the focus back when
    the call ends. In the tab's other chats during a call, text still sends, but the microphone is
    hidden.
  - **What is said** shows as it is said, on the chat's page, whenever it is open: below the call's
    start, the call's own transcript (`call-live.ts`) stands in for its stored lines, the viewer's
    words as they are heard and hers sentence by sentence as she says them, the rest dimmed until
    she has, with the thinking dots and the stuck notice of `/call`. The chat stores a line only
    once it is finished, her reply once all of it has played.
  - **What is stored** arrives through `GET chats/:id/live` as call lines, and takes the
    transcript's place once the call's end is stored after them: messages with a small phone mark,
    her cut-off ones marked **Interrupted**, with no Why She Answered, and her selfies as photos.
    The call's start and end are quiet centred lines, "Call with 奶绿 · 3:12" and "Call ended".
  - **Voice messages** stay quiet in every chat while any call is up in the tab, since the
    microphone would hear them: a call starting pauses the one playing, and none plays on its own,
    or waits to, until the call ends. Play still plays one.
  - **Another tab** that learns of the call from `ChatContents.call`, as a refused send rereads it,
    follows it too, and gets its composer back when the call ends.
  - **Her tasks on a call,** in a chat of hers alone: she starts, checks, steers and stops them by
    voice ([assistant.md](assistant.md#calls)). The card of a task she starts on the call is stored
    at its place in the log, which while the tab holds the call is under the call's separator,
    above its transcript, and among the call's lines once its end is stored. The waiting bar, with
    the card's buttons, sits above the dock, or in the video screen, where **Show Task**, or a link
    to one of the chat's tasks, docks the call first. A group call, a realtime one and `/call` have
    no tasks.
  - **The call belongs to the app, not the page** (`features/call/call-provider.tsx`): opening
    another chat or page keeps it, and the call bar brings it back. Hang Up, the call ending, a
    reload, opening setup, or losing the session (the sign-in screen) end it. The server hears a
    call end only over its connection, so a call hung up while it connects is muted at once and let
    go once its connection comes up or fails, within 10 s (`features/call/hang-up.ts`): closed
    sooner, it would leave the server's call, and the chat in it, up for about 30 s. The next call
    waits for it to go. While a call is up, another chat's **Call** and `/call`'s are unavailable
    and `/call` says you're in a call; the persona switcher, a persona card's **Make Active**, New
    Persona's **Switch to Her Now**, **Restart**, and importing or replacing a character model wait
    for its end, since the server refuses them during a call; Home's links into setup wait too,
    since setup sits outside the app's frame and opening it ends the call. Studio's Appearance says
    its changes show from her next call.
  - `/call` stays the standalone call to the active persona, with no chat. With her model, it shows
    the call's screen under its header, with the mic's mute toggle, **Type a Message**,
    **Captions**, **Transcript** and **Hang Up**; **Transcript** opens its transcript beside the
    call in a window at least 1024 px wide, or below it in a narrower one.
- **Spend:** a chat's requests are recorded in the usage ledger with `source: "chat"`.

## Tasks

Assistant Mode's tasks ([assistant.md](assistant.md)) start only in a chat, or on a call in one:
the owner asks her, and she calls `start_task`. Everything a task asks of the owner is answered in
that chat. She answers how it is going herself, and checks, steers and stops it with her task
tools.

- **The task card** (`features/tasks/task-card.tsx`) sits in the chat's log at her `start_task`
  call, found by the call's `started` result:
  - the goal, a status badge, the folder, its kind (**Kind**: Quick, Coding or Research, absent
    for any other), the model and its account, and the spend against the next pause;
  - while it waits on the owner, its question, **Start this task?**, whether it may read or write
    outside its folders, or whether it may fetch from a site, with **Deny**, **Always Allow This
    Folder** (**Allow Any Site** for a site) and **Allow Once**. A path's question shows the path
    it asked for and what an Allow grants: "Allow Once lets this task read everything in
    <folder> until it ends" ("read and write" for a write), or "<path> alone" when the question
    names no folder. A request to read outside its folders, or to write a path granted alone,
    offers only **Deny** and **Allow Once**: every task may read and write in a folder Always
    Allow adds, and tasks start there without asking, which the card's write question says,
    naming that folder. Each answer names the question it answers. At a start the account and model (the role's
    picker, with a live listing) and the web access (**Ask for Each Site**, **Any Site**, **No
    Web**) can be changed first;
  - for a command, **Let it run this command?**: the command whole, in one bounded box that
    scrolls rather than cuts, its hidden and control characters spelled out (`\u{202E}`,
    `visibleCommand`, `labels.ts`), its size above it ("312 characters · 15 lines") and, while
    more of it is below what the box shows, a fade and a line saying so, since an overlay scrollbar
    shows only once the box is scrolled (`CommandText`, `parts.tsx`, as on the bar and in
    Allowed Commands); the shell and the folder it runs in ("It runs in PowerShell in this
    folder:", `bash` when the question names no shell); that a command runs as the owner with
    no sandbox; **Stops at** the time its timeout would stop it, counted from now; and what each
    answer grants. **Deny**, **Always in This Folder** and **Run Once**. When the owner allowed it
    for good but the task has read outside content (`granted`), the card says why it asks again;
  - for a script, **Let it run this script?**: the start of its code in the same box, its hidden
    characters spelled out, with the whole code's size above it ("85 characters · 2 lines") and,
    when that start is cut, "…" and **Show All**, which reads the whole code from the task's
    transcript (**Show Less** puts the start back); "It runs with Node in this folder:" and the
    folder; that scripts run as the owner with no sandbox; **Stops at**; under `mods`, that it
    could change the app's mods, so it asks whatever the chat's level; and that its calls to the
    task's own tools get the same checks as its other calls, any that would ask the owner failing
    inside the script. **Deny** and **Run Once** alone: a script is a one-off, so nothing allows
    one for good;
  - for an MCP call, **Let it run <tool> on <server>?**: the server's hint, as the server's own
    claim; every argument, shortest first, with its size ("3,000 characters · 40 lines") and its
    head in a box, a cut head marked "…", and **Show All**, which reads the call from the task's
    transcript and shows each argument whole, escaped all the same; what each answer does, and,
    under No Web or once the task has read outside content, that tools always allowed ask again.
    **Deny**, **Always Allow This Tool** and **Run Once**. A read of a server's resources asks the
    same, as **Let it run read_mcp_resource on <server>?**, with no hint and its `server` and `uri`
    as the arguments ([assistant.md](assistant.md#mcp-servers)). Show All, a script's too, closes
    for each new question and reads the transcript anew (`questionKey`, `cards.tsx`): some providers
    reuse call ids, and a card can go from one question to the next without unmounting;
  - for its folder's own skills, as a run starts, **This folder has 2 skills of its own. Trust
    them?** ("…1 skill… Trust it?" for one): the folder as it lies on disk; a warning line that its
    `.agents/skills` holds them and that a skill can have a task run commands or send data off this
    computer; and what each answer does. **Don't Trust** and **Trust** alone: the route's `once`,
    this task alone, is the API's ([assistant.md](assistant.md#trusted-folders));
  - when Approve for Me's review sent the question to the owner (`review`), a line naming why,
    such as "Approve for Me asks you: this could send data off this computer." (`REVIEW_TEXT`,
    `features/tasks/labels.ts`), above the question's details;
  - for a spend, stall or unpriced pause, or an interrupted task, **Continue**, with the spend
    pause's amount at a spend pause;
  - while it waits on the owner (awaiting approval, paused or interrupted), the lines she passed
    on with `steer_task` that it hasn't read, under "She passed these on, and it reads them first
    when it goes on:", each quoted as plain text, never Markdown or HTML, without her `The
    assistant updates the brief: ` prefix (`QueuedLines`, `parts.tsx`, over `queuedLines`,
    `state.ts`). They sit between the card's details and its question, so an Allow or a Continue
    covers them, and the waiting bar lists them too. The manager's own answer lines aren't listed,
    and a running task, which reads hers before its next request, lists none;
  - the plan, the latest step (the tool and the head of its argument) on the card of the chat's
    newest running task, and the files it wrote;
  - **In the Background**, while the task is live: each command running in the background on one
    line, how long it has run, and when its timeout stops it;
  - notes on MCP servers the task works without, and why, and on tools the limits left out;
  - **Show Steps**, the transcript, followed live while it runs and read once otherwise: the
    worker's words in Markdown-light, a row per tool call whose result folds out, errors marked,
    the lines it was told (hers with their prefix) and the runtime's notices (a command's end, with
    a terminal icon), pauses, compaction as a divider, and its end. A `bash` or `powershell`
    row's head starts with the command's `#id`, as `bash_output` and `bash_kill` name it; an MCP
    row reads `server · tool`, and a `read_mcp_resource` row's head is `server · uri`. A
    `codemode` row's head is the start of its code, and it opens
    before its result is in too: **Show Code**, closed at first, holds the whole code, its hidden
    characters spelled out; once the result is stored, "It called these tools:" lists the
    script's calls in the order made (`transcript.ts` reads them from the result's `details`), each
    with its label, ✓ or ✗ and its time in the reader's language's units (`Intl`), the first 50
    and then "and N more"; then the output. A script's calls show only once its result is stored,
    with nothing live while it runs.
    Only the newest running task's card, and a card whose steps are open, follows
    `GET tasks/:id/events`: a follow holds one of the browser's six connections to the app while
    its task runs;
  - **Stop**, after a confirmation in the page, while it is live.
  - While Assistant Mode is off or not ready, Continue and every answer but a Deny at the start are
    disabled, as the server would refuse them, and a note says why, with a link to Settings; Stop
    still works.
- **The chat's display** ([assistant.md](assistant.md#display)) changes only what the page draws
  from the same events, and is set by the composer's commands or Chat Settings
  ([Chats](#chats)):
  - **Focus** leaves the cards out of the log (`displayedItems`, `features/chats/items.ts`), but
    for one Show Task or the Tasks list's `?task=` brings into view, which stays until the display
    changes. Her words before her calls and the waiting bar stay, and Retry still reads every item.
  - **Normal** is the card as above.
  - **Verbose** opens the steps of the newest running task's card by itself, on the follow it
    holds anyway. They stay shown through its pauses and its end while the page watched them, but
    close while it runs behind a newer running task, so the page follows one running task at most.
    A card read afresh keeps Show Steps, so a page never reads every ended task's transcript at
    once.
  - The owner's own Show Steps or Hide Steps holds until the display changes.
- **The chat's permission level** ([assistant.md](assistant.md#permission-levels)) is the picker
  in the composer, under the text, in a chat of hers alone while Assistant Mode is on
  (`features/chats/permissions-picker.tsx`): the level's icon and name, Full Access in the warning
  color, opening a menu of **Ask for Approval**, **Approve for Me** and **Full Access**, each with
  what it lets her tasks do, and, while the chat has none of its own, that it follows Settings.
  Chat Settings carries the same as **Task Permissions**, and Settings → Assistant Mode the app's.
  A pick is a `PATCH chats/:id` with `{ permissions }`; it stays usable during a call, when the
  composer takes nothing.
- **`/stop`** reads the chat's tasks afresh and opens a dialog of the live ones, newest first:
  **Stop this task?**, or **Stop which task?** with several, each row with its goal, its status
  and the card's **Stop**, and **Cancel**. A Stop closes it; with no live task, a toast says so
  (`features/tasks/stop-picker.tsx`).
- **The waiting bar** sits above the composer, in every display, while a task of the open chat
  waits on the owner: awaiting approval, paused or interrupted. It says what the oldest one waits
  for ("Waiting for your OK to work in ~/Git/x"; for a path, what an Allow grants: "Waiting for
  your OK to read everything in ~/Documents", "read and write" for a write, or the path alone;
  "Waiting for your OK to run a bash command in ~/Git/x", PowerShell for a PowerShell one, with
  the command in the card's box, shorter; "Waiting for your OK to run a script in ~/Git/x", with
  the code's size and its start in that box;
  "Waiting for your OK to run <tool> on <server>", with each argument's name and size; "Waiting
  for you to trust or refuse the skills in ~/Git/x", the folder as it lies on disk) and how
  many more wait, with the card's buttons, which share the card's model, web access and
  spend-pause field, and **Show Task**, which scrolls to the card. Above its buttons it lists her
  queued lines as the card does, since its Allow or Continue lets the task read them too. During a
  call it sits above the dock, or in the video screen. The Tasks list's waiting row says the same
  line.
- **Her task tools** show in the page's log only as `start_task`'s card. While one runs, her
  reply's quiet line reads **Starting a task…**, **Passing it on to the task…**, **Stopping the
  task…** or **Checking on the task…**, each with its icon (`TOOL_STATES`,
  `features/chats/labels.ts`).
- **Refresh:** once her log holds a `start_task` call, the chat page reads `GET tasks?chat=`, and
  polls it while a task is live, every 2 s while one runs and 5 s while one waits, so a line she
  passes on to a waiting task, and her stop, show at the next poll. When it sees a task end, it
  asks `GET live` every 2 s, reading the log again each time, until her report is in the log
  (`reportStored`, [assistant.md](assistant.md#calls)), or 60 s pass with no reply on the page; a
  cancelled `final` counts as her report, since it gets no turn, and so does a call's end that
  names it as told. Her report turn starts only once no reply runs in the chat, so the page
  doesn't ask while it carries a reply, and the 60 s count from the end of the last reply it
  carried. Her report turn streams in like any reply.
- **The Tasks list** (`/tasks`) is read-only: what she is working on and has done. A **Tasks** nav
  entry before Jobs, shown while Assistant Mode is on, counts the tasks waiting on the owner.
  - Live tasks come first, then ended ones, each newest first. A row has the goal, the status, her
    name and the chat's title (an untitled chat's day), the folder, its kind and the model, the
    spend and the age, and a waiting row says what it waits for.
  - A row opens `/chats/<id>?task=<task>`, which scrolls the card into view and rings it. A
    deleted chat's row reads **Chat deleted** and opens nothing.
  - There is no New Task, no button and no steps. While the mode is on but not ready, the problem
    shows above the rows, with **Open Settings**; while it is off, `/tasks` leads home.
  - The nav polls the list, every 2 s while a task runs, 5 s while one waits and 30 s otherwise.
- **Settings → Assistant Mode** holds the switch, the account and model (the role's picker,
  default OpenRouter), **Web Search Provider** and **Web Search Engine** (default OpenRouter `exa`,
  with "Web search is off: …" while the account can't search),
  the folders (full paths, never `/` or `~`; PUT settings also refuses, 400 `invalid-setting` with
  `GrantRefused`'s reason, any folder that is or holds home on disk, such as `/Users/<you>`,
  `/Users`, `~/.` or `~/..`; in the desktop app **Choose Folder** adds one from its folder dialog,
  [above](#in-the-desktop-app)), **Assistant Commands** (`assistant.bash`), the spend pause, the
  context and **Task Display**, the display each chat shows until it picks its own, says she starts
  tasks when asked in a chat, shows the problem while the mode isn't ready, and links to the Tasks
  list while it is on. Saving the switch off asks first while any task hasn't ended, counted from a
  fresh `GET tasks` ("2 tasks are running or waiting for you. Turning Assistant Mode off stops
  them."), and asks anyway when the list can't be read. Web Access's help on a start's card says a
  task may search without asking while search is on, and No Web's that each MCP call asks. Three
  cards follow it, whose buttons act at once:
  - **Models by Kind**: an account and model for quick, coding and research tasks, each
    "Same as Assistant Tasks (…)" until set, and for a kind that falls back, why
    (`features/settings/assistant.tsx`);
  - **Allowed Commands**: each command allowed for good, escaped in its box with its size, with its
    shell beside its folder (`bash · /Users/<you>/Git/x`, an entry from before PowerShell reading
    as bash; each in an element of its own, which the smoke matches whole) and **Remove**
    (`commands-card.tsx`); the help says each runs only in its folder and its shell, and what sets
    the grants aside: a page fetched, a web search or an MCP call, never what a command downloads;
  - **MCP Servers**: "Only Add Programs You Trust", which says too that every task reads a
    server's tool descriptions and that, unlike a web page, they don't make a grant ask again;
    each server with its description and command line as `mcp.json` writes it, an **Enabled**
    switch, its **Always Allowed** tools as chips whose × takes one back ("Stop Always Allowing
    <tool>"), a read's Always as `read_mcp_resource`, each `${NAME}` it needs that isn't set, and
    its problem; a switch or a chip is refused while `mcp.json` doesn't parse or is a link; a file
    that doesn't parse says no server starts until it is fixed; with none, where
    `mcp.json` goes and an example with `npx` and `docker run -i --rm --init` (`mcp-card.tsx`).
    The list is read again on focus, since the file is edited by hand.
- **Settings → Skills** (`skills-card.tsx`) lists the owner's skills from the data home's folder
  and the shared one, and the built-in ones ([assistant.md](assistant.md#skills)), searched by
  name, description or folder and filtered by source or by those switched off. A row has the name,
  its source as a badge (**Eidolon**, **Shared** or **Built In**), **Only When Named** for one that
  opts out of model use, its
  folder, the start of its description and its switch, and below, where a link leads, the skill of
  the same name that hides it (which has no switch), the catalog or her 150 names leaving it out,
  and its problems; the card warns once tasks' catalog is full, lists the `SKILL.md` files left
  out and why, and shows both folders in its footer. **Refresh** reads the folders again, as a
  focused tab does, and **Add Skill** writes a new one into the data home's folder from its name,
  description and instructions, checked as the server checks them (`new-skill-dialog.tsx`). A
  switch's or a new skill's answer replaces the list only after any read still under way is
  cancelled, so an older read can't put the old switches back. Its description says a task finds
  its own folder's `.agents/skills` once the owner trusts that folder on its card.
  - **Folder Trust**, below it (`trusted-folders-card.tsx`), lists the answers to tasks' trust
    questions, newest first ([assistant.md](assistant.md#trusted-folders)): each folder as it lay
    on disk, **Trusted** or **Not Trusted**, and **Forget**, after which the next task there
    follows the closest answer saved above it, or asks when there's none. It is read again on
    focus, since a card in another tab saves one.
- **Spend:** a task's requests are recorded with `source: "task"` and the task's id.

## Jobs

`POST /api/local/jobs` takes `{command, persona, options}`. Each command maps its typed options
to a fixed set of the CLI's flags; only the server adds `--persona`, a batch or a video is named
by id and looked up among her files, and an option the command doesn't take, or a string starting
with `-`, is refused. No request reaches `--yt-dlp-args`, a path flag, `--cookies`, `--force` or
`--clear-cache`.

| Command | Options | Runs |
| --- | --- | --- |
| `pipeline` | `batch`, `stages`, `abortOnError`, `transcribeConcurrency` (1–25) | `laplace-pipeline`; the batch is needed only with the download stage, the later stages take every video she has |
| `download` | `batch` | `laplace-download` over the batch |
| `expand` | `url` | `laplace-download --expand <url>`: one `entry` event per video a link lists |
| `transcribe` | `video`, `date` | one downloaded video without an upload date, as streamed on `date` |
| `refine`, `ingest-streams`, `ingest-facts`, `build-stream-catalog` | none | the command, for her |
| `plan` | `refresh` | `laplace-pipeline --dry-run` over every video she has |

A job is `node apps/cli/src/main.ts <command> --json …`, on the Node running the server
(`jobArgv` in `@eidolon/cli/job`), started in the data home, detached in its own process group,
so Ctrl-C in the terminal reaches only the server (on Windows, detached means without a console,
and outside the server's job, so a job outlives the server there too). Its files are in
`<data home>/jobs/` (0700): the record `<id>.json`, its stdout `<id>.ndjson` (the
[progress events](typescript.md#progress-events)) and its stderr `<id>.log`, both 0600. The
server tails the files, so a job outlives a reloaded page and the server itself. `GET jobs/:id`
is a snapshot reduced from the events (status, each stage's done and total, cost so far,
failures, the end of stderr, and whether the run's summary arrived); `events?after=<byte offset>`
streams the events from there; `log` is stderr, or its last MiB.

A job ends `succeeded` by its run's summary; `cancelled` when you stopped it; `interrupted` when
the server's own stop or restart stopped it, another signal did, or it ended while no server
watched; and `failed` when it died on its own.

- **Cancel and force stop.** `DELETE jobs/:id` saves why, then sends the CLI `STOP_MESSAGE` over
  its IPC channel, which the CLI takes as SIGTERM (`relayStopMessages`), since Windows has no
  SIGTERM to send: it starts nothing new, cancels what runs, and first finishes an index rebuild
  it is in, so a table is never left half built. The snapshot says `stopping` until it exits, and
  a repeat sends nothing, since a second stop makes the CLI quit at once.
  `DELETE jobs/:id?force=1` on a job already stopping kills it and what it started (`killTree`:
  its process group, or on Windows its tree through taskkill), which can leave an index without
  its table or its full-text index until the next ingest; the job page offers it as Force stop
  once a cancel has hung for 20 s. Nothing is killed on a timer. A job an earlier server started
  can't be stopped from here (409 `conflict`), since a server signals only the processes it
  spawned: its snapshot says `signalable: false`, and its page offers neither Cancel nor Force stop
  and says instead that it will finish on its own or be marked interrupted.
- **Interrupted and Resume.** Stopping the server asks its jobs to stop and kills none: one
  finishing an index rebuild runs on in its own process group (on Windows, as a detached process),
  and the next start watches it to its end. At a start, a record still `running` whose process is
  gone, or that began before the computer booted, ends as its events say, else `interrupted`.
  `POST jobs/:id/resume` reruns an interrupted, failed or cancelled job's request once, as a new
  job linked to it (`resumedFrom`, `resumedBy`); each stage skips the work already done.
- **Kept.** The newest 50 jobs. Plans and link previews (`plan`, `expand`) don't count: only the
  newest of each per persona is kept, and none survives a restart.
- **Plans** are cached per persona: a running or finished plan is answered again until a
  `pipeline`, `download`, `transcribe`, `refine` or `ingest-streams` job of hers ends, a batch is
  written, or a setting the plan reads (`PLAN_SETTINGS`: `transcription.model`, `refine.model`
  and `knowledge.index`) changes, in her files or the environment; `refresh: true` plans anew. A
  plan takes no lock. Saving one of those settings in the Videos tab asks for the plan again, and
  the paid run waits until the new plan is in.
- **Locks** are the CLI's, and the server never probes one: a job and a terminal run that need
  the same lock can't both run, and the second fails `locked`.

## The videos flow

The studio's Videos tab builds a persona's stream archive from links: a Bilibili series, a
YouTube playlist, or single videos. Personas speak Mandarin, and their videos should be Mandarin
streams; `transcription.language` sets the hint Soniox gets.

1. Each link runs an `expand` job, and its entries show as a preview: how many are new, their
   total length, and the disk their audio would take against the free space.
2. Confirming writes the new URLs as a batch (`POST personas/:id/batches`), in
   `<data home>/sources/<id>/lists/batches/`.
3. **Download**, which costs nothing: a `pipeline` job with `stages: ["download"]` over the batch.
   Before the first one the tab shows where yt-dlp reads cookies from
   (`sources.cookiesFromBrowser`, which the wizard sets to `none` on a new install).
4. A plan prices the rest: transcription and refinement, and what's left to index.
5. **The paid stages** run after you confirm, over every video of hers that still needs them,
   those in hand-made lists included, transcribing four at a time unless Advanced says otherwise.
   A video without an upload date waits for you to give the day it was streamed, which runs a
   `transcribe` job.

The table comes from the plan and follows the running job's item events as they arrive.

## Only the process environment: EIDOLON_NO_DOTENV

Both `load-env.ts` files, the server's and the CLI's, walk up from their folder to the first
`.env` and apply it over the environment. In a checkout inside another, that is the outer
checkout's `.env`; a git worktree without a `.env` of its own reads its main checkout's, wherever
the worktree lives. Either way it brings that checkout's keys and maybe its `EIDOLON_HOME`. `EIDOLON_NO_DOTENV=1`
skips it: the process environment is all there is, layered with the data home's settings files
as always ([personas.md](personas.md#layers)). Jobs inherit the environment the server started
with, the flag included, and the CLI's own `load-env.ts` applies the `.env` when the flag is
unset. Use it for smoke tests and clean runs:

```bash
EIDOLON_NO_DOTENV=1 EIDOLON_HOME=/tmp/eidolon-try pnpm local
```

## Strings and languages

The app speaks English and 简体中文 (`zh-Hans`), through [Lingui](https://lingui.dev). Strings are
the English source text, written inline in its macros: `` t`Save` `` from `useLingui()` in a
component, `t` from `@lingui/core/macro` in other code, a `msg` descriptor for a label a code picks
(`ROLE_LABELS`, `COMMAND_LABELS`, a `*labels.ts` module beside the feature), and `<Trans>` for a
sentence with a link or `<code>` inside it. A label keyed by a union type (`Record<JobCommand, …>`)
fails to compile when the union grows without it.

`pnpm i18n` (`lingui extract --clean`) writes every message into
`apps/web/src/locales/en.po` and `zh-Hans.po`; each new one then needs its `msgstr` in
`zh-Hans.po`, or it shows in English. A message's id is its English text, with any `context` that
sets two meanings of one word apart (`t({ message: "Done", context: "job status" })`), so renaming
a string orphans its translation unless you update its `msgid` in `zh-Hans.po` across every call
site before re-extracting. Nothing compiles the catalogs by hand: the Vite plugin turns `.po` imports into
one chunk per language, and `locales/i18n.ts` loads the one in use before the first render. The
language is the one the viewer last picked in this browser (`localStorage`'s `eidolon.lang`), else
the first Chinese or English entry in the browser's languages, else English.

`src/locales/catalog.test.ts` checks that both catalogs hold the same messages, none obsolete, and
that every Chinese one has the English one's placeholders and tags.

In Chinese a task is 任务, a job is 作业, and Assistant Mode is 助手模式. A task's statuses come
from `STATUS_LABELS` in `features/tasks/labels.ts`, and its plan's **Plan** carries the context
`task plan`, apart from the jobs' Plan command. A task's kind is 类型 (**Kind**, its labels with the
context `task kind`), **Run Once** 运行一次, **Always in This Folder** 在这个文件夹里始终允许,
**Always Allow This Tool** 始终允许这个工具, **In the Background** 后台运行中, and "Stops at
{time}" reads "{time} 自动停止". A script is 脚本 (一段脚本 on the bar, 这段脚本 on the card), and
its steps' **Show Code** is 显示代码 and **Hide Code** 隐藏代码. A trust question's **Trust** is 信任
and **Don't Trust** 不信任; Settings' **Folder Trust** is 文件夹信任, its badges **Trusted** 已信任
and **Not Trusted** 不信任, and its **Forget** the memory panel's 忘记. A command's shell keeps its
own name in every language, `bash` or `PowerShell` (`shellName`, `features/tasks/labels.ts`),
placed into the card's, the bar's and Allowed Commands' text. The task card's copy of the bot's
`STEER_PREFIX` (`features/tasks/state.ts`) is typed by the bot's constant, so changing one fails
typecheck until the other follows.

Her looks have words of their own, kept apart from her picture and her AI models: **Appearance** is
形象, its card **How She Looks** 她的形象, and a model's kind **2D Model · PSD2Live** 2D 模型 ·
PSD2Live or **3D Model · VRM** 3D 模型 · VRM. **Import a Model** is 导入模型, and a model's **Make Active** carries the context `model`
(设为当前形象), apart from a persona's (设为当前人设); the setting it writes, `appearance.model`, is
**Character Model** (当前形象). 头像 stays her picture, and 模型 alone (Mind's **Models**) her AI
models. Her moods' labels carry the context `mood` and her gestures' `gesture`
(`features/studio/appearance-labels.ts`). The preview's **Motion** tab is 动态, apart from her
gestures' 动作, and its **Head Turn** 转头幅度. A VRM Animation she plays is a motion, 动画
(**Motions** 动画, **Her Motions** 她的动画), and the names of her stances and reactions carry
the context `motion`.

Her delivery cues are 表演提示. The stage directions that **Developer Mode** (开发者模式) shows are
舞台提示.

The English capitalizes as laplace-chat's does. A short label is Title Case, with articles,
conjunctions and prepositions lowercased whatever their length and a phrasal verb's particle
capitalized: a button, a menu item, a heading, a setting's name, a tab or column label, an
`aria-label` (`Add Provider`, `Browser to Read Cookies From`, `Turn On Memory`). Everything else is
sentence case: tooltips, descriptions, toasts, placeholders, errors, statuses, and a heading phrased
as a sentence or a question (`Change the embedding model?`). `src/locales/title-case.test.ts` finds
every label by where it is written, through `apps/web/scripts/title-case.ts`: the elements and props
that take one, `label:` keys, and the `*_LABELS`, `*_TITLES` and `*_NAMES` maps, where an entry's
`body`, `help`, `hint`, `note` or `description` is prose (a map of sentences or statuses is named
otherwise: `EVENT_REASONS`, `OUTCOME_TEXT`). A heading phrased as a sentence with nothing in its
text to say so is listed in the test. The test files that need a macro stub `@lingui/core/macro` with `src/test/lingui-macro.ts` via
`vi.doMock` in that test file alone (never in a setup file), because Vitest's `web` project omits
Lingui's macro plugin and uncompiled macros throw when executed; keep macros out of modules
imported by tests.

## The browser smoke test

`node apps/bot/scripts/local-smoke.ts` (`--headful` to watch it; headless Chrome is killed on some
Macs) boots the server with `EIDOLON_NO_DOTENV=1`, a temporary data home and no provider key, and
walks the app in Chrome: `EIDOLON_CHROME` if it names a browser, else Google Chrome in
`/Applications` on macOS, and elsewhere the Chrome Playwright finds (its `chrome` channel).

- sign-in: the fragment removed, the cookie set, the proof in `localStorage` under the port's
  key and no other token in web storage; the cookie alone refused `proof-missing`, and taken with
  the proof;
- the wizard's keys step in English and 简体中文, with fake keys the providers refuse for free
  (`--offline` saves them without the checks); it finds each string by its English source text, in
  `zh-Hans.po` for the Chinese, so a string reworded without its catalog fails here;
- an OpenAI-compatible account for a fake embeddings server, added and checked in Settings →
  Providers, then picked for embeddings with a model from the server's own list;
- `credentials.json` at 0600, each key in its account, and no answer or log line holding a key;
- a saved prompt landing in the temporary home, with `personas/` byte-identical;
- a model in the studio's Appearance: the CC0 test rig (`apps/bot/test/local/fixtures/psd2live/`)
  picked for **Import a Model**, kept in her folder byte for byte with a `model.json` listing its
  Idle, Nod and Talk clips, its seven expressions and `HitAreaHead`, at 0700 and 0600, and not made
  active; the preview ready and drawing her under the app's CSP, which a screenshot of its canvas
  alone shows, then an expression held and a clip played on it, **Use Microphone** turned off and
  its tab left while the browser still asks for the microphone, which closes the audio its clicks
  started, and a line tried on it, which a stage made anew mid-line, as reduced motion makes one,
  ends at once; a mood put back while its Save is out, which stays put back once the answer comes;
  **Head Turn** set to 40% with the keyboard in the **Motion** tab and the rig's `ParamCheek` added
  to her Happy mood through **Add Parameter**, which one Save sends and the server keeps, then put
  back through the API;
  a PNG refused with the page's own sentence before any upload, and the rig cut short refused
  `invalid-model` with the app's, leaving no folder; then **Make Active**, which her summary and the
  status name, and **Stop Using**, so the chat call after it meets her picture;
- an `ingest-facts` job over two fact lines against that server, with the model picked, and the
  jobs page showing it done;
- a text chat with milky-green, her mind pointed at that server's streaming `/chat/completions`:
  New Chat and her greeting, a reply that streams in with its cue as a chip, the history after a
  reload, a picture and a text file added with the paperclip, shown over the text, kept with
  `201`s and sent with a line, which reaches her mind as an image part and the file's text and
  shows both, and Rename and Delete from the chat's menus, with `chats/` at 0700 and its log at
  0600;
- a group chat with a second persona made from no template, the director's Decisions requests
  answered by that server through an OpenRouter account pointed at it (the text chat already
  asks it `voice_moment`): no greeting, an @-mention the composer completes, the second persona's
  answer with her stop sequences and the group line in her request, the first's answer to her a
  hop later, and each line under its persona's name, before and after a reload;
- voice messages, with milky-green's voice and hearing on an OpenAI account pointed at that
  server's `/audio/speech` and `/audio/transcriptions` (OpenAI-compatible accounts offer
  neither): the microphone held down through Chrome's fake microphone, which plays a WAV the walk
  writes, the upload heard as `voice.webm` and its transcript shown, her text answer, then
  **Voice** in the chat's settings, her voice reply spoken with its cue taken out, playing on its
  own to its end, its file answering the player's `Range` request with a `206`, both bubbles after
  a reload, and the voice and hearing spend in the ledger;
- a call inside a chat, on the same OpenAI account, whose realtime transcription session the
  server accepts and hears nothing on, and whose speech it answers as a call's PCM, a quiet tone
  in syllables, four a second, which the walk's Chrome plays muted (`--mute-audio`): a line typed
  first, then **Call**, the dock, her greeting answering that line from the call's history and
  landing in the log with its phone mark under its separator, the composer waiting and a send
  refused `chat-in-call`; mid-call, Home from the sidebar showing **Ongoing Call** at the window's
  foot with **Hang Up** and **Return to Call** while the chat still holds the call and Home's setup
  links wait, the persona switcher's other personas unavailable, another chat's **Call**
  unavailable with its microphone hidden, `/call` saying you're in a call, and **Return to Call**
  bringing back the dock and her greeting as the call's own line; then **Hang Up**, the log's
  `call-ended` with `hangup`, the separators with the call's length, the composer back, and no
  server error during the call; then a second **Call** hung up the moment its offer is out, which
  the server ends within 10 s, storing its `call-ended`, the composer back;
- a video call in a chat of hers, the test rig made her active model: **Call** opening the screen,
  named as the dock is, her stage ready within 30 s; a line the fake hearing hears, answered
  `[开心地] 看得到呀，你也在笑！`, her mouth opening on the tone while she speaks, her words as the
  caption, her mood `happy`, and her mouth shut once she stops; **Shrink** docking the call with
  **Expand** in focus and her stage's same canvas, and **Expand** bringing the screen back,
  drawing again; Home showing **Ongoing Call** with no canvas in it, whose **Return to Call** brings
  the screen back on the same stage, and whose **Hang Up** ends the call; then a second call, her
  mouth moving on its greeting on the stage that call made. Its detail gives the longest
  main-thread task from **Call** to her stage ready. Where WebGL is refused, the call docks with
  her picture and no **Expand**, and the walk says so;
- tasks in a new chat with milky-green, last, since her answers in a chat of one are offered
  `start_task` once the assistant has a model: Settings → Assistant Mode set to the OpenRouter
  account at that server and a model typed into its picker, and her greeting offered neither
  `start_task` nor its hint; then
  - a task she starts for the viewer's line, offered `start_task` and her hint but none of her
    other task tools, and her line after it, reading the started result
    `{"task": …, "status": "awaiting-approval"}`; the card and the waiting bar asking to start it;
    弄好了吗 before **Allow Once** on the card, offered all four of her task tools, after a status
    block saying it hasn't started and ending on the line that names them, and again while the
    worker's first request waits, the block saying it runs;
  - the worker, answered by that server turn by turn with usage blocks that carry a cost, writing
    `index.html` in the task's temporary folder, then reading `notes.txt` in a second one outside
    its grant, which pauses the task, the card and the waiting bar naming that second folder as
    what Allow Once grants;
  - at that question, 具体到哪了 after a block saying it asks to read outside its folders, and
    `check_task`'s detail: the card's question, `index.html` written, and the `read` step with the
    path's head, the whole path reaching her mind only in `tool` messages; then a change she passes
    on through `steer_task`, queued in the task's inbox with her prefix and listed on the card
    (`[data-queued] blockquote`) until **Allow Once** on the path question lets the run read it,
    ahead of the owner's answer;
  - the task done with its spend as reported, the page on disk and `assistant.folders` unchanged;
    **Show Steps**' rows, her line among the lines the task was told; her call's `final` in the
    log, then her report turn, asked by the runner's nudge and offered none of her task tools,
    reading the worker's report only in her call's `tool` message, the page showing it, and the
    task marked reported;
  - a second task she starts, then stops with `stop_task` before it was allowed, after a block
    that lists it alone, waiting to start: cancelled and not denied, its `final` after her answer
    and no turn telling of it, the waiting bar gone, and the card showing it stopped with no Stop;
  - the chat's display, each command storing one `settings` event and asking her mind nothing:
    `/verbose`; a third task she starts with words before her call, stored as its `said`, read on
    her call message by her next round, which ends on its result, and shown once, above its card,
    whose steps stay closed while it waits; `/focus`, leaving no card in the log while her words,
    the waiting bar and her status block stay; **Allow Once** on the bar, then `/verbose` again,
    opening the steps of its card alone while it runs; `/stop`'s dialog of that one task, its
    **Cancel** leaving it running, then its **Stop** cancelling it with no line of hers and no
    mind request, its steps still shown; `/stop` with nothing left; `/foo` and `/stop 2` refused
    with the draft kept; then `/focus`;
  - the Tasks list showing the first done and the second stopped, with no button or field, the
    first's row opening the chat with the card in view, in focus its card alone, until `/normal`
    brings every card back;
  - a call in that chat, whose greeting holds none of the status blocks the chat stored, and no task
    tool, opening on the video screen since the walk makes the test rig her active model first; a
    line its fake hearing hears (`say`), and her `start_task` for it, with the hint, her next round
    reading the started result, and her call and its result stored in the chat under the call's id,
    between the call's lines; the card, and the waiting bar inside the video screen, asking to start
    it; **Allow Once** on the bar there, then her pointer to the card at the path question,
    answering the waiting nudge with no task tool and a block ending on the line for no tools;
    **Show Task** on the bar, docking the call with the card in focus and the bar above the dock;
    **Allow Once** again, then her word on the end on the call, answering the ended nudge
    with the worker's report only in her call's `tool` message; and after **Hang Up**, the call's
    lines and her call's events in order, no turn telling it again, the page on disk, and the
    Tasks list showing it done;
  - Models by Kind's Coding Task Model set to a second model at that server; a coding task she
    starts, her `start_task` schema requiring `profile`, whose card shows **Coding** and runs it on
    that model; its folder holding a skill of its own, which the card asks to trust once the
    start's **Allow Once** runs it, answered **Trust**; its worker's prompt listing that skill and
    the owner's, written into the temporary home, each with its location, and the worker reading
    the owner's `SKILL.md` there with `read`, though the data home is denied to any other read;
    then commands, each appending to a file in the task's folder: the first's
    card (the command in its box, padded with comment lines past what the box shows, with its size
    and, on the card and the bar, the line saying more is below, gone once the card's box is
    scrolled to its end; the folder, **Stops at**, **Deny**, **Always in This Folder** and **Run
    Once**, the waiting bar naming bash and the folder, and her answer meanwhile after a block
    saying it asks to run a command) answered **Run Once**; a `codemode` script, which the worker
    was offered, listing the folder and reading what that command wrote through `tools.ls` and
    `tools.read`: the task pausing on it with its code as the question's head and a 120 s timeout,
    the card asking **Let it run this script?** with **Deny** and **Run Once** alone, the waiting
    bar naming the folder, answered **Run Once**, and the worker reading back what it returned;
    the same command asking again, answered **Deny**, which `task.json` keeps; the next answered
    **Always in This Folder**, which `GET assistant/commands` lists with `shell: "bash"`, and run
    again unasked; online, a fetch of example.com allowed once, after which that command asks again
    with `granted` and the card says why; and a `sleep 20` that moves to the background, listed
    under **In the Background** and in her block while it runs, whose end's notice wakes the
    worker, who reads it with `bash_output`. **Show Steps** lists the read, the commands, the
    script, whose row lists its `ls` and `read` calls under **Show Code**, and the notice; Settings'
    **Allowed Commands** lists the one allowed for good, `bash` and its folder each in an element
    of its own, whose **Remove** empties `allowed-commands.json`; Settings' **Skills**
    lists the data home's and the shared skill, and switches the shared one off in `skills.json`;
    and its **Folder Trust** lists the task's folder as **Trusted**, whose **Forget** empties
    `trusted-folders.json`, still 0600;
  - an `mcp.json` naming `packages/assistant/test/fixtures/mcp-server.ts`, run on the smoke's
    Node with `echo` its one tool: a task whose worker calls it twice, its card naming the tool, the
    server, the server's read-only hint and the argument with its size, answered **Run Once**, then
    **Always Allow This Tool**, which `mcp.json` keeps at 0600, the server's process gone once the
    task ends; a second task, called `other` and showing no kind, whose call runs unasked; then
    Settings' **MCP Servers** taking the Always back;
  - the chat's permission picker in its message box: **Approve for Me**, stored as the chat's
    `settings` event, under which a task outside `assistant.folders` starts with no card and
    runs the command its fake review allows, then asks about the one writing outside its folder,
    the card saying why, answered **Deny**; **Full Access**, in the warning color, her
    `start_task` description saying commands run unasked, under which a task starts and runs its
    command with no review and no pause; then **Ask for Approval** again;

then stops the server and deletes the home. It refuses to start when either `load-env.ts` would
apply a `.env` or use another data home, and exits 0 when every check passes, else 1, after the
server's last warnings.

### A real call: `--call`

`--call` calls the active persona from the call page itself, with real keys. It rebuilds the app,
leaves `EIDOLON_NO_DOTENV` unset so the server applies the `.env` above the checkout, and keeps the
temporary data home: it refuses to start when that `.env` sets `EIDOLON_HOME`, or puts
`MEM0_HISTORY_DB_PATH` outside the home, naming the variable and never its value. Chrome always
shows (with a fake, silent microphone) and plays the bot through the speakers. The persona must be
milky-green, whose template needs no index: recall is simply off. It checks:

- the call connecting, the greeting in the transcript, and the bot's audio playing in the call's
  `<audio data-call>`;
- a typed question and its reply, text and audio;
- with `--selfie`, a same-origin `/api/selfie/` picture in its 3:4 box within 90 s;
- Fish markup shown as chips, its directions left out as Developer Mode is off, never as `[…]` or
  `<tag>`;
- no bot error, page error, console error or CSP violation, and the page showing the call ended
  after Hang up;

then prints the transcript and each turn's stages (LLM runs, tool calls, speech, audio, the
picture) timed from the turn's start. Unless `MEM0_ENABLED` is turned off, the call is remembered
like any other: as the local viewer's, for that persona.

**Which checks.** `--call` is paid and uses the real keys in the `.env`: about one short call to
Soniox, OpenRouter and Fish, and `--selfie` adds one image. Run it after changing the call page
(`apps/web/src/features/call`), the offer or ICE routes, or anything a call runs through, with
`--selfie` when selfies are involved. The walk without `--call` stays free; run it for everything
else.

## Troubleshooting

- **"The web app is not built"** (exit 2): `pnpm build:web`, or start with `pnpm app`.
- **The page asks you to open Eidolon from your terminal**: the link is over 10 minutes old, or
  the cookie or the proof is gone (cleared site data, another browser profile). Run the same
  command again: a running Eidolon prints a fresh link and exits. Pasting the link into that page
  works too.
- **421**: the app was opened through a name other than `localhost`, `127.0.0.1` or `[::1]`, or
  another port. From another computer, use `ssh -L`.
- **403 "Only Eidolon's own pages … may call its API"**: the request came from another page, such
  as a browser extension, another app on localhost, or `dev:web` talking to a server not on 7860.
  A site built on `@laplace.live/eidolon-sdk` needs its origin in `EIDOLON_LOCAL_ALLOWED_ORIGINS`,
  then a restart ([listed origins](#security)).
- **"local-token is readable by other users"** (exit 1): `chmod 600` it, or delete it to sign
  everything out and make a new one.
- **"port 7860 is taken by another program"** (exit 1): pass `--port`.
- **"Eidolon is already running on this data home"** (exit 2): another start serves it, on the
  port the message names. Use that one, or stop it first.
- **Keys, or a data home, you didn't expect**: a `.env` further up was applied. Set
  `EIDOLON_NO_DOTENV=1`.
- **Memory is off, or 503 `unavailable`**: `memory.enabled` is off, an embedding or
  memory-extraction key is missing, or the local memory store cannot be opened; turn it on, set the
  keys in Settings → Providers, and ensure `memory.dir` is writable.
- **A restart banner**: a saved value is read only at boot. Restart from Home or Settings; it is
  refused during a call, or while one is connecting, and it interrupts running jobs, after asking.
  Setting the value back doesn't clear it: a call may have read the changed one.
- **A job reads `interrupted`**: the server stopped or restarted while it ran. Resume it from its
  page.
- **A task reads `interrupted`**: the server stopped while it ran. The next start resumes it while
  Assistant Mode is on and ready; otherwise press **Continue** on its card in the chat.
- **She says she can't use the computer, or never offers a task**: Assistant Mode is off or not
  ready (Settings → Assistant Mode says why), or the chat holds more than her, or the call is a
  realtime or group call.
- **A cancelled job stays `stopping`**: it is finishing an index rebuild, which can take a while
  on a large archive. Wait, or Force stop it and run that ingest again. A job an earlier start
  of Eidolon ran has no Force stop: it will finish on its own or be marked interrupted.
