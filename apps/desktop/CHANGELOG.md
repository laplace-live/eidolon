# laplace-eidolon-desktop

## 0.20.1

### Patch Changes

- bad7ae8: Leave Claude room to think before her reply is cut off
- bad7ae8: Look past streams up before she says she can't remember them
- bad7ae8: Retry a transcript chunk when the model's thinking uses up its whole reply

## 0.20.0

### Minor Changes

- ed1e635: Use OpenAI's Skydive from the desktop app, signed in with your ChatGPT plan
- 3edfa0d: Answer a task's question by telling her yes or no, typed or spoken
- 2454c33: Keep your own mouse while Skydive works, and stop it with Esc twice
- 1610db4: Lean the desktop companion when dragged or poked, with chest and hips taps
- ccc4c29: Share your screen with her on a call, and she sees it as she answers
- 591dbde: Move VRM models with motions by category, bundled or imported
- 1fc1400: Speak in MOSS's voices, in calls and in a chat's voice messages
- f61a279: Send push notifications to paired phones for her replies and tasks
- 3edfa0d: Let her tasks work without asking, except before something harmful
- f61a279: Send her voice's loudness on calls that ask, to move an avatar's mouth
- 3edfa0d: Pick up a finished task where it left off when you ask her for more

### Patch Changes

- bb537e2: Load only the motions a call plays as it starts
- 800818c: Stand the desktop companion's feet on the edge below her
- fd23755: Keep VRM companions' feet on the edge as they idle, and their nods in sight

## 0.19.0

### Minor Changes

- 34f2afd: Let a mod's reminder play her voice message aloud as it arrives

### Patch Changes

- 99b0e4d: Upgrade Electron, pnpm, Three.js, werift, Pipecat, and workspace packages

## 0.18.0

### Minor Changes

- 942c9ab: Tasks list and read the resources the owner's MCP servers offer
- 7b2eb2e: Let tasks run scripts that call their own tools in loops and chains
- 064ed0f: Tasks on Windows run commands in PowerShell, with or without Git Bash
- 064ed0f: Tasks load a folder's own skills only once you trust the folder
- 064ed0f: Let a mod plan her follow-ups, and show which mod set off her line

### Patch Changes

- 488fb7b: Ask a task's worker once more when it stops with its plan unfinished
- 488fb7b: Hide the app's keys and tokens in what a task's tools return

## 0.17.1

### Patch Changes

- 8129319: She knows Eidolon's own mods, and mod add takes a shared mod's folder

## 0.17.0

### Minor Changes

- 71f9ef1: Run PSD2Live and WebGPU VRM avatar stages in an OffscreenCanvas worker
- b5f2242: Calls play a calling sound until she answers, chosen per persona in Studio
- 9b82812: Mods can add a server.js that gives her text and tools

### Patch Changes

- 6711d1f: Load VRM avatars about a third faster and halve their CPU per frame

## 0.16.0

### Minor Changes

- 2ea765d: Add mods, code the app runs from ui/mods, with eidolon mod and safe mode
- dc8a03c: Group chats wait until you stop typing before anyone answers
- 828297c: She notices how long it has been since the last line in a chat
- 7802ca9: She can plan a follow-up and message you first when it's due
- f477b9c: Reorder or hide sidebar pages and pick the start page from layout.json
- 58b38d0: Share mods on GitHub, and add others' pinned to a commit with eidolon mod
- 3e13ac9: Recolor the app live from theme.json, eidolon theme, or by asking her
- a3a25a0: Hide her stage directions in chats and calls unless Developer Mode is on

### Patch Changes

- 9c325c4: 奶绿 copies fewer example cues and tics, and answers short lines briefly

## 0.15.0

### Minor Changes

- fa948c9: Support VRM 3D character models in Appearance, calls, and Companion

## 0.14.0

### Minor Changes

- 0e88996: Add translucent glass sidebar and full-height macOS window chrome
- ab16a1f: Make sidebar width resizable with double-click reset

### Patch Changes

- 4f0a376: Remove the left accent bar from highlighted list rows

## 0.13.0

### Minor Changes

