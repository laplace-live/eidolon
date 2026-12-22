# The mobile app

LAPLACE Eidolon for iOS and Android (`apps/mobile`, the private package `laplace-eidolon-mobile`,
bundle and package id `live.laplace.eidolon.mobile`) is a remote for the owner's own Eidolon: it
pairs with the local app on their computer over [Subspace](subspace.md) and shows her chats, her
tasks and her calls from there. It runs no server and holds no provider key; everything it shows
comes through one end-to-end encrypted tunnel, direct on the same network and through the Relay
anywhere else. It is an Expo SDK 58 app (React Native 0.88, New Architecture, Hermes) with native
UI on each platform.

```text
apps/mobile/
  index.ts              the entry: polyfills, the push task, then the router
  app.config.ts         native settings; android/ and ios/ come from `expo prebuild` (gitignored)
  metro.config.js       bundles shared source in place, swaps five web modules for phone ports
  src/app/              screens (Expo Router): welcome, scan, pair, (tabs)/chats|tasks|settings,
                        chat/[id], chat/new, chat/settings, viewer, call
  src/components/       ui/ (the kit, .ios.tsx and .android.tsx), chat/, AvatarStage, LockGate
  src/lib/subspace/     the paired computers and the tunnel to the one in use
  src/lib/call/         the call client and its state
  src/lib/push/         registration, keys, Android's task, taps
  src/lib/webcrypto/    the part of SubtleCrypto Subspace calls, for Hermes
  src/web/              phone ports of the web modules Metro swaps out
  stage/                her avatar's page for the call screen's WebView
  modules/              local Expo modules: eidolon-udp, eidolon-call-audio, eidolon-ui
  targets/              the iOS notification service extension
```

## Running it

```bash
pnpm install                      # the root workspace: the stage page builds from the SDK there
cd apps/mobile && pnpm install    # the app's own
pnpm ios                          # or `pnpm android`: builds the stage, then builds and runs
pnpm start                        # Metro alone, for a build already installed
pnpm typecheck && pnpm test       # the app and the stage page; the pure modules' tests
pnpm i18n                         # extract strings into src/locales/*.po
```

Pair with the code in the computer's Settings → Subspace → Share This Computer: a QR code, and the
`eidolon://pair?code=…` link it holds.

- **Testing against a checkout:** quit the desktop app first. On the same data home `pnpm app`
  prints the running app's link and exits, and the phone keeps talking to the desktop app's server.
- **A simulator has no camera:** copy the link, then Enter Pairing Link → Paste, or open it with
  `xcrun simctl openurl booted '<link>'` or
  `adb shell "am start -a android.intent.action.VIEW -d '<link>'"`.
- **`ios/` and `android/` take `app.config.ts` only at prebuild**, and `pnpm ios` and
  `pnpm android` prebuild only a folder that is missing: after a change there, or a new
  `google-services.json`, run `pnpm prebuild --platform <ios|android>`, which recreates it.
- **An iPhone build signs itself on its first run:** in a project with no team, `pnpm ios --device`
  picks one of the Mac's Apple Development certificates, writes its team into both targets (the app
  and `EidolonPush`) and lets Xcode make their profiles and register the phone. A team set at
  prebuild (`APPLE_TEAM_ID`) skips that step, and a profile Xcode hasn't made yet then fails the
  build.
- **A debug build loads its JavaScript from Metro:** an iPhone over the Wi-Fi it shares with the
  Mac, once the app may use the local network; an Android phone through the `adb reverse` that
  `pnpm android` sets on its cable. A build used away from the Mac carries its own:
  `pnpm ios --device --configuration Release`, or `pnpm android --device --variant release`, which
  signs with the debug key.
