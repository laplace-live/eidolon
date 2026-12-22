# Avatars

A persona can have character models: 2D models made in
[PSD2Live](https://github.com/tsunehimatoi/psd2live), drawn with PSD2Live's runtime, and 3D VRM
(0.x and 1.0) `.vrm` models, drawn with [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm)
and Three.js. Eidolon never makes a model. The owner exports a `.p2lrt` or `.vrm` and imports it in
the studio's Appearance section, which previews it and makes one of her models the one she shows,
face to face on a call ([The call screen](#the-call-screen)) and, in the desktop app, on the
owner's desktop ([The desktop companion](#the-desktop-companion)). The SDK's avatar entry draws a
model and moves it with her: her mood from the cues she writes, her mouth from her voice, her gaze
and gestures from a call's turns, and a VRM model's body through VRM Animation motions
([VRM motions](#vrm-motions)). Models and her own motions live only in the owner's data home, so
only the local app shows them.

The kinds are `psd2live` ("2D Model · PSD2Live") and `vrm` ("3D Model · VRM"). A `.p2lrt` is
PSD2Live's own format and needs no Cubism Core; Live2D is Live2D Inc.'s trademark for Cubism models,
so Eidolon never calls these Live2D. In the app the feature is **Appearance** (形象), since "avatar"
is already her picture and "models" her AI models, and the wire and server types are
`CharacterModel*`.

```text
packages/sdk/src/avatar/                 @laplace.live/eidolon-sdk/avatar: the stage, OffscreenCanvas
                                         worker (worker-client.ts, worker-entry.ts, worker-protocol.ts),
                                         direct(), loadAvatarModel, moods, mouth, framing and motion
                                         pools (pools.ts)
packages/sdk/src/avatar/psd2live/        the PSD2Live adapter: runtime.ts loads the wasm, rig.ts
                                         and renderer.ts are the ported web player, model.ts the
                                         model the stage draws
packages/sdk/src/avatar/psd2live/wasm/   PSD2Live's runtime, byte for byte, with its licenses
packages/sdk/src/avatar/vrm/             the VRM adapter: inspect.ts (pure GLB/VRM check),
                                         loader.ts (@pixiv/three-vrm/nodes + embedded ImageBitmap
                                         textures + LAPLACE_outfit), gpu-textures.ts (2 MiB strip
                                         WebGPU texture uploads), idle.ts (A-pose, relaxed hands,
                                         blink, breath), motion-player.ts (VRMA motions on her
                                         bones) and model.ts (WebGPURenderer VrmModel)
packages/sdk/src/avatar/vrma/            VRM Animation files (file.ts: readVrma, writeVrma), Unity
                                         humanoid clips converted to them (unity.ts), and their math
apps/bot/src/local/psd2live.ts           the .p2lrt upload check: the same wasm on the local server
apps/bot/src/local/vrm.ts                the .vrm upload check: pure GLB 2.0 + VRM 0.x/1.0 check
apps/bot/src/local/vrma.ts               the .vrma upload check: GLB 2.0 + VRMC_vrm_animation
apps/bot/src/local/appearance.ts         her models on disk, which routes/appearance.ts serves
apps/bot/src/local/motions.ts            her motions on disk, which routes/appearance.ts serves too
apps/web/src/lib/motions.ts              motion files and the bundled motions' credits; loadCallMotions,
                                         what a call reads on the computer and the phone
apps/web/src/lib/bundled-motions.ts      the bundled motions' files: the phone app swaps in its own copies
apps/web/src/lib/motion-pools.ts         a model's pools, with no asset: the phone's avatar page bundles it
apps/web/src/assets/motions/             the bundled idle motions (.vrma), credited in NOTICE
apps/web/src/features/studio/            the studio's Appearance section
apps/web/src/components/model-stage.tsx  Studio's stage, which falls back to her picture
apps/web/src/features/call/              a call's stages, its video screen and its tiles
apps/web/src/features/companion/         the desktop companion's page, and the main window's feed
apps/bot/test/local/fixtures/psd2live/   tml.p2lrt, the CC0 2D test rig
apps/bot/test/local/fixtures/vrm/        test.vrm, the redistributable VRM 1.0 test model
apps/bot/test/local/fixtures/vrma/       nod.vrma, a 1 s head nod the SDK's writeVrma made
apps/motion-viewer/                      the Motion Viewer, a local tool for picking VRMA motions
                                         ([The Motion Viewer](#the-motion-viewer))
```

**Licenses.** PSD2Live's runtime and its web player are MIT (`Copyright (c) 2026 PSD2Live
contributors`). `rig.ts` and `renderer.ts` are ported from the player and keep its MIT header, and
the wasm ships unchanged beside its `LICENSE` and the licenses of the crates compiled into it;
`packages/sdk` keeps `LICENSE-psd2live` and `THIRD_PARTY.md`, and `NOTICE` has a PSD2Live section.
`@pixiv/three-vrm` and `three` are MIT npm dependencies of `@laplace.live/eidolon-sdk`. The three
bundled idle motions are MIT too, pixiv ChatVRM's and StayStill's, and `NOTICE` credits both
([VRM motions](#vrm-motions)). Everything else here, the SDK's own avatar code, the server's routes
and checks, and the studio's section, is Eidolon's, under the AGPL-3.0. PSD2Live's editor is
GPL-3.0, and Eidolon never bundles or runs it, nor Cubism Core. A model's own license is its
author's, and so is a motion's the owner imports: both stay in the data home, and the page fetches
their files with the session's proof, which a service on another port can't send
([web-app.md](web-app.md#security)).

## A persona's models

```text
<data home>/personas/<id>/models/<model>/
  model.p2lrt | model.vrm   the file as imported, byte for byte
  model.json                what the check read of it, and the owner's settings for it
```

- **Only in the data home.** The app reads a persona's models from her folder in the data home
  alone, never from a template under `personas/`, and writes them through a temporary file and a
  rename. A folder that lacks either file, or holds a `model.json` the app didn't write, lists
  nothing.
- **The id** is the folder's name, which the server makes from the uploaded file's name: without
  `.p2lrt` or `.vrm`, NFC and lowercase, each run of anything but `[a-z0-9_-]` a `-`, at most 64
  characters, `model` when nothing is left, then `-2`, `-3`… past the names taken. It is never a
  path a request gives, nor an id written into `model.json`, and every route checks the one it is
  sent against the persona ids' pattern, `^[a-z0-9][a-z0-9_-]{0,63}$`, before looking it up.
- **`model.json`** holds `format` (1), `name` (the file's name without `.p2lrt` or `.vrm` until the
  owner renames it, a rename being one line of 1 to 64 characters), `kind` (`psd2live` or `vrm`),
  `file` (`model.p2lrt` or `model.vrm`), `size`, `sha256`, `importedAt` and `updatedAt`, then:
  - `inventory`, what the runtime read of the file: the version of the runtime that read it, the
    generator (`psd2live 3.8.4`), the canvas, the clips (id, name, group, duration, looping),
    expressions, hit areas, parameters with their ranges and defaults, parts, pose groups, whether
    a parameter has the LipSync role, and how many texture pages;
  - `framing`, `{call, companion}`, each a box of the rig's canvas or null for the SDK's default
    ([Framing and outfits](#framing-and-outfits));
  - `look`, from 0 to 1, how far her gaze turns her head, body and eyes: 1, as far as the runtime
    turns them, for a `model.json` written before it
    ([Direction and behaviors](#direction-and-behaviors));
  - `moods`, `moodParameters` and `gestures`, the owner's choices alone: a mood to up to two
    expression ids, a mood to up to eight of the model's parameters, each once at a value within
    its range (`{}` for a `model.json` written before it), and a gesture to a clip id
    ([Moods](#moods));
  - `outfits`, up to 32, and `outfit`, the one she wears, or null;
  - `motions`, a VRM model's motion pools, the owner's choices alone: a category to up to 16
    (`MAX_POOL_MOTIONS`) of her motions or the bundled ones, each once (`{}` for a `model.json`
    written before it; [VRM motions](#vrm-motions)).
- **The active model** is her `appearance.model` (`APPEARANCE_MODEL`), set through
  `PUT /api/local/settings` with `{"appearance.model": id}` for her persona, which refuses an id
  that names no model of hers (`invalid-setting`). While it is unset, or names a model she no
  longer has, she shows her avatar picture ([personas.md](personas.md#personayaml)). Removing a
  model clears her own `appearance.model` when it named it, never the environment's. A persona's
  summary and the status carry the active model's id, name, kind, `sha256` and `updatedAt` as
  `appearance.model`.

A rig PSD2Live generates carries standard names, which the SDK's defaults go by: the expressions
`smile`, `sad`, `angry` and `surprised`, plus `shy`, `sleepy` and `gloom` when the rig has their
parameters; the clips `Idle`, `Blink`, `Nod`, `Shake` and `Talk`; the hit areas `HitAreaHead` and
`HitAreaBody`; and the LipSync role on `ParamMouthOpenY`.

Importing one:

- **Only a `.p2lrt` or `.vrm`**, recognized by its bytes (`P2LRT\0\0\0` for `.p2lrt`, Binary glTF
  2.0 `glTF` + version 2 for `.vrm`), whatever its name: an empty file is 400 `bad-request`, and
  anything else is 415 `unsupported-media-type`.
- **At most 200 MiB** (`MAX_MODEL_BYTES`, 209,715,200 bytes), counted as it streams: past that it is
  413 `payload-too-large`, and nothing is kept.
- **Validated before it is kept.** For `.p2lrt`, the server runs the wasm the SDK ships
  (`psd2liveDir()`, `data/psd2live/` in the npm package), in a fresh instance for each upload: every
  chunk's CRC is checked, and every texture page must be a PNG inside the file. For `.vrm`,
  `apps/bot/src/local/vrm.ts` validates the GLB 2.0 container, the `VRMC_vrm` (1.0) or `VRM` (0.x)
  extension, the 15 required VRM humanoid bones, supported `extensionsRequired`, and that every
  buffer and image is embedded inside the GLB binary chunk as PNG, JPEG, or WebP. What either check refuses is
  400 `invalid-model` with its reason, control characters stripped and at most 200 characters.
- **Loaded within 5 s** (`LOAD_DEADLINE_MS`) for `.p2lrt`, timed in a worker first, since
  PSD2Live's runtime load grows with the square of a rig's hit areas and a 200 MiB file can hold
  enough to take it minutes: a rig that takes longer is 400 `invalid-model`, its load ended at the
  deadline, and only one that loaded within it is loaded again on the server's thread. The test rig
  padded to 200 MiB with a chunk the runtime doesn't know takes the worker under 0.1 s, and the
  check 0.04 s. For `.vrm`, `vrm.ts` bounds texture, sampler, and keyframe inspection directly on
  the server's thread.
- **An inventory of at most 1 MiB** (`INVENTORY_BYTES`), counting its text and 64 bytes an entry,
  about a hundred times the test rig's, since every list and status reads it back: a rig past it,
  which no export comes near, is 400 `invalid-model`, refused before the list or name that would
  pass it is read.
- **Never during a call** (409 `call-active`), for an import or a new file alike: loading a rig
  holds the server for a moment, which a call would hear.
- **Import never activates.** A new model has no settings of its own, and she shows what she showed
  before until the owner makes it hers.
- **A new file** for a model (`PUT …/:model/file`) passes the same checks and keeps the model's id,
  name, look, framing when its kind (`psd2live` or `vrm`) is unchanged (switching kinds resets
  framing to `{call: null, companion: null}`), and the moods, mood parameters, gestures and outfit
  entries that still name what the new file holds. Outfit and mood parameter values are clamped into
  the new ranges, a mood left with none of its expressions goes back to its default, and one left
  with none of its parameters holds none.
- **The file** is served only under its current SHA-256 (`GET …/:model/file?sha256=`), as
  immutable, and only to the app's pages: it takes the session's cookie and proof, where her avatar
  picture takes the cookie alone. A browser keeps it for good, while the desktop app's page fetches
  it again on each full load; either page keeps it in memory for a minute once nothing shows it.

Her motions, which the pools of any of her VRM models may name ([VRM motions](#vrm-motions)), live
beside her models, in her folder in the data home alone:

```text
<data home>/personas/<id>/motions/<motion>/
  motion.vrma               the file as uploaded, byte for byte
  motion.json               format (1), name, size, sha256, duration (seconds) and importedAt
```

- **Only a `.vrma`:** a GLB 2.0 file whose `VRMC_vrm_animation` animation moves a humanoid bone,
  checked by `vrma.ts` without Three.js, which refuses what the SDK's `readVrma` can't read, a file
  decoding past 2^24 key values (`MAX_MOTION_VALUES`) or running past 10 minutes
  (`MAX_MOTION_SECONDS`) included, and reads the same duration (`parity.test.ts`). An empty file
  is 400 `bad-request`, bytes without a GLB 2.0 header 415 `unsupported-media-type`, what the
  check refuses 400 `invalid-motion` with its reason, and a file past 32 MiB (`MAX_MOTION_BYTES`)
  413 `payload-too-large`. Studio converts a Unity humanoid `.anim` into a `.vrma` in the page
  before uploading it, so the limit holds the `.vrma` it makes, a small part of the clip's text.
- **The id** comes from the file's name as a model's does, `motion` when nothing is left, never one
  of the bundled motions' (`BUILT_IN_MOTIONS`), and the name is numbered past her other motions'.
  Unlike a model, a motion imports during a call too: its check is a quick read.
- **Deleting one** takes it out of every pool of her models first; a pool it leaves empty is
  dropped, as though the owner had never chosen one.
- **The file** is served under its current SHA-256 as immutable, as a model's is.

The routes, their answers and their errors are in [web-app.md](web-app.md#the-api).

## Studio's Appearance

The studio's **Appearance** section (形象), after Voice, holds **How She Looks** (她的形象), which
lists her models, and below it, once she has one, a card named after the model picked there, its
preview ([web-app.md](web-app.md)):

- **Import a Model**, or a file dropped on the card, uploads a `.p2lrt` or `.vrm`; given a folder
  or zip holding one (such as a PSD2Live `web` export), it takes the model file out and leaves the
  rest, a web export's `p2l.js` and wasm included. The card lists her models, with an **Active** badge on the one she shows. **Make
  Active** sets her `appearance.model`, with a hint while none is active, and **Model Options**
  holds Rename, Replace File and Remove, Stop Using when clearing her own `appearance.model` would
  change what she shows, and in the desktop app Show in Finder or Show in Explorer.
- **The preview** draws the model on the SDK's stage, or her picture when it can't, with the tabs
  **Test**, **Framing**, **Motion**, **Moods** and **Outfits**, which edit one draft that Save
  sends:
  - **Test:** expression chips and clip buttons; **Try a Line**, which reads a pasted reply's
    direction and cues with the SDK's moods and plays them on the preview, billing nothing; **Use
    Microphone**, which moves her mouth through the mouth meter; and **Follow Pointer**.
  - **Framing** edits the call framing, a box of the rig's canvas, with the pointer and the wheel.
  - **Motion** sets **Head Turn**, the model's `look` from 0 to 100%, how far she turns her head,
    body and eyes toward what she looks at; while the tab is open she looks at the pointer on the
    preview, which shows how far. For a VRM model it also holds **Motions**, her pools
    ([VRM motions](#vrm-motions)), and **Her Motions**, and while it is open the preview frames all
    of her as her desktop companion does, the room her motions take included:
    - **Motions** lists every category in four groups, All the Time (idle, talking), On the Desktop
      (the stances and reactions, each saying when it plays), Gestures and Moods. A category shows
      its pool as chips, each playing its motion once on the preview (a Sitting one seated, as her
      sit stance plays it) or taking it out; **Default** while the owner chose none, the bundled
      motions showing; Reset; and a searchable picker of the motions it doesn't play yet, the
      bundled ones with their credits, hers, and **Import Files…**, which imports into that
      category. A pool takes up to 16 motions.
    - **Import Motions**, or a category's Import Files…, takes `.vrma` files and Unity humanoid
      `.anim` clips, which the page converts (`unityAnimToVrma`), a clip that keys some body parts
      moving only those, as under an avatar mask. Each is hers at once; the pool it joins is the
      draft's, which Save sends: the category Import Files was picked in, or for a file named like
      `drag__swing.vrma` the category before the `__`, which leaves its name. The Motion Viewer's
      `export/` copies are named so. A file whose pool is already full isn't imported.
    - **Her Motions** lists what she has, with its length, **Play** (unseated) and **Delete**,
      which takes it out of every model's pools.
  - **Moods** sets the expressions each mood shows and the parameters it holds, and the clip each
    gesture plays. **Add Parameter** searches the model's parameters for one to add to a mood, which
    then has a slider within the parameter's range; editing a mood's parameters tries the mood on
    the preview, as its **Try** does, and Reset takes away both its expressions and its parameters.
    On a model with no expressions the Moods heading says so in place of the expression chips, and
    a mood shows through its parameters alone. **Play** on a nod or a head shake with no clip plays
    the stage's own ([Direction and behaviors](#direction-and-behaviors)).
  - **Outfits** sets her outfits and the one she wears.
- **Under reduced motion** the preview plays no clip by itself, her idle included, while a clip
  played from the Test tab still plays.

## The SDK's avatar entry

`@laplace.live/eidolon-sdk/avatar` holds everything that draws and moves a model, as browser code
with no server half. Its API is in [client-sdk.md](client-sdk.md#avatars-eidolon-sdkavatar); this
is how the pieces fit:

```text
a call's events               → direct()       → DirectionState
the DirectionState            → directionOf()  → Direction      → stage.direct(direction)
an audio track                → MouthMeter                      → stage.mouth(meter)
the model and its model.json  → resolveSetup() → ResolvedSetup  → stage.show(model, setup)
each frame the stage applies what it was given to the model, then updates and draws it
```

- **The stage**, `AvatarStage`, owns a canvas's frame loop, `stage.hitTest(clientX, clientY)`
  (`Promise<string | null>`), and `stage.alphaAt(clientX, clientY)` (`Promise<number>`). Each frame
  it applies the latest direction (her idle clip, talking, gestures, expressions and gaze), reads
  the mouth, then updates and draws the model. A model that fails is disposed and reported once, so
  the page can show her picture instead.
- **The model adapter**, `AvatarModel`, is what the stage asks of a model: expressions, clips on
  three layers, a VRM model's motions (`motions`, each then played as the clip `motion:<id>`), the
  mouth, gaze and how far it turns her and how strongly breathing sways her,
  advancing clips and behaviors to a starting pose, a role's parameters, parameters held over
  the rest, an outfit, bounds, a hit test (`hitTest`: `string | null | Promise<string | null>`;
  a VRM model's answers `HitAreaHead` above her neck, `HitAreaChest` and `HitAreaHips` in circles
  around her chest and hips seen from the front, which its `bounds` for them box
  (`vrm/regions.ts`), and `HitAreaBody` elsewhere), an alpha read (`alphaAt`: `number |
  Promise<number>`), optional `setViewport` and `onTrap`, and update, draw and dispose.
  `loadAvatarModel` checks the `.p2lrt` or `.vrm` magic header and runs both PSD2Live and VRM off
  the main thread in a dedicated `OffscreenCanvas` module `Worker`
  (`worker-entry.ts` / `dist/avatar/worker-entry.js`) with single-packet frame coalescing, while
  `loadPsd2liveModel` and `loadVrmModel` accept `CanvasSurface` (`HTMLCanvasElement |
  OffscreenCanvas`), and `inspectPsd2liveRig` and `inspectVrm` read a file's inventory without a
  GPU context.
- **`direct()`** is a pure reducer from a call's events to a `DirectionState`, from which
  `directionOf()` reads her `Direction`. Both are plain data, so the reducer can run where the call
  runs and what it gives cross a `MessagePort` to where she is drawn.
- **The moods:** `moodTags` reads a direction into mood tags, `soundCueEffect` a cue into a lent
  mood and a gesture, and `resolveSetup` turns a model's `moods`, `moodParameters`, `gestures`,
  `look` and motion pools into what the stage plays.
- **The motions:** `readVrma` and `writeVrma` read and write VRM Animation files, `unityAnimToVrma`
  converts a Unity humanoid clip, and `pools.ts` names the categories a pool fills
  ([VRM motions](#vrm-motions)).
- **The mouth:** `MouthMeter` reads an audio track's loudness through `mouthCurve` into a mouth
  opening.

## Direction and behaviors

`direct(state, event)` folds each of a call's events into a `DirectionState`, and
`directionOf(state, persona?)` reads her `Direction` from it: her mood and a cue's lent mood,
whether she speaks, listens or thinks, where she looks, and the latest gesture. Each event carries
`at`, milliseconds on any steady clock, and a `tick` every 100 ms or so lands the cues due by then
and ends lent moods. The stage applies the direction each frame:

- **Idle:** unless reduced motion is on, her `Idle` clip loops on clip layer 0 from the moment she
  is shown; PSD2Live's runtime blinks and breathes on its own either way. A VRM model's motions
  take the place of its clips wherever a pool has some ([VRM motions](#vrm-motions)).
- **Listening:** while the viewer speaks she looks at them. When they stop and their words have
  come in, she nods; words that arrive after they stopped earn the nod as they arrive, and a stop
  with no words earns none.
- **Thinking:** after that nod, and from `bot-llm-started` or a tool call (`function-call`), she
  thinks, looking up and to the side, until she speaks. She never looks away while she speaks.
- **Speaking** comes only from `bot-started-speaking` and `bot-stopped-speaking`, the events of her
  audio: a realtime model's text arrives after its audio, so her text never decides it. While she
  speaks, `Talk` loops on clip layer 1.
- **Her mood** comes from the `[direction]` her reply's first segment opens with, read by
  `moodTags` ([Moods](#moods)). A reply that opens with none is neutral, and its later segments keep
  its mood whatever they open with. The mood holds until her next reply, which starts at the first
  segment after the viewer's words (unless they came while she was still speaking, as a backchannel
  does), after an interruption, or after a group call's `speaker`; a `reset` starts over.
- **Cues** such as `[chuckling]` apply `soundCueEffect`: a mood lent over her reply's for 1.5 to 3
  seconds, and for a few a nod. A cue before the segment's first voiced letter lands as the segment
  starts (`new`). The others land as the words before them are heard: as `spoken` passes them for a
  voice that reports word timings, and otherwise at her pace, 4.5 voiced letters (letters and
  digits) a second from the segment's `new`, never later than its `completed`, which lands whatever
  is left. Fish, her default voice, reports no word timings: each segment comes as `new`, then
  `completed` once heard, so her pace times her cues.
- **An interruption** (`bot-interrupted`) ends her reply and drops the cues she never got to.
- **Gestures:** each new gesture plays once on clip layer 2, over her idle and her talking, which
  show through again as it ends; a looping clip picked for one plays a single pass. A nod or a
  head shake whose model has no clip for it turns her head instead, through the parameters
  `p2l_role_parameters` gives the AngleY role for a nod and the AngleX role for a shake: a nod dips
  them toward their minimum, 0.35 of the way from their default, and back up in 0.5 s, and a shake
  turns them 0.35 of their half range side to side, twice, in 0.7 s, about as far as the Nod and
  Shake clips PSD2Live generates turn the test rig. Each moves through the runtime's override
  layer, weighted in from nothing and back out to it, so it starts softly and lets go of her head
  where it found it. A new gesture replaces one still playing, a clip on the gesture layer
  included, and `stage.gesture(name)` makes one outside her direction, under reduced motion too,
  as Studio's **Play** does.
- **A chat reply**, which no voice says (`reply`), sets her mood from its direction, and its cues
  land at her pace.
- **Group calls:** a `speaker` event sends the bot events after it to that persona, while the
  viewer's events reach everyone, so everyone nods. `directionOf(state, persona)` gives each
  persona's direction; without a persona it gives the speaking one's, or hers on a call with her
  alone.
- **Skipped:** word, token, backchannel and expression outputs, which repeat her sentences or sit
  outside her reply.
- **Gaze:** at the viewer, (0, 0), while she listens; up and to the side, (0.35, 0.45) by default,
  drifting slowly, while she thinks; otherwise around the viewer, within 0.15 on each axis, moving
  every 2 to 5 s scaled by the stage's `pace` (each axis -1..1, x right, y up). A page can instead
  have her follow the pointer or hold a point (`gaze()`). PSD2Live's runtime turns her toward a
  point by a share of each role's half range, so a point at the edge turns AngleX, AngleY and her
  eyes all the way and BodyAngleX a third of it; the model's `look` scales all of it through
  `p2l_behavior_strength` alongside the stage's `sway` (1 unless given), set each time a setup is
  shown. `loadPsd2liveModel` also seeds `p2l_behavior_seed` per model, since one runtime instance
  per model would otherwise start every rig on the first rig's blink sequence.
- **Reduced motion** keeps her face, her mouth and where she looks, and the blinking and breathing
  the runtime does by itself, and leaves out every clip (idle, talking and gestures), the nods and
  shakes the stage makes itself, the drift and the wandering eyes. A clip a page plays through
  `stage.model`, and a gesture it makes through `stage.gesture()`, still plays.

## Moods

`moodTags(direction)` reads a direction into at most two mood tags: each family below matches by its
Chinese keywords anywhere in the direction except right after a negation, and its English ones as
whole words, whatever their case, and a direction keeps the first two families it matches, in this
order. A negation is 不, 不是, 没, 没有 or 别, never the 别 of 特别, softened or not by 太, 大, 很,
怎么, 那么, 这么, 特别 or 再: 不开心 and 不太高兴 are never happy, and 一点都不害羞 never shy. A mood
shows its default expressions, the standard ids PSD2Live gives a generated rig:

| Mood | Chinese, anywhere | English, whole words | Shows |
| --- | --- | --- | --- |
| surprised | 惊, 意外, 没想到, 诧异, 愣住 | surprised, shocked, startled, amazed | `surprised` |
| thinking | 疑惑, 困惑, 摸不着头脑, 回忆, 想了想, 思考, 琢磨, 犹豫, 纳闷 | thinking, puzzled, pondering, curious | nothing |
| wry | 哭笑不得, 无奈, 无语, 叹气, 没好气, 好笑又, 又好笑 | wry, exasperated, resigned | `sad`, `smile` |
| shy | 害羞, 不好意思, 心虚, 脸红, 羞, 扭捏, 找补, 歉意 | shy, embarrassed, sheepish, bashful | `shy` |
| sad | 难过, 失落, 伤心, 委屈, 低落, 闷闷, 哽咽, 哭 (never inside 哭笑不得) | sad, hurt, sorrowful, crying | `sad` |
| angry | 生气, 恼火, 愤, 气呼呼, 不爽, 烦躁 | angry, annoyed, furious, irritated | `angry` |
| gloom | 阴沉, 阴阳, 冷笑, 阴森 | ominous, sinister, sarcastic | `gloom` |
| pout | 嘴硬, 嫌弃, 傲娇, 轻哼, 哼, 吐槽, 反驳, 理直气壮, 嘟囔 | pouting, defiant, tsundere | `angry` |
| lazy | 懒洋洋, 慵懒, 散漫, 漫不经心, 拖长音, 困 (never inside 困惑, 困扰 or 困难), 哈欠 | lazy, sleepy, drowsy, languid | `sleepy` |
| happy | 笑, 开心, 高兴, 欢快, 兴奋, 得意, 调侃, 起哄, 打趣, 轻快, 雀跃 | happy, cheerful, playful, teasing, excited, delighted | `smile` |
| gentle | 温柔, 轻柔, 软软, 哄, 安慰, 轻声 | gentle, soft, tender, warm, soothing | `smile` |

Of `prompt.md`'s published directions, 懒洋洋的，带点笑意 is lazy and happy, 嘴硬，装作嫌弃 pout,
温柔地安慰 gentle and 有点失落，慢慢地说 sad, while 压低声音，像在说悄悄话 tags none and leaves her
neutral. 哭笑不得 is wry and happy, never sad, and 困惑 is thinking, never lazy. Two moods show the
union of their expressions in tag order, at most two: lazy and happy show `sleepy` and `smile`, the
face that direction asks for. A cue's lent mood comes first, over the reply's.

**Cues.** `soundCueEffect` decides every cue the SDK's `CUE_EMOJI` knows. `chuckling` and `laughing`
lend happy for 1.5 s and nod; `sighing` lends wry for 2 s and `groaning` for 1.5 s; `gasping` and
`screaming` lend surprised for 1.5 s; `yawning` lends lazy for 2 s and `snoring` for 3 s; `sobbing`
and `crying loudly` lend sad for 3 s. Fish's emotion and tone cues lend their mood for 2 s
(`grateful` nods too), and `panting`, `determined`, `indifferent`, `in a hurry tone`, `shouting` and
`whispering` change nothing.

**A model's own choices.** `model.json`'s `moods` replaces a mood's defaults with up to two of the
model's expressions, an empty list showing none, and its `gestures` picks the clip `idle`, `talk`,
`nod` or `shake` plays. Without them a mood shows the first candidate per slot the model has
(`DEFAULT_MOOD_CANDIDATES`: PSD2Live's standard ids above first, then VRM 1.0/0.x presets `happy`,
`relaxed`, `pout` and common VRoid/Blender custom names such as `困`, `撅嘴`, `害羞`, `脸红`,
`惊`, `黑脸`, `阴沉`), and a gesture plays the
clip whose group, name or id, tried in that order and whatever their case, is `Idle`, `Talk`, `Nod`
or `Shake`: PSD2Live's editor names clip ids `modifier:m32:…` under the name and group `Idle`, so an
id alone finds nothing. An expression or clip id the rig lacks changes nothing, where the upstream
player's `-1` stopped the clip playing or faded every expression out.

**Moods built from parameters.** A model converted from a Live2D model to PSD2Live carries no
expressions and no clips, so no default shows a mood on it, while its parameters often carry one
(`ParamEyeLSmile`, `ParamMouthForm`, `CheekPuff`…). `moodParameters` gives a mood up to eight of
the model's parameters, each held at a value within its range, and a mood with both shows both:

- **Held over her outfit.** The stage holds a mood's parameters, a lent mood's included, through
  the runtime's override layer, after clips and expressions and before behaviors: a parameter an
  outfit holds too moves from the outfit's value toward the mood's by the mood's weight. The
  runtime keeps one override a parameter, so the model writes the outfit's and the stage's holds on
  each as the one that moves it alike.
- **Faded.** Each parameter fades in, to a new value or out over 0.5 s, from wherever it is, with
  the runtime's own expression ease, `0.5 − 0.5·cos(π·t)`: the half second PSD2Live's editor gives
  the expressions it generates. Two moods hold both moods' parameters, the first's value where
  both name one, as their expressions show in tag order.
- **Edited live.** A setup shown in place, as Studio's edits are, sets them at once, so a slider
  moves her as it moves.

**Coverage.** The table's first draft, ten families before gloom joined, tagged 85 of 88 (97%) of
the directions her replies opened with in the owner's local chats, two personas' and mostly text;
most took two families. Its tests hold `prompt.md`'s published directions and lines written in
their style, never lines from the owner's chats.

## Lip sync

Her mouth follows her voice's loudness. `MouthMeter` reads an audio track, such as a call's bot
track, through `createMediaStreamSource` into an `AnalyserNode` that reaches no speaker: an
`fftSize` of 1024, 21 ms at 48 kHz, read as float samples, since 8-bit ones quantize near -42 dBFS,
about where the curve begins. The stage reads it once a frame, and its RMS in dBFS runs through
`mouthCurve` into the rig's lip sync, the parameter its LipSync role names, every frame whether she
speaks or not. An `AudioContext` made outside a click starts suspended and reads silence, so a page
makes it in the click that starts the audio.

A plain loudness map holds the mouth open through connected speech, so each frame is also weighed
against the loudness around it. `MOUTH_CURVE`, in dBFS and seconds:

| Setting | Value | What it does |
| --- | --- | --- |
| `lo`, `hi` | -40, -10 | the loudness map: shut at `lo`, open at `hi`; below `lo` + 2 the mouth is shut outright |
| `peakWindow` | 0.25 | how far back a syllable's peak is remembered |
| `floorWindow` | 0.12 | how far back the dip before it is looked for |
| `minRange` | 10 | the narrowest swing read as a syllable, so a held vowel stays open |
| `base` | 0.1 | how open the mouth stays at a dip, as a share of the loudness map |
| `attack`, `release` | 0.02, 0.045 | the envelope's time constants, opening and closing |

Each frame's target is `loud × (base + (1 − base) × local)`: `loud` is the frame on the loudness
map, and `local` where it sits between the last 0.12 s's dip and the last 0.25 s's peak, over a
swing of at least 10 dB. The envelope then moves the mouth toward the target.

It was tuned on her own voice, never on synthetic speech alone. On her 12 Fish voice messages,
whose voiced frames span p10 -35, p50 -19 and p90 -9.4 dBFS, it shuts her mouth on 25% of voiced
frames and 1.5 times a second, where the loudness map alone closed it 0.46 times a second.
[Its benchmark](benchmarks/2026-11-23-mouth-curve/README.md) says what counts as voiced, shut and
a closure, and scores a change on her voice messages through the SDK's own `mouthCurve`. The tests
check its shape on synthetic voices: bursts with gaps, a tone whose loudness swings like syllables,
a steady vowel and silence.

## Framing and outfits

**Framing** works in boxes of the rig's canvas, in its pixels, y down.

- `bustBox(head, character)` frames a call: her head is 42% of the box's height and its centre 40%
  down, at a width of 4:5, centred on the head. With no head to go by it is the top third of her.
- `companionBox(character, room?)` frames all of her, with 4% of her size around on each side, and
  `room` above and below her as shares of her height. `MOTION_ROOM` is the room a VRM model's
  motions take: a quarter of her height above, where a drag lifts her, and 0.45 below, where her
  legs hang over the edge she sits on.
- `viewFor(box, rig, element)` gives the player's view that shows the whole box, centred, in an
  element of a given CSS size. The stage recomputes it each frame from the canvas's size, and shows
  the whole canvas until `frame(box)` gives it a box.
- `panBox` and `zoomBox` edit a box as Studio's Framing tab does: a drag keeps what was under the
  pointer under it, and a zoom keeps its anchor in place.

A model's `framing.call` of null takes `bustBox` of its `HitAreaHead`'s bounds, and
`framing.companion` of null takes `companionBox` of every mesh drawn, with `MOTION_ROOM` for a VRM
model.

**Outfits** are drawn from what the rig already holds. An outfit shows pose entries (one entry of
each pose group it names, the others fading out), holds parameters at a value through the
runtime's override layer, over clips and expressions and under a mood's parameters and a nod's or
a shake's, and hides parts. Taking it off lets the
parameters go, shows the parts again and puts each pose group back on the entry it showed at load.
The server checks each outfit against the model's inventory: entries its pose groups have,
parameters within their ranges and parts the rig has, each named once.

## VRM motions

A VRM model's body moves through VRM Animation (`.vrma`) motions, picked by what each is for: a
model keeps a pool of motions per category in its `model.json`'s `motions`, and a category plays
one of its pool's at random each time. A PSD2Live model plays its own clips alone.

- **The categories** (`MOTION_CATEGORIES`, `pools.ts`): `idle` and `talk`; the stances, which hold
  her body while they last (`STANCES`: `drag`, `doze`, `sit`, `peek`); the reactions, which she
  makes once at something that happens to her (`REACTIONS`: `appear`, `land`, `wake`, `tap-head`,
  `pat-head`, `tap-chest`, `tap-hips`, `tap-body`, `annoyed`); the gestures `nod` and `shake`; and
  the moods
  ([Moods](#moods)). Only her desktop companion holds her in stances and makes reactions
  ([The desktop companion](#the-desktop-companion)).
- **The pools** hold the owner's choices alone, up to 16 ids each, of her motions or the bundled
  ones. A category the owner left out plays the bundled motions for it (`DEFAULT_POOLS`,
  `lib/motion-pools.ts`), which only `idle` has; one they emptied plays none.
- **The bundled motions** are three MIT idles picked in the Motion Viewer: pixiv ChatVRM's
  `idle_loop.vrma` (Relaxed) and StayStill's idles 21 and 06 (Standing Still and At Ease). Their
  files are in `apps/web/src/assets/motions/`, which the build fingerprints and the phone app
  copies into its own assets ([mobile.md](mobile.md#her-avatar)), their ids are the server's
  `BUILT_IN_MOTIONS`, and `NOTICE` credits them. Nothing else ships: for the rest the
  owner imports motions they may use, which stay in their data home.
- **What the stage plays** (`stage.ts`), on a VRM model and never under reduced motion, once a page
  hands it the files (`stage.motions(list)`): on the idle layer, the stance a page holds her in
  (`stance(name, {mirror})`), else her idle pool, the next motion every 10 to 16 s blended over 2
  to 3 s, else the model's own idle clip; on the talk layer, while no stance holds her, her `talk`
  pool while she speaks, a new motion each time she starts, and her `thinking` pool while she
  thinks; on the gesture layer, a gesture's or a reaction's pool. With an empty one, `tap-head` and
  `pat-head` make a nod and `annoyed` a shake (`REACTION_FALLBACKS`), any other reaction nothing,
  and a nod or a shake with no motion plays the model's clip or the stage's own turn of her head. A
  mood that comes plays one of its pool's once, unless a gesture came with it. A stance stops a
  reaction still moving her body as it comes, as a pick-up stops a tap's, and while it holds her,
  her reactions show on her face alone. A pool draws in shuffled rounds (`ShuffleBag`), every
  motion once a round and none twice in a row. A stance blends in and out over `STANCE_FADES` (a
  drag 0.25 s, a doze 1 s, a sit 0.45 s, a peek 0.25 s), any other motion over 0.25 s.
  `playMotion(id, {seat})` plays one once on the gesture layer, as Studio's Play does.
- **The player** (`vrm/motion-player.ts`) reads a file with `readVrma` into VRM normalized space,
  as `@pixiv/three-vrm-animation` does, a STEP key held until the next and a CUBICSPLINE curve
  sampled into the linear keys it blends between; then folds a bone the model lacks into its parent
  when it is that parent's only child (an `upperChest` into the chest), else into its children (a
  shoulder into its upper arm); turns the motion for a VRM 0.x model; scales the hips to her rest
  height and centres them where she stands; and leaves her eyes to her gaze and her jaw to her
  mouth, while her gaze and breathing turn the motion's head, chest and spine further. Each motion
  blends over the one before it on its layer, and each layer over those below; a loop blends its
  last 0.3 s into its start, so it never pops; `mirror` plays it left for right, as she peeks in
  from a display's left side; a one-frame pose played once holds 1.5 s; and the file's own clips
  wait while a motion plays, so while her pools' motions pose her a nod or a shake turns her head
  instead of playing the file's clip.
- **Her seat.** Her hips never play below 0.12 of their rest height (`SEAT`): a clip that sits her
  on the ground holds them about there, and one made to sit her on an edge from beside it puts them
  under the floor her feet stand on, which the desktop companion makes the edge she sits on. A
  seated play (`seat`: her sit stance, and Play on a Sitting chip) also lowers a clip's hips until
  their lowest rests there, since sitting clips made for Unity apps were measured holding them
  anywhere from 0.4 to 1.3 of their rest height, and rests the hips of a clip with none of its own
  there too.
- **Her feet.** A play she stands in (`plant`: her idle, talking and thinking pools, and gestures,
  reactions and moods while no stance holds her) keeps her lowest foot from going below its rest
  height: her body is raised as far as the motion would sink it, never lowered, so a hop still
  leaves the floor. Clips made on other figures set the hips lower than her legs reach: 12 of a
  converted 16-idle set sank her feet 4 to 20 DIP into the edge at Medium. Each layer's plays
  cover those below as they fade in (`planted`), so a stance or a seated preview isn't planted.

## Rendering

- **Off the main thread (`OffscreenCanvas` worker).** `loadAvatarModel` checks the `.p2lrt` or
  `.vrm` magic header up front, transfers the `HTMLCanvasElement` via `transferControlToOffscreen()`
  to a dedicated module `Worker` (`worker-entry.ts`, packed as `dist/avatar/worker-entry.js`), and
  runs PSD2Live and VRM inside that worker with no main-thread fallback (throwing `AvatarError`
  `runtime` when `Worker` or `transferControlToOffscreen` is unavailable). Swapping models on a live
  canvas reuses its worker, and `AvatarStage.dispose()` calls `terminateCanvasWorker` to terminate
  it cleanly. On the main thread, the worker proxy coalesces each frame's expressions, clip
  commands, outfit, parameter holds, gaze, mouth, step, view, CSS viewport size and queued alpha
  reads into a single `frame` message, keeping at most one frame in flight. The worker answers a
  frame (`frameDone`) as soon as it is drawn and sends its alpha reads back in an `alphas` message
  once the GPU returns them, so the next frame needn't wait; reads are numbered per worker, so a
  swapped-out model's late ones answer nothing. `bounds()` returns the worker's last snapshot (the
  load's, at first), and a read asks the next frame for a fresh one: on a 110 MB VRM they cost the
  worker about as much as the draw, so it doesn't measure them every frame. `loadPsd2liveModel` and
  `loadVrmModel` accept `CanvasSurface` (`HTMLCanvasElement | OffscreenCanvas`) directly for worker
  and in-thread callers alike, using `setViewport(width, height)` when the surface has no DOM layout
  box.
- **One runtime instance per model.** The wasm is compiled once per URL, from its bytes, and each
  PSD2Live model gets an instance of its own, so a trap ends only that model and its memory goes
  with it.
- **WebGL 1 (PSD2Live) and WebGPU / WebGL 2 (VRM)**, in premultiplied alpha. For PSD2Live,
  `psd2live/renderer.ts` draws blend modes, isolated groups and stencil masks on WebGL 1, decoding
  PNG pages with `createImageBitmap` and closing each bitmap after upload. For VRM, `vrm/model.ts`
  renders on Three.js `WebGPURenderer` (`three/webgpu`, with automatic WebGL 2 fallback and a
  `forceWebGL` escape hatch) and `MToonNodeMaterial` (`@pixiv/three-vrm/nodes`, `SRGBColorSpace`,
  `NoToneMapping`, key `DirectionalLight` at intensity `π` for MToon's `1/π` Lambert scale) using a
  30° `PerspectiveCamera` with `setViewOffset` mapped onto the 2048² virtual canvas so `bustBox`,
  `companionBox`, `panBox` and `zoomBox` behave identically to 2D rigs. Embedded GLB textures are
  decoded directly from their `bufferView`s via `createImageBitmap`, never through the `blob:` URLs
  GLTFLoader would `fetch` (which `connect-src 'self'` blocks); on WebGPU, `vrm/gpu-textures.ts`
  makes each texture at once and uploads its pixels in ≤2 MiB strips via
  `device.queue.copyExternalImageToTexture`, 16 strips in flight across textures (`UPLOAD_WINDOW`,
  32 MiB of staging), closing each `ImageBitmap` once its strips land, while
  `renderer.compileAsync` compiles the shaders against those textures.
  `LAPLACE_outfit` part fades use a dithered TSL `maskNode` so MToon depth sorting stays intact,
  alongside VRM 0.x rotation (`VRMUtils.rotateVRM0`), combined skeletons
  (`VRMUtils.combineSkeletons`), hoisted per-primitive UniVRM morph names, `VRMExpression` outfit
  binds, A-pose arms with relaxed fingers, and ~60 Hz world-space spring bones.
- **The drawing buffer** follows the canvas's CSS size times the device pixel ratio, capped at
  `maxPixelRatio` (2), and is resized as a draw finds it changed. `fps` caps the frame rate (0, the
  default, draws every animation frame), and a frame steps her by at most 0.1 s, so a stalled tab
  resumes without a jump.
- **Paused** while the page is hidden, while an IntersectionObserver says the canvas is off screen,
  and after `pause()`.
- **Hit tests and alpha reads:** `stage.hitTest(clientX, clientY)` resolves (`Promise<string |
  null>`) to the hit area under a point of the page (`AvatarModel.hitTest` returns `string | null |
  Promise<string | null>`), and `stage.alphaAt(clientX, clientY)` resolves
  (`Promise<number>`) to the drawn alpha there after the next draw (`AvatarModel.alphaAt` returns
  `number | Promise<number>`). PSD2Live reads 1×1 `readPixels` right after drawing before the buffer
  clears. VRM on WebGPU copies the pixel out of the canvas texture it just drew (`readCanvasAlpha`:
  a 1×1 `copyTextureToBuffer`, then `mapAsync`), drawing nothing twice; on WebGL 2 it draws that
  pixel again into a lazy 1×1 `RenderTarget` with `setViewOffset` (keeping the canvas pixel's
  dither offset) and reads it back via `renderer.readRenderTargetPixelsAsync`. Each starts its read
  before `alphaAt` returns, so the next frame's draw can't change it.
- **Errors** are `AvatarError`s: `runtime` (the runtime, worker or `OffscreenCanvas` wasn't
  available or didn't compile, as under a CSP without `'wasm-unsafe-eval'`), `rig` (the file isn't a
  rig it reads, or a texture didn't decode), `webgl` (no WebGL / WebGPU, or a shader that didn't
  compile), `lost` (the browser took the GPU context or device back) and `trap` (the runtime or
  worker failed while running, reported asynchronously via `onTrap`). The stage disposes a model
  that throws, traps or loses its context, and reports it once; the app then shows her picture.

## The call screen

A call with her model shows it face to face, over a chat's column or under `/call`'s header;
[web-app.md](web-app.md#chats) describes the screen, its controls and the dock it shrinks to. The
call is the app shell's (`features/call/call-provider.tsx`), and so are her stages:

- **When it shows.** A call opens as video when someone on it had an active model as it was
  placed: the persona called, or anyone on a group call (`opensVideo`, `features/call/target.ts`),
  as the summaries the page holds say. The model itself is read fresh as the call is placed
  (`loadCastModel`, `cast.ts`) for each member whose summary names one, with the files of the
  motions a call plays from a VRM model's pools (`loadCallMotions`, which the phone's call uses
  too): every pool's but her stances' and reactions', which only her desktop companion plays, and
  none that won't load. The model active then is the one drawn, and a member whose model is gone
  shows her picture. A member whose summary names none gets no stage.
- **A snapshot.** The call keeps the models it opened with. Studio's changes during a call, a
  model made active, edited or removed, show from her next call, which Appearance says while one is
  up.
- **Her stages.** The Call click makes one stage per member with a model (`CallStages`,
  `stages.ts`), each on a canvas of its own, kept for the call's life and disposed when it is over,
  and drawing at most 60 frames a second, however fast the display. On a group call with more than
  one stage, `stageMotions` gives each stage its own motion `pace`, starting `offset` into her idle
  clip and breathing cycle, breathing `sway`, thinking gaze `away` angle, and listener `reaction`
  delay so members don't sway, blink, look away or nod in unison, while lip sync stays on real
  audio time. The same canvas moves between the screen, a group call's tile and the dock's thumbnail
  (`avatar-view.tsx`). Out of the page it pauses, and its GL context survives the move, so leaving
  the chat costs no drawing and coming back no reload.
- **Loaded on demand.** The renderer comes in through `import("./avatar-loader")`, so the app's
  first chunk carries none of it: no script the built `index.html` loads at start holds
  `OES_element_index_uint`, the renderer's extension check.
- **Direction.** `use-call.ts` feeds `direct()` from the call client's events, through
  `CallSignals` (`signals.ts`): the bot's and the viewer's speech, `bot-llm-started`, tool calls, a
  group call's `speaker`, and each bot output that moves her, `outputEvent` dropping words, tokens,
  backchannels, expressions and text she won't say; a tick every 100 ms lands her cues.
- **The mouth.** One `MouthMeter` reads the bot's track, on the shell's `AudioContext`, which the
  Call click makes or resumes and the call's end suspends. Each stage reads it through a tap of its
  own; one track carries every voice of a group call, so only the speaking member's stage reads it
  there.
- **Fallbacks.** A stage that fails (no WebGL, a trap, a lost context, a load refused) shows her
  picture, quietly, and the call goes on; each view of a stage has an error boundary of its own, so
  a throw there shows her picture too. When every stage has failed or found no model, the call
  shows as one without a model: docked in a chat, with no **Expand**, and on `/call` its classic
  screen.
- **Reduced motion.** The stages take the system's setting as the call is placed: no clip, her idle
  included, no saccades and no drift in her look away, while the runtime's blinking and breathing,
  her expressions and her mouth stay ([Direction and behaviors](#direction-and-behaviors)). The
  caption's dimming and the speaking ring, on her picture or a tile, change with no transition
  under it.
- **The smoke's voice.** The free browser smoke's fake voice says a quiet 220 Hz tone in four
  syllables a second, its peaks about −15 dBFS, well above `MOUTH_CURVE`'s gate, so her mouth opens
  at each and shuts between them; the walk's Chrome runs `--mute-audio`, so none of it is heard.

The call's parts carry these attributes for the browser smoke and the render tests to find; keep
their names:

| Attribute | On | Values |
| --- | --- | --- |
| `data-call` | the shell's `<audio>` | present |
| `data-call-bar` | the call bar's section | present |
| `data-call-screen` | the video screen's section | present |
| `data-call-transcript` | `/call`'s transcript panel on the screen | present |
| `data-avatar` | a stage view's box | the member's id |
| `data-state` | a stage view's box | `loading`, `ready`, `failed`, `none` |
| `data-speaking` | a stage view's box, a tile | `true`, `false` |
| `data-mood` | a stage view's box | her mood tags joined by a space, empty when neutral |
| `data-mouth` | a stage view's box | the widest opening her stage read in the last tick (100 ms), `0.00`–`1.00` |
| `data-frames` | a stage view's box | the frames her stage's loop has run, written each tick |
| `data-stage` | a stage's canvas | `<persona>:<n>`, one per stage made |
| `data-tile` | a group call's tile | the member's id |
| `data-captions` | the caption | present, with `data-live` `true` or `false` |
| `data-caption-text` | the caption's text | present |
| `data-live-call` | a chat's live call row | present |

## The desktop companion

In the desktop app the active persona can stand on the owner's desktop too, in a transparent window
of her own above their other windows; [desktop.md](desktop.md#the-desktop-companion) has the
window, her menu and how main places and shows her, and
[web-app.md](web-app.md#in-the-desktop-app) her page's route and the main window's feed. Her page,
`/companion` (`features/companion/route.tsx`), draws her alone:

- **Whom, and what.** The active persona as status names her, the one `/call` reaches, with the
  model her `appearance.model` makes active, read fresh: a model made active, or an outfit picked
  from her menu, shows on her at once, where a call keeps its snapshot. Her models are read whenever
  her page runs, so her menu's Appearance lists them while she shows her picture. She shows her
  picture with no active model, and, quietly, whenever her model can't draw (no WebGL, a bad file, a
  trap, a lost context, a read that failed), ringed while she speaks; only a status that can't be
  read keeps her hidden.
- **Her framing** is her model's `framing.companion`, or else all of her: `companionBox` of every
  mesh drawn, at the pose of her first update (`defaultCompanionBox`). Her window takes the box's
  shape, between 0.1 and 4 times as wide as it is tall, and the stage letterboxes a box past those.
- **Her direction** has two sources (`director.ts`). Outside a call of hers it is her own: each of
  her messages that reaches the chat open in the main window is a `reply` to `direct()`, whose
  opening direction sets her mood and whose cues land at her pace, and her voice message, playing
  there, makes her speak until it pauses or ends, a message that arrives and then plays counting
  once. While a call she is on is up, the call's own direction comes over the port, each change of
  it. Her page numbers the gestures of both anew, so their numbers never meet on her stage, and
  going back to her own direction after a call replays none.
- **What she adds.** A tap on her head lends her `shy` for 2 s and makes `tap-head` (with no
  motion for it, a nod); one on a VRM model's chest or hips `pout` for 2 s and `tap-chest` or
  `tap-hips`; one anywhere else on her `surprised` for 2 s and `tap-body`; and a tap within 0.5 s
  of her last reaction none; five taps within 3 s lend her `pout` for 3 s with `annoyed` (else a
  shake), and she rests from taps for those 3 s. Her head is her rig's head
  hit area (`headAreaOf`), tested asynchronously via `stage.hitTest` at the pointer-up point; a rig
  without one, as one converted from a Live2D model can be, takes a
  tap within a quarter of her framing's drawn width of where her eyes are taken to be, a sixth of
  the way down her framing, as on her head (`nearHead`, `gaze.ts`). While no sit or peek motion
  holds her (`stage.shownStance`), the pointer stroking across her head pats her, its way turning
  three times within 1.5 s (`PAT_TURNS`, each stroke at least 6 px): `happy` for 2 s and
  `pat-head` (else a nod). Picking her up for a drag
  lends her `surprised` for 1.5 s, and putting her down makes `land`. After 5 minutes with no tap,
  drag, menu, reply, voice message or call she dozes, her face `sleepy` (the `lazy` mood) and her
  eyes no longer on the cursor, until any of those wakes her, a tap or a pat with `surprised` and
  `wake`. Awake, with no call of hers, no press and no menu, her
  model's eyes follow the cursor main sends her, a target set each 100 ms that the runtime eases
  toward, and wander on their own again 4 s after it stops (`gaze.ts`).
- **Her body,** a VRM model's, moves through her pools ([VRM motions](#vrm-motions)): `appear` as
  her model first shows, which waits until her pools' files are in so she appears with them; the
  `drag` stance while she is held and `doze` while she dozes, if a `doze` motion of hers is in; else
  where main says a drop left her (`onPlace`, [desktop.md](desktop.md#the-desktop-companion)):
  `sit` on the edge below her, or `peek` from past a display's side, the right's motions mirrored
  for the left. A pick-up stands her until main says again. Her framing keeps `MOTION_ROOM` above
  and below all of her as she stands, her window reaches 0.65 of her height from her middle on
  each side (`MOTION_REACH`, `companionReach`), and her shape tells main the room around her
  standing figure (`standingBox`: all of her and nothing more, her feet on its bottom), so her
  window stands her feet on the edge below her and a motion that lifts her, hangs her legs, lies
  her down for a doze or along an edge, or stretches her out stays inside it. While she is held,
  her body leans from her hips against her window's speed (`stage.swing`, from the pointer's,
  smoothed over 60 ms, and none once it holds still 120 ms), and a tap below her head flinches
  her upper body away from it from her waist (`stage.poke`, its side across her framing, not her
  wider window: `acrossFraming`), on the stage's springs ([client-sdk.md](client-sdk.md#the-stage)).
- **Her mouth.** On a call of hers the main window reads a second `MouthMeter` on the call's track
  (`CallSignals.feedMouth`: a meter's follower steps with each read, so the stages' meter and the
  feed's are two) and sends her its widest opening about 30 times a second, a message up to 8 ms
  early and the next a period after; in a group call, only while she speaks. Her page holds each
  level 250 ms, then shuts her mouth. For a voice message her page reads the message's file itself,
  decodes it offline (`voice-file.ts`, the last eight kept) and runs it through `mouthCurve` at 60
  frames a second (`mouths.ts`), then plays those openings from the position the bubble's playback
  events give. No audio graph touches the bubble, and the main window's frames don't matter.
- **Reduced motion** makes her stage again with it: no clip and no motion, her idle included, no
  saccades or drift, and her eyes off the cursor; a tap still changes her face.
- **30 fps,** dozing included, at a pixel ratio of at most 2. Her route is lazy, so the app's first
  chunk carries none of her; the main window's feed joins it with no renderer either.

Her root carries these attributes, written each 100 ms tick and never through React state
(`data-hit` and `data-dragging` also at once), for the dev smoke to read; keep their names:

| Attribute | Values |
| --- | --- |
| `data-companion-root` | present |
| `data-view` | `loading`, `model`, `picture` |
| `data-persona` | the active persona's id |
| `data-mood` | her mood tags joined by a space, empty when neutral |
| `data-pulse` | the mood lent her, empty for none |
| `data-speaking` | `true`, `false` |
| `data-mouth` | the widest opening her stage read since the last tick, `0.00`–`1.00`; `0.00` for her picture |
| `data-frames` | the animation frames her stage's loop has run, at the display's rate while she draws at 30 fps |
| `data-hit` | `true` while her window takes clicks |
| `data-moves` | the mouse moves her page has seen, so a test tells an input that never arrived from a probe that read wrong |
| `data-dragging` | `true` during a drag |
| `data-place` | where main last said a drop left her: `stand`, `sit`, `peek-left`, `peek-right` |
| `data-stance` | the stance her page asks her stage for: `drag`, `doze`, `sit`, `peek`; empty for none |
| `data-room` | `above,below,side`: the room her shape last gave main, as shares of her standing figure; empty for her picture |
| `data-dozing` | `true`, `false` |
| `data-follow` | `true` while her eyes follow the cursor |
| `data-gaze` | `cursor` or `direction` |
| `data-call` | her menu's call state: `idle` (Call places `/call`'s call with her), `open` (Call opens `/call`), `up` |
| `data-linked` | `true` while a port to the main window is connected |
| `data-probe` | `x,y`: her eyes in CSS px, or her picture's centre; empty while she loads |

**What crosses the port** (`features/companion/protocol.ts`): each message is read at both ends,
since one page can reload onto a newer build before the other, an unknown field dropped and a
message that doesn't read ignored; none carries a time, since each window's clock has its own
origin. To her: `persona`, the active persona's id and her active model's stamp
(`<id>:<sha256>:<updatedAt>`, empty for none), at whose change her page reads status, her models and
her motions again, and the main window's version of her picture, which grows as Studio changes it
there, at whose change her page loads her picture again and reads status (`pictures.ts`); `call`,
whether one is up, live and hers, the microphone, and whether `/call` can call now; `direction`, the
call's; `mouth`, a level from 0 to 1; and her chat's `said` and `voice` facts, a voice fact naming
the message's file, `playing`, `paused` or `ended`, and its position. From her only `appearance`,
after her menu changed her model or her outfit. Nothing that acts on the call crosses it: her menu's
call picks go from main to the app page.

## The Motion Viewer

`apps/motion-viewer` (`@eidolon/motion-viewer`) is a local tool for choosing VRM motions, the ones
she could ship and the ones for her pools ([VRM motions](#vrm-motions)): it plays VRM Animation
(`.vrma`) clips on her own `.vrm`, side by side with other apps' motions for comparison, and
records which clips the owner keeps. Nothing in it ships, and what it downloads or converts enters
the repository only as a bundled motion picked by hand, credited in `NOTICE`.

```bash
pnpm motion-viewer                     # http://127.0.0.1:7431/ (--port, --vrm <file.vrm>)
pnpm motion-viewer fetch               # open-vrma, StayStill and ChatVRM into <data home>/motion-viewer
pnpm motion-viewer build               # convert StayStill, index every clip: library/library.json
pnpm motion-viewer export              # Keep and Love picks -> picks-manifest.json, CREDITS.md, export/
pnpm motion-viewer convert clip.anim   # Unity humanoid clips as .vrma (or: convert <folder> <out folder>)
pnpm motion-viewer reference add "Name" <folder> --note "…"   # also: reference list | remove <id>
```

Everything lives in `<data home>/motion-viewer/` (`--home` moves it): `sources/` (each download in
its own folder, plus `ardy/` and `own/`, drop-in folders for generated clips and the owner's own
recordings named `<slot>__<name>.vrma`), `library/` (what `build` writes), `config.json` (reference
folders), `picks.json` (the page's ratings, trims and notes), and `export/` (what `export` copies).

- **Sources, each with its own terms.** CMU Graphics Lab mocap through
  [open-vrma](https://huggingface.co/datasets/Sanami/open-vrma) (copy, change and ship in
  products, never resell the data; a credit line), Quaternius and KayKit through open-vrma (CC0),
  [StayStill](https://zenodo.org/records/18741736) (MIT; converted here from its FreeMoCap BVH,
  whose wrist rotations flip and are dropped), and pixiv ChatVRM's `idle_loop.vrma` (MIT).
  open-vrma's own conversion and tags are CC0. `export` writes the notices the picked clips need.
- **Slots** are her motion categories (`MOTION_CATEGORIES`), so a pick goes straight into a pool,
  and the library's own buckets: idle action, reaction, dance, walk, other, set choreography,
  animal acting, skipped, noisy dance, and calibration and junk. `export` copies each pick slotted
  in a category, whole, to `export/<category>__<id>.vrma` (its trim stays in the manifest), which
  Studio's Import Motions puts into that category's pool.
- **The shortlist** is what the page opens on: per slot (appearing, talking, reaction, idle action,
  idle, sitting on an edge, dozing, dance, walk), the steadiest takes, with set choreography,
  animal acting, calibration takes and duplicates left out. Every clip carries its numbers: shake
  (RMS angle from a smoothed copy, under 0.3° reads clean), travel, loop seam and length.
- **Reference folders** hold someone else's motions, read where they lie: `.vrma` or Unity humanoid
  `.anim` clips, converted in memory, listed under References with their note. The page plays them
  and takes notes on them but won't rate them, and `export` skips them, so none reaches a bundle.
- **Unity humanoid clips** store muscles, not bones. The SDK's `vrma/unity.ts`, which Studio's
  import runs too, maps each muscle through Unity's default limits and a per-bone
  `Pre * Swing * Twist * Post^-1`, its constants fitted to takes known both as muscles and as
  T-pose bones: the spine, neck and head match exactly, legs, feet and fingers within ~3°, hands
  within ~7° and upper arms within ~10°, so a converted clip is close to what Unity plays, not
  exact. A clip moves only the body parts it keys, as under an avatar mask of them (a hand pose
  only her fingers), since Unity plays a muscle a clip lacks at 0, which bends knees and elbows.
- **Her model has no `upperChest`.** `@pixiv/three-vrm-animation` drops a clip's track for a bone
  the model lacks, which loses that rotation for the neck, head and arms; the page folds such a
  track into the bone's children, and the SDK's player folds it too ([VRM motions](#vrm-motions)).

The page is Vite on the tool's own server, which serves only `127.0.0.1` with its own `Host`
(a page elsewhere can't reach it through DNS rebinding). Drop a `.vrma`, a Unity `.anim` or a
`.vrm` on the stage to play or swap it without adding it to the library.

## The vendored runtime

`packages/sdk/src/avatar/psd2live/wasm/p2l_runtime.wasm` is PSD2Live's committed build of its
`runtime/` at
[`f66ba4611d81154a35715c721539e912ad10d7f9`](https://github.com/tsunehimatoi/psd2live/tree/f66ba4611d81154a35715c721539e912ad10d7f9)
(release 3.8.4), byte for byte: the file every PSD2Live `web` export carries, 629,677 bytes,
SHA-256 `d8bbff52f27aebd40baca94139f9eca5af0f9d2a07c1c70fc5c15633121862a7`. It has 130 exports and
no imports, so it reaches nothing but its own memory; at that commit its ABI is 1.4 and
`p2l_version` answers `0.1.0`. Beside it, `LICENSE` is PSD2Live's `runtime/LICENSE`, and
`THIRD_PARTY_LICENSES.md` holds the licenses of the crates compiled into it (miniz_oxide, adler2,
ruzstd, twox-hash).

- **The ABI check:** the page and the server alike run it only at ABI 1.2 or a later 1.x: 1.2
  brought clip layers with priorities, several expressions at once and lip sync. The page checks
  `PSD2LIVE_ABI` and refuses another as `AvatarError` `runtime`; the server's upload check holds
  its own copy of that minimum, in `apps/bot/src/local/psd2live.ts`.
- **The player** is ported, not vendored: `rig.ts` holds the half of PSD2Live's `p2l.js` that runs
  without WebGL and `renderer.ts` the half that draws, keeping upstream's method order so a refresh
  diffs cleanly.
- **Where it ships:** the SDK's pack copies the folder to `dist/avatar/wasm/`, beside the bundle
  whose `new URL("./wasm/p2l_runtime.wasm", import.meta.url)` names it, which a bundler such as Vite
  resolves and ships with the page; the local app serves `.wasm` as `application/wasm`. The npm
  package ships the folder as `data/psd2live/`, where the server finds it through `psd2liveDir()`,
  and the desktop app's payload takes it from there.
- **Refreshing** follows [its README](../packages/sdk/src/avatar/psd2live/README.md): copy the
  newer commit's wasm and update every test that pins its SHA-256 (`git grep d8bbff52`), port
  upstream's `p2l.js` diff into `rig.ts` and `renderer.ts`, put the new commit wherever the old one
  is named (`git grep f66ba46`), the SDK's `THIRD_PARTY.md` and AGENTS.md included, copy the
  licenses, and check `PSD2LIVE_ABI`, and the server's minimum in `apps/bot/src/local/psd2live.ts`,
  against `runtime/include/p2l_runtime.h`.

PSD2Live's spec for `.p2lrt` 2 adds features only as new chunks: the runtime skips an optional
chunk it doesn't know and refuses a required one by its tag. A model that needs a newer runtime is
therefore refused at import, as `invalid-model` with that reason, and a refresh is what lets it in.

## Testing

- **The SDK** (`pnpm test packages/sdk`), on Node with no browser:
  - `avatar-direct.test.ts` scripts a call's events as each kind of voice sends them: Fish, with no
    progress; a voice with word timings; a realtime model, whose segments arrive after its audio;
    and group calls.
  - `avatar-moods.test.ts` reads `prompt.md`'s published directions and lines written in their
    style, never lines from the owner's chats, and decides every cue in `CUE_EMOJI`.
  - `avatar-mouth.test.ts` pins `MOUTH_CURVE` and checks it on synthetic voices;
    [its benchmark](benchmarks/2026-11-23-mouth-curve/README.md) scores it on her voice messages.
  - `avatar-framing.test.ts`, the room included, and `avatar-stage.test.ts`, which drives the stage
    with a fake model and a clock the test moves: among the rest, a setup's look applied once each
    time it is shown, a mood's parameters faded in, to another mood's values and out on the
    runtime's ease, a lent mood's first, and set at once by a setup shown in place, a nod and a
    shake with no clip, on their roles' parameters, replacing one still playing, a clip a page
    played on the gesture layer included, held in place by a pause, over a mood's hold, and left out
    under reduced motion but for `gesture()`; and a VRM model's pools: her idle pool's rotation, a
    preview played once and seated for Sitting, a stance over talking with her reactions on her
    face alone while she sits, each stance stopping a reaction still moving her body and holding
    her through the next, a reaction's fallback, a mood's motion, and none under reduced motion
    or on a PSD2Live model; her nod turning her head while motions pose her; and her lean against
    a drag's speed, swinging past upright before it settles, her upper body's flinch away from a
    poke, and none under reduced motion.
  - `avatar-vrma.test.ts`: `.vrma` files written and read back in normalized space, a rotated rest
    counting as the T-pose, a rotated helper bone between two of hers, STEP and CUBICSPLINE keys,
    and refusals; Unity clips in both curve layouts and with CRLF line ends, Hermite curves,
    mirrored muscles giving mirrored poses within the fit's 10°, a converted clip standing at rest
    height, and one muscle moving only its part; motions on a model, folded, turned for VRM 0.x,
    its hips scaled and kept in place and never below her seat, blended in and out, mirrored,
    seated, planted as far as each layer covers those below, and looped; and the pools' shuffle bag.
  - `avatar-psd2live.test.ts` runs the vendored runtime on the test rig: its SHA-256, exports and
    ABI; the rig's inventory; clips found by group; a role's parameters; lip sync; two expressions
    at once; ids it lacks; the head's bounds and a hit test; refusals with the runtime's reasons;
    holds written over an outfit's parameters as one override; a look that scales how far she
    turns; and on a stage, a nod with no clip that dips her AngleY and leaves it where it was.
  - `avatar-vrm.test.ts` runs `inspectVrm`, `loadVrmModel` (on a headless `VrmSurface`), and
    `gpu-textures.ts` across the VRM 1.0 test fixture and synthetic VRM 0.x/1.0 scenes:
    `LAPLACE_outfit` dithered `maskNode` fades and morph binds, `MToonNodeMaterial` material color
    and UV transform expression binds, `overrideMouth` unblocking, glTF clip layers, head gestures,
    spring-bone exclusion on `HitAreaHead`, raycast `hitTest` over hidden and faded outfit parts,
    the chest and hips circles a hit lands in and their bounds, her feet planted out of a motion
    that sinks them and a hop left be, 2 MiB strip-chunked WebGPU texture uploads in a window
    shared across textures, WGSL mipmaps, shaders compiling while textures copy in, and alpha reads
    copied from the canvas texture.
  - `avatar-worker.test.ts` drives `loadAvatarModel`, `AvatarStage`, and `worker-entry.ts` end to
    end on Node: magic-header precheck, non-detaching buffer copies, single-packet frame +
    `alphaAt` and backpressure coalescing, bounds measured only for the frame after a read, alpha
    reads answered after `frameDone` and numbered per worker, worker `hitTest`, her lean carried
    in frames, context loss and trap reporting, and worker reuse and serialized loads across swaps.
  - `avatar-moods.test.ts` also resolves a model's mood parameters, VRM expression fallbacks, and
    look.
  - `parity.test.ts` holds `inspectPsd2liveRig`'s and `inspectVrm`'s inventories, `readVrma`'s
    durations and refusals, `VRM_RUNTIME`, and `CHARACTER_MODEL_KINDS` equal to the server's upload
    checks and `package.json` pins, and
    `build.test.ts` the pack: the avatar and worker bundles (`dist/avatar/index.js`,
    `dist/avatar/worker-entry.js`), declaration boundaries, the wasm's SHA-256, the license files,
    every asset its bundle names, and a Node import that reads both fixtures.
- **The server** (`pnpm test apps/bot/test/local`): `psd2live.test.ts` checks the `.p2lrt` upload
  check on the test rig, on PNG and zip bytes, on a cut-off file, a flipped byte inside a chunk and
  a changed version, on a texture page that isn't a PNG inside the file, and on rigs it rewrites
  past the inventory's 1 MiB, a long name within it kept whole, and on one whose load passes a
  deadline, ended there; `vrm.test.ts` checks `checkVrm` on the VRM 1.0 fixture, VRM 0.x presets,
  `LAPLACE_outfit`, malformed GLBs/accessors/expressions, bad textures and `>1 MiB` inventories;
  `appearance.test.ts` the ids, the folder an import makes, cross-kind file replacement, the 200 MiB
  limit declared and streamed, the call refusal, the active model, every route, PATCH's checks of
  `look` and `moodParameters`, a `model.json` written before them, and ids that try to leave their
  folder, and her motions on `fixtures/vrma/nod.vrma`: the folder an import makes, the file served
  by its sha256, what isn't a VRM Animation refused, and pools that name her motions, each once,
  losing one she deletes. `static.test.ts` pins the CSP, its `'wasm-unsafe-eval'` included, and the
  wasm's type.
- **The app's call** (`pnpm test apps/web`), on Node with no browser: `target.test.ts` holds
  whom a call is with and how each page shows it, `motions.test.ts` what a call reads of a model's
  pools (her idle, talk and mood motions, none of her companion's, and nothing for a PSD2Live
  model), `signals.test.ts` what moves her and the tick, `stages.test.ts` her stages on fake
  parts, through a call's end into the next call and a group call's routing, `captions.test.ts`
  the caption, `call-tiles.test.ts` and `video-call.test.ts` the tiles' and the screen's markup,
  `call-bar.test.ts` when the bar shows, hides and keeps an ending until Close, and
  `call-dock.test.ts` the dock's Expand, its focusable region, and a chat's Call waiting while the
  tab's call is elsewhere.
- **Studio's Appearance** (`pnpm test apps/web`): `model-draft.test.ts` holds the draft Save
  sends, its look, mood parameters and motion pools included, and what of it a new file keeps,
  `character-models.test.ts` the setup a model's settings resolve to and a VRM companion's room,
  `motion-files.test.ts` a Unity clip held to the limit as the `.vrma` it makes, and
  `appearance-labels.test.ts` a name for every motion category.
- **The desktop companion** (`pnpm test apps/web apps/desktop`), on Node with no browser:
  `director.test.ts` holds her moods, taps, pokes, pats, dozing, her stances, a call's direction
  and the gesture numbering, `gaze.test.ts` her eyes, how near them a tap is on her head and a
  poke's side across her framing,
  `mouths.test.ts` her mouth from the port and from a voice message's file, `pointer.test.ts` (a
  tap's area with and without a head hit area included), `menu.test.ts`, `handshake.test.ts` (her
  room included), `page-port.test.ts` and
  `protocol.test.ts` her page's parts, and `chat-facts.test.ts` and `feed-link.test.ts` the main
  window's feed; main's side is `apps/desktop`'s ([desktop.md](desktop.md#the-vitest-project)). The
  dev smoke walks her whole in background mode ([desktop.md](desktop.md#the-dev-smoke)).
- **The browser smoke** (`node apps/bot/scripts/local-smoke.ts`,
  [web-app.md](web-app.md#the-browser-smoke-test)) imports the test rig in the studio's Appearance,
  checks its preview draws under the app's CSP, that Use Microphone closes its audio while the
  browser still asks for the microphone, that a stage made anew ends a line tried on it, that a mood
  put back while its Save is out stays put back, and that Head Turn and a parameter added to a mood
  save together, refuses a PNG and a cut-off rig, and makes the model active, then stops using it.
  Its video call makes the rig her active model again and calls her: her stage ready, her mouth
  moving on the smoke's tone, the caption and her mood, Shrink and Expand on one canvas, the call
  bar on another page, and a second call's stage; its task call shows a task's question on the
  screen, which a spoken yes answers.
- **The npm package:** `ci-install-check.ts` imports the test rig into the packed server on Linux
  and Windows CI, which proves the upload check finds its runtime under `EIDOLON_APP_ROOT`, and the
  package's and the desktop stage's tests hold `data/psd2live/` in place.
- **The Motion Viewer** (`pnpm test apps/motion-viewer`): StayStill's skeleton stands up as the
  T-pose and a knee bend lands on the lower leg alone; a clip's numbers; and the slot guesses. Its
  `.vrma` and Unity clips are the SDK's, and `avatar-vrma.test.ts` tests them.
- **The test rig**, `apps/bot/test/local/fixtures/psd2live/tml.p2lrt`, is the CC0 `tml` character
  from psd2live-examples as PSD2Live 3.8.4's editor exports it: 3,471,396 bytes, six 1024² texture
  pages, zstd-compressed chunks, the clips `Idle`, `Blink`, `Nod`, `Shake` and `Talk` (each its
  name and its group, with the ids `modifier:m32:…` to `modifier:m36:…`), the seven standard
  expressions, `HitAreaHead` and `HitAreaBody`, and a 2048² canvas. Its README says where it came
  from. The production image leaves its folder out, and the SDK's tests read it by path.

## Measured

On 2026-11-23, before the port, with PSD2Live's own `p2l.js` and the same wasm in a page served
with the app's CSP plus `'wasm-unsafe-eval'`, on an Apple silicon Mac at 120 Hz, in Chrome and in
Electron 45.4.1 (Chromium 156), on CC0 rigs exported by PSD2Live 3.8.4's command line:

- **The CSP:** the app's policy without `'wasm-unsafe-eval'` refused the runtime with a
  `CompileError` naming `script-src 'self' blob:`. With it, the runtime ran in Chrome and in
  Electron, through a privileged custom scheme standing in for `eidolon-app://`.
- **Speed:** one model ran at 120 fps, a frame's `update` taking 0.41 ms on average (p95 1.1) and
  its draw 0.21 ms of CPU. Three side by side also ran at 120 fps, 0.1 + 0.06 ms each.
- **Loading:** compiling the wasm took 2–4 ms; the rig and GL setup about 280–300 ms cold, most of
  it shader compiles (26 ms in a second window); the textures 42–54 ms.
- **Memory:** 10.6 MB of wasm memory per model, and a JS heap of 5.6 MB with one model, 13 MB with
  three.
- **CPU in Electron,** as Electron's `percentCPUUsage` reads it, a share of all of that Mac's 16
  cores: the GPU process 1.2%, a page drawing at 120 fps 0.8%, and one capped at 30 fps 0.4% (0.33 +
  0.16 ms a frame). Of one core, as Activity Monitor counts, that is about 19%, 13% and 6%.
- **The server's check:** the same wasm loads a rig under Node 24, compiling in 1–2 ms
  and loading in 8–20 ms, with no browser.
- **Bad files** failed cleanly, with no trap: `Not a .p2lrt rig`, `Chunk TEXR lies outside the
  file`, `Non-zero padding before an array`.
- **Behaviors:** all seven standard expressions showed, and two at once worked: `sleepy` with
  `smile` is 懒洋洋的，带点笑意's face. `Talk` on layer 1 and `Nod` on layer 2 played over `Idle`,
  the gaze turned her head and body, a hit test at the head's centre gave `HitAreaHead`, and a bust
  framed from that hit area's bounds worked. A pose group set at export switched with `showPose`,
  fading her headwear out, and setting a part's opacity to 0 hid it.
- **Lip sync:** the mouth followed loudness with no lag. Her voice messages span p10 -35, p50 -19
  and p90 -9.4 dB, where macOS's `say` is flatter (p25 -23, p90 -15): a first map of -50…-18 dB held
  her mouth wide open, and -40…-8 dB put her median near 0.64, but through connected speech the
  mouth still rarely shut between syllables. The curve's peak and dip windows
  ([Lip sync](#lip-sync)) are what shut it there.
- **Exports:** a command-line export took about 4.7 s and 1.5 GB of memory. `tml.p2lrt` was 4.4 MB,
  3.6 MB with zstd, about half of it its one 4096² PNG page: a 2048² canvas, 25 meshes, 4,011
  vertices, 7 parts, 78 parameters, `Idle` a 12 s loop and `Talk` 6 s.

On a call, on 2026-11-23, in the free browser smoke on Playwright's headless shell (Chrome for
Testing 159, its WebGL on SwiftShader) on the same Mac: from **Call** to the test rig's stage ready,
while the call connected, the longest main-thread task took 137–142 ms in four runs of six, and
none passed 50 ms in the other two ([the video call](web-app.md#the-browser-smoke-test)).

For VRM, on 2026-11-30, in a hidden Electron 45.5.0 window on an Apple silicon Mac (WebGPU on
Metal), with a 110 MB VRM (129 skinned meshes, 773,825 vertices, 57 textures, 966 upload strips)
drawn in its worker at 800×1000:

- **Loading** took 1.39 s before strips overlapped, about 0.35 s of it parsing and decoding; the
  textures' strips then took 0.7 s one at a time, and the shader compile 0.3 s more (5.4 s with a
  cold shader cache). With 16 strips in flight they take 0.4 s, alongside the compile, and the
  load 0.83–0.90 s.
- **A frame:** her update and draw take the worker 2.6 ms of CPU, and her bounds took 2.5 ms more
  each frame until they were measured only after a read; a frame's round trip from the main thread
  fell from 5.4 to 3.0 ms.
- **An alpha read** on WebGPU used to draw her again into a 1×1 target: 3.5 ms to come back, and
  220 ms (440 ms cold) for the first, which compiled that target's pipelines while her frames
  waited. Copying the canvas pixel (`readCanvasAlpha`) takes 2.2 ms, 2 ms the first time, and a
  frame with a read fell from 11.1 to 3.1 ms now that `frameDone` doesn't wait for it.