- 22228eb: Check for updates in the background every hour

### Patch Changes

- c08713f: New macOS Liquid Glass app icon and matching square Windows icons
- b4ab549: Trim unused browser locale packs from the desktop app

## 0.12.0

### Minor Changes

- 028dbb1: Unify Subspace sharing with automatic Relay fallback

## 0.11.0

### Minor Changes

- 7c5cb52: Add desktop Permissions settings and macOS Local Network Subspace support

### Patch Changes

- c0d6b4d: Vary each persona's 2D model motion pace and timing on group calls

## 0.10.0

### Minor Changes

- 8936907: Make voice optional and add custom speech and self-hosted Fish Speech providers

## 0.9.0

### Minor Changes

- bc20092: Enable Assistant Mode and viewer memory by default
- 8415ff7: Replace native updater prompts with a title-bar badge and in-app dialog

## 0.8.0

### Minor Changes

- 9e76a97: Unlimit task context and raise the default spend pause to $10
- 6f28164: Show unread badges in the chat list and keep background chats updated
- 9e76a97: Add desktop chat notifications with custom avatars and group avatar grids
- 7720a5d: Pair with remote Eidolon servers via Subspace direct links or stateless JWKS relay

## 0.7.0

### Minor Changes

- 51bf389: Add group roll-call, silent-member, and @all triggers with 0–100 hop presets

## 0.6.1

### Patch Changes

- ac97b72: Align the group chat decision button beside voice and photo replies
- 1510512: Upgrade the bundled pnpm in the node shim to v12

## 0.6.0

### Minor Changes

- d65edf4: Add a desktop title bar with Back and Forward, and show pages in a card
- 8c164e8: Setup recommends the speech recognition and voice keys instead of requiring them
- d0b28e2: Store viewer memories and knowledge indexes locally on disk with Zvec

### Patch Changes

- 8f4aad8: Name the desktop app LAPLACE Eidolon
- 51aaead: Discard Changes now goes back from unsaved studio edits instead of asking again
- 8887905: Keep tooltips, popovers and menus clear of the window edge

## 0.5.0

### Minor Changes

- 9bbe563: Tune how far her 2D model turns her head in Appearance's new Motion tab
- 76f362e: Build moods from a 2D model's parameters; she nods and shakes without clips
- 15bb7f2: Let her stand partly off screen, with Reset Position in Settings to bring her back
- 15bb7f2: Add Eidolon's menu bar icon on macOS, and show her model files in Finder or Explorer

### Patch Changes

- 5704a53: Round the video call's buttons and message box to match their bars
- 14154cf: Count a tap near her head as a head tap when her 2D model marks no head

## 0.4.0

### Minor Changes

- a7c2c07: See her model face to face when you call a persona that has one
- 7bfe18b: Keep her on your desktop as a companion above your other windows
- a7c2c07: Keep a call going while you move between the app's pages
- ef13210: Import a persona's PSD2Live models in the studio's new Appearance section

### Patch Changes

- 2521a5a: Hanging up as a call connects ends it within seconds, not about 30 s later
- 21366c4: Eidolon asks before a quit drops unsaved changes, which no longer leave it stuck

## 0.3.0

### Minor Changes

- 2358c39: Open Eidolon at login, in the background
- 2358c39: Get a notification when a task needs you or ends while Eidolon is in the background
- 2358c39: Start MCP servers that run npx, node or pnpm on a computer without Node
- 2358c39: On Windows, Restart picks up PATH and variables changed since Eidolon started
- 2358c39: Install the eidolon command for your terminal from Settings
- 2358c39: Choose an Assistant folder in a native folder dialog

### Patch Changes

- 92f0cfb: Say Assistant Commands run on Windows too, with Git Bash, Cygwin or MSYS2
- abc5aa6: Run only Windows' own PowerShell, never a powershell.exe in the current folder

## 0.2.0

### Minor Changes

- 68a3136: Pick her voice from your own Fish Audio voices, private ones included

## 0.1.0

### Minor Changes

- 3ec20d7: Run Eidolon as a desktop app on macOS and Windows