- **A notice waits 8 s and is dropped once its chat is read** ([subspace.md](subspace.md#push-notifications)):
  test with the app in the background and the chat closed on the computer. On Android test a
  release build: the app's JavaScript opens the notice, and a debug build that a push starts has
  none without Metro.

## A project of its own

`apps/mobile` is not in the root workspace (`pnpm-workspace.yaml` lists `!apps/mobile`): it has its
own `pnpm-lock.yaml`, so a mobile dependency never touches the root lockfile, which the bot image is
built from. The root `tsconfig.json` and the workflows that build images leave it out; Biome checks
it with the root config; `.github/workflows/mobile.yml` runs its typecheck and tests.

The app still shares source with the rest of the repo, bundled by Metro from where it stands:

- **`metro.config.js`'s `SHARED` map** resolves `@eidolon/subspace/{protocol,tunnel,relay-contract}`,
  `@eidolon/chat`, the markup half of `@laplace.live/eidolon-sdk` and the motion pools of its
  avatar entry to their source files. A shared file's npm imports resolve from the app's
  `node_modules`, so the versions of what both sides import (`zod`, `@tanstack/react-query`) are
  held equal by `apps/cli/test/phone_versions.test.ts`.
- **The web app's data layer runs here unchanged.** `@/…` is `apps/web/src`, as in the web app (the
  app's own alias is `~/`). The chat and task queries, the reply stream, the call's phase and
  transcript reducers and the labels are the web app's files; Metro swaps five of them by resolved
  path for the ports in `src/web/`: `lib/api.ts` (the same calls over the tunnel, with `Bytes`
  standing for an upload's Blob), `lib/feedback.ts`, `lib/bundled-motions.ts` (the bundled motions
  from the app's own assets), `features/chats/presence.ts` and `features/companion/chat-facts.ts`.
  The typecheck follows the swaps through `tsconfig.json`'s `@/` paths (all but `lib/api.ts`,
  whose types the port shares), so a web file imports a swapped module by its `@/` path.
  `apps/web/src/phone.test.ts` fails when a web change pulls a browser-only import into what the
  phone bundles.
- **`packages/subspace/src/tunnel/`** is the Subspace client on the standard WebSocket with no
  `node:*` import, which the phone pairs and connects with, and the computer too, on `ws` sockets.

## Connecting

`src/lib/subspace/hosts.ts` keeps the paired computers (`hostsStore`, in SQLite) and one
`TunnelClient` to the active one (`linkStore` is its state as the UI reads it). A computer's device
token never leaves the Keychain or Keystore (`expo-secure-store`, this device only). The client
dials the direct address first and the Relay after 2.5 s, redials with backoff, and is checked
whenever the app comes forward or the network changes. A paired phone acts as the owner on that
computer, which the pairing screen says before anything pairs.

Hermes has no WebCrypto. `src/lib/webcrypto/subtle.ts` is the subset Subspace's handshake and frames
use: X25519, HKDF and SHA-256 from `@noble`, once a connection, and AES-256-GCM from `expo-crypto`
natively, on every frame. `src/polyfills.ts` installs it as `globalThis.crypto.subtle`.

## Screens

The UI kit (`src/components/ui/`) has an `.ios.tsx` and an `.android.tsx` of each piece, and each
is the platform's own control, not a drawing of one. A screen says what it needs as data and the
kit hands that to the system:

- **Bars (`Header.types.ts`).** A title or a title view, `items` (each a button, or a menu of
  actions), `search`, and `dismiss` for a sheet. iOS makes them the native stack's bar items,
  pull-down menus and search field (`Stack.Toolbar`, `Stack.SearchBar`), which iOS 26 draws on
  Liquid Glass and groups itself; Android makes them Compose's top app bar, icon buttons and a
  dropdown menu under its item, and `search` turns the bar into a field.
- **Forms (`Form.types.ts`).** Settings pages are sections of rows: `link`, `switch`, `value`,
  `text`, `check`, `picker`. iOS draws SwiftUI's `Form` with its toggles, menus and text fields;
  Android draws Material 3 list items in one Compose tree that scrolls itself, and a picker row
  opens a dialog of its choices. A form that is the whole page takes
  `title` and brings its own large title on iOS: UIKit's bar can't follow a list that scrolls
  inside SwiftUI.
- **Buttons, switches, spinners** are SwiftUI's and Compose's through `@expo/ui`. A large filled
  button is `glassProminent` where Liquid Glass exists.
- **Glass (`Glass.ios.tsx`)** is `expo-glass-effect`'s `GlassView`. The chat's composer and the
  call's buttons float on it over the content; Android gives the same pieces a tonal surface.
- **Tabs** are the system's (`NativeTabs`), with a badge for chats with something unread and for
  tasks that wait on the owner. iOS 26 folds the bar away while a list scrolls down.
- **Sheets and previews.** New Chat is a form sheet on iOS with a close button and a filled
  confirm item in its bar. Its `Screen` and `Form` take `sheet`: the page paints nothing and the
  form drops its own ground, so the sheet is the system's glass over the chat list. A long press
  on a chat row shows the chat as a preview with a menu.
  Android starts a chat from an extended floating button (`Fab`) that shortens to its icon once
  the list moves, and a long press opens a menu at the finger.
- **Questions (`src/lib/confirm`).** `confirm()` and `inform()` resolve once answered: the
  system's alert on iOS, a Compose `AlertDialog` on Android, drawn by the `<DialogHost />` the
  root layout mounts.

Colors are roles in `src/const/colors.ts`, mirrored as Tailwind tokens in `src/global.css`.
`bubble` and `onBubble` are the saturated fill that white text stands on: the owner's message,
the send button, and on iOS every filled control (a switch, a filled button, a confirm item). The
dark theme's `primary` is a pale tint for text and icons and carries no white text. `Text` names
its color with `tone`; a text with a color class of its own takes `tone="none"`.

On Android 12 and later, Settings → Wallpaper Colors swaps the brand palette for Material You's
(`src/lib/theme.ts`): `withWallpaper` maps the system's roles onto ours, `themeStore` holds both
schemes' palettes for `useColors()`, which Compose and native props read, and
`Uniwind.updateCSSVariables` repaints the classes. It is applied again each time the app comes
forward, since a new wallpaper restarts the Activity and not the JavaScript.

Strings are Lingui macros with `en` and `zh-Hans` catalogs, extracted together with the two web
label files the app renders.

A chat is read only while the owner looks at it: `useMarkRead` gets `ready` when the app is in front
and the chat is the screen in focus. A backgrounded app keeps running for a while, and a reply
marked read there would never be pushed.

A task's card (`src/components/chat/TaskCard.tsx`) shows in the chat, at her call that last set the
task going, and on the Tasks tab: the goal, where it stands, its question with the answers, and
Stop. In Focus a chat shows only the cards that wait on the owner. The task's state, its labels and
its requests are the web app's modules ([web-app.md](web-app.md#tasks)), but each side words its
questions itself, this app in the card and the web app in its waiting bar, so a new kind of question
needs its words here too; the typecheck fails until it has them.

## Calls

`src/lib/call/client.ts` is a SmallWebRTC and RTVI client over `react-native-webrtc`. Signalling
goes through the tunnel (`GET /api/ice-servers`, `POST` and `PATCH /api/offer`); media goes straight
to the computer when the tunnel is direct. Through the Relay it goes inside the tunnel: the native
module `modules/eidolon-udp` opens a loopback UDP socket, the answer's candidates are rewritten to
it (`rewriteSdpAnswer`), and each datagram crosses as a `CALL_UDP` frame.

`modules/eidolon-call-audio` routes the call to the speaker or the earpiece. On Android it also
runs a foreground service of the microphone type for as long as the call lasts, with a "Call in
progress" notice: without one Android mutes a background app's microphone and may freeze it. iOS
keeps the call's audio going through its `audio` background mode. The call screen's Type button
sends a typed line, which she answers aloud.

### Her avatar

On a call with one persona who has a model, the call screen shows her through the SDK's stage in a
WebView (`src/components/AvatarStage.tsx`); a group call pictures whoever speaks.

- **The page** is `stage/main.ts`, built with its worker, the PSD2Live runtime and the VRM code into
  one file, `assets/stage.html`, by `pnpm build:stage` (`scripts/build-stage.mts`, gitignored
  output; `pnpm ios`, `android` and `start` run it first). The WebView loads it as HTML under
  `https://stage.eidolon.invalid/`: opened as a file its origin is opaque, and WebKit lets an
  opaque origin's worker read no Blob, so every texture fails to decode.
- **The model** is streamed to a file on the phone once, named by its hash, and read into the page
  in 384 KiB base64 pieces, eight in flight at most, which the page acknowledges.
- **Her motions,** a VRM model's, are the ones the computer's call plays (`loadCallMotions`, the
  web app's `lib/motions.ts`, [avatar.md](avatar.md#the-call-screen)): hers through the tunnel, and
  the bundled idles from the app's own assets, which `pnpm build:stage` copies from the web app
  into `assets/motions/`. They follow the model into the page in the same pieces, so a slow one
  never holds her up, and the page hands them to the stage once the last is in.
- **Reduced motion** is `prefers-reduced-motion` as the WebView reports it when the page opens: no
  clip and no motion, as on the computer's call.
- **A 3D model's textures are decoded at 1024 px on the longer side** (`stage/textures.ts`, wired
  into the SDK's loader by the build). One 110 MB VRM carries 52 textures of 3024 px, 1.9 GB
  decoded, and Android's low-memory killer took the WebView at 2.2 GB; at 1024 px the same model
  shows in about 11 s on the simulators with the WebView near 1.1 GB.
- **Her mouth** follows the loudness the server sends beside her audio (`requestData.mouthLevels`,
  [voice-engine.md](voice-engine.md)), and the call's RTVI events steer her gaze and mood as they do
  on the web.

## Notifications

The server side, the sealing and the Relay's gateway are in
[subspace.md](subspace.md#push-notifications). On the phone:

- **Registration (`src/lib/push/register.ts`)** runs when the computer in use connects, and when the
  switch, the previews switch, the language or the push token changes: the system's permission, the
  native token (`getDevicePushTokenAsync`, APNs or FCM directly), a 32-byte key of this phone's for
  that computer, then `PUT /api/local/push`. Settings says why notifications aren't coming when
  they aren't: the permission is off, no token came, the computer's Eidolon is older than
  notifications, or it has no Relay account to send through. Turning the switch off, or forgetting
  the computer, sends `DELETE /api/local/push`.
- **Keys** are one a paired computer, so the key that opens a notice also says which computer it
  came from. iOS keeps them in the app group's defaults (`group.live.laplace.eidolon.mobile`), where
  the extension reads them; Android in the Keystore.
- **iOS** opens a notice in the notification service extension
  (`targets/notification-service/NotificationService.swift`, added to the Xcode project by
  `@bacons/apple-targets`): CryptoKit's AES-GCM over `e`, then her name, her words, a thread per
  chat, and the target under `eidolon` in the notification's fields. What APNs carried, "New
  activity", stays when no key opens it.
- **Android** gets a data-only FCM message, which `expo-notifications` hands to the task in
  `src/lib/push/task.ts` with the app in front, behind or not started; the task opens it and shows
  a local notification, one a chat. `index.ts` imports the task before the router, because a push
  can start the app with no screen and nothing under `src/app` loads until one is drawn.
- **A tap (`src/lib/push/respond.ts`)** switches to the notice's computer and opens its chat, or the
  Tasks tab for a task with no chat, once the first screen has settled. With the app in front, a
  notice for the chat on screen shows nothing.

### What a build needs

- **iOS:** the Push Notifications capability and the app group, for the app and its extension, under
  `APPLE_TEAM_ID`. `EIDOLON_MOBILE_RELEASE=1` signs for APNs's production service (the default is
  the sandbox, which no TestFlight build receives from); the phone tells the computer which.
- **Android:** the Firebase config for `live.laplace.eidolon.mobile` at `apps/mobile/google-services.json`
  (gitignored), or wherever `GOOGLE_SERVICES_JSON` points.
- **The Relay:** the APNs key and the FCM service account (`EIDOLON_RELAY_APNS_*`,
  `EIDOLON_RELAY_FCM_SERVICE_ACCOUNT` in [`.env.example`](../.env.example)).

## App lock

Settings → App Lock covers the app at launch and each time it returns from behind
(`src/components/LockGate.tsx`) until Face ID, Touch ID, the fingerprint or the device's own lock
passes. The switch only turns on where the phone has such a lock, and a phone whose lock was since
removed opens: there is nothing left to ask for.

## Building a release

`eas.json` has `development`, `preview` (an internal build that signs for production pushes) and
`production` profiles. Locally, `pnpm prebuild` writes `ios/` and `android/` from `app.config.ts`,
the config plugins and `modules/`, and Xcode or Gradle builds from there.

## Testing

- `pnpm typecheck` checks the app and, under its own `stage/tsconfig.json`, the stage page with the
  SDK source it bundles; `pnpm test` runs the pure modules (the crypto subset against Node's, a
  notice sealed by the host's own code, the texture sizes); `pnpm exec biome check apps/mobile`
  from the root lints.
- Everything else is checked on the iOS simulator and the Android emulator, both headless, with
  Maestro flows against a local app on a scratch data home.
- The notification service extension's class compiles on macOS (`swiftc` with a small `main`
  feeding it requests), which is how it is run against notices the host's `sealPush` made.

## Things that will bite you

- **`xcrun simctl push` skips the notification service extension**: the simulator adds the request
  directly. It shows the fallback alert, and a tap still routes when the payload carries `eidolon`.
- **Asking for the push token announces it to token listeners too.** A listener that asks again
  loops; `register.ts` syncs only on a token it hasn't seen.
- **`expo-image-picker`'s `cameraPermission: false` strips the permission from the whole app**, the
  QR scanner and calls included.
- **A screen pushed while the first route is still the gate is replaced with it.** The gate
  (`src/app/index.tsx`) redirects; a tapped notification waits for the path to leave `/`.
- **`expo prebuild` in a non-interactive shell clears `ios/` and `android/`**, and the build caches
  inside them.
- **Metro needs a restart after `package.json`'s `main` or `metro.config.js` changes**, and when it
  reports `EMFILE`.
- **Two color classes on one element resolve by the stylesheet's order, not the class list's.**
  A `Text` with `className="text-white"` and the default tone drew the owner's message in dark
  ink on blue. Name the color with `tone`, or pass `tone="none"` beside a color class.
- **`withUniwind(GlassView)` draws no glass.** `Glass.ios.tsx` renders the raw `GlassView` with
  `style`, and puts `className` on a view inside it.
- **React Native draws an inverted list upside down, and iOS 26's blur at a scroll view's edges
  then lands on its far end**: on the chat log it covered every line and stayed. The log is a
  FlashList that isn't inverted: it opens at its end (`startRenderingFromBottom`) and follows new
  lines while it is near there (`autoscrollToBottomThreshold`), and iOS blurs it under the bar as
  it does any list. The message box is a bar of the app's own, which iOS knows through
  `UIScrollEdgeElementContainerInteraction`: `modules/eidolon-ui`'s `attachScrollEdgeElements`
  adds it, and the log softens under the box too.
- **FlashList draws nothing in a long-press preview**, where it can't measure its window. In a
  preview `ChatLog` lays out its last lines plainly from the bottom of the preview's set height
  (`CHAT_PREVIEW_SHARE`), so the preview shows how the chat ends.
- **UIKit shrinks a large title only for a scroll view down the screen's first-child chain.**
  `Screen.tsx` renders the content before the bar (bar items mount views of their own) and leaves
  its wrapper unpainted on iOS, so React Native flattens it away; the page color comes from the
  screen's `contentStyle`.
- **Compose draws no slot that is added after its bar mounts.** `Header.android.tsx` always
  renders the navigation icon's slot, empty when there is no way back.
- **An Android icon inside a Compose button is text in the icon font** (`Glyph.android.tsx`), so
  its symbol's name is in the view hierarchy: with a menu open, a Maestro `tapOn: "Settings"` can
  match the menu's gear.
- **An image view keeps what it drew under a file's address.** Her picture
  (`GET /api/local/personas/:id/avatar`, asked for only when the persona has one; without one she
  gets a letter on a color of her own) used to be saved under her id, and a picture changed on the
  computer never showed: SDWebImage and Glide both served the old one, and Glide ignores
  expo-image's `cacheKey` for a file. `versionedFile` (`src/lib/files.ts`) names the copy by its
  content's hash.
- **A page shown in a link's preview has no navigator.** `Header.ios.tsx` renders nothing there,
  and the chat screen leaves out its composer and marks nothing read.
