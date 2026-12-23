# laplace-eidolon

## 0.31.1

### Patch Changes

- bad7ae8: Leave Claude room to think before her reply is cut off
- bad7ae8: Look past streams up before she says she can't remember them
- bad7ae8: Retry a transcript chunk when the model's thinking uses up its whole reply

## 0.31.0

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

## 0.30.0

### Minor Changes

- 34f2afd: Let a mod's reminder play her voice message aloud as it arrives

### Patch Changes

- 99b0e4d: Upgrade Electron, pnpm, Three.js, werift, Pipecat, and workspace packages

## 0.29.0

### Minor Changes

- 942c9ab: Tasks list and read the resources the owner's MCP servers offer
- 7b2eb2e: Let tasks run scripts that call their own tools in loops and chains
- 064ed0f: Tasks on Windows run commands in PowerShell, with or without Git Bash
- 064ed0f: Tasks load a folder's own skills only once you trust the folder
- 064ed0f: Let a mod plan her follow-ups, and show which mod set off her line

### Patch Changes

- 488fb7b: Ask a task's worker once more when it stops with its plan unfinished
- 488fb7b: Hide the app's keys and tokens in what a task's tools return

## 0.28.1

### Patch Changes

- 8129319: She knows Eidolon's own mods, and mod add takes a shared mod's folder

## 0.28.0

### Minor Changes

- 71f9ef1: Run PSD2Live and WebGPU VRM avatar stages in an OffscreenCanvas worker
- b5f2242: Calls play a calling sound until she answers, chosen per persona in Studio
- 9b82812: Mods can add a server.js that gives her text and tools

### Patch Changes

- 6711d1f: Load VRM avatars about a third faster and halve their CPU per frame

## 0.27.0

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

## 0.26.0

### Minor Changes

- fa948c9: Support VRM 3D character models in Appearance, calls, and Companion

## 0.25.0

### Minor Changes

- ab16a1f: Make sidebar width resizable with double-click reset

### Patch Changes

- 4f0a376: Remove the left accent bar from highlighted list rows

## 0.24.0

### Minor Changes

- 028dbb1: Unify Subspace sharing with automatic Relay fallback

## 0.23.0

### Minor Changes

- 7c5cb52: Add desktop Permissions settings and macOS Local Network Subspace support

### Patch Changes

- c0d6b4d: Vary each persona's 2D model motion pace and timing on group calls

## 0.22.0

### Minor Changes

- 8936907: Make voice optional and add custom speech and self-hosted Fish Speech providers

## 0.21.0

### Minor Changes

- bc20092: Enable Assistant Mode and viewer memory by default

## 0.20.0

### Minor Changes

- 9e76a97: Unlimit task context and raise the default spend pause to $10
- 6f28164: Show unread badges in the chat list and keep background chats updated
- 9e76a97: Add desktop chat notifications with custom avatars and group avatar grids
- 7720a5d: Pair with remote Eidolon servers via Subspace direct links or stateless JWKS relay

## 0.19.0

### Minor Changes

- 51bf389: Add group roll-call, silent-member, and @all triggers with 0–100 hop presets

## 0.18.1

### Patch Changes

- ac97b72: Align the group chat decision button beside voice and photo replies

## 0.18.0

### Minor Changes

- d65edf4: Add a desktop title bar with Back and Forward, and show pages in a card
- 8c164e8: Setup recommends the speech recognition and voice keys instead of requiring them
- 818dd8c: Run the Docker image on Node 24 instead of Bun
- d0b28e2: Store viewer memories and knowledge indexes locally on disk with Zvec

### Patch Changes

- 8f4aad8: Name the desktop app LAPLACE Eidolon
- 51aaead: Discard Changes now goes back from unsaved studio edits instead of asking again
- 8887905: Keep tooltips, popovers and menus clear of the window edge

## 0.17.0

### Minor Changes

- 9bbe563: Tune how far her 2D model turns her head in Appearance's new Motion tab
- 76f362e: Build moods from a 2D model's parameters; she nods and shakes without clips

### Patch Changes

- 5704a53: Round the video call's buttons and message box to match their bars

## 0.16.0

### Minor Changes

- a7c2c07: See her model face to face when you call a persona that has one
- 7bfe18b: Keep her on your desktop as a companion above your other windows
- a7c2c07: Keep a call going while you move between the app's pages
- ef13210: Import a persona's PSD2Live models in the studio's new Appearance section

### Patch Changes

- 2521a5a: Hanging up as a call connects ends it within seconds, not about 30 s later

## 0.15.1

### Patch Changes

- 92f0cfb: Say Assistant Commands run on Windows too, with Git Bash, Cygwin or MSYS2

## 0.15.0

### Minor Changes

- 68a3136: Pick her voice from your own Fish Audio voices, private ones included

## 0.14.0

### Minor Changes

- ea544a4: Pick any supported provider for hearing, chat, voice, embeddings and decisions in setup

### Patch Changes

- 13ad749: Estimate refinement costs at each provider's current prices, not outdated ones
- db02978: Starting Eidolon again links to the running one at the address it listens on
- b9cf40b: Say Eidolon's log, not just the terminal, has an internal error's details
- e2e6262: Stop a cancelled ingest at once, even while it waits out an embedding quota error
- 04d0e3f: Estimate memory's embedding spend when the provider reports none, as knowledge search does

## 0.13.0

### Minor Changes

- db9d808: Run on Windows x64, where tasks run their commands in Git Bash
- 096fb88: Send her images and text files in chats, in the app and through the SDK

### Patch Changes

- bc0e211: A floating message box in chats, its buttons and permission picker inside it

## 0.12.0

### Minor Changes

- b7bd371: Run on Node 24 with no Bun to download
- 37f1484: A built-in persona-update skill finds a persona's new streams to transcribe

### Patch Changes

- 72fdd19: Update undici to 7.30.2 and minimatch to 11.0.5 for their security fixes

## 0.11.0

### Minor Changes

- e4da444: Choose per chat how much her tasks ask you, from Ask for Approval to Full Access
- 3579673: Find the app's pages and your chats in a sidebar on the left, as in a chat app
- 9e7d364: Type / in a chat to pick a command, or one of your skills for her task
- 727445b: Manage skills in Settings, use ~/.agents/skills, and name a skill to her

### Patch Changes

- b7f210e: The local app is now LAPLACE Eidolon, with a new logo and tab icon
- 2ed56dc: A blue theme for the local app
- 1205a07: Hear and transcribe with Soniox's v6 models by default

## 0.10.0

### Minor Changes

- 99d38b4: Let her tasks use the MCP servers you add, asking you before each call
- 99d38b4: Let you pick a model for each kind of task: quick, coding or research
- 99d38b4: Let her tasks run commands on your computer once you allow them
- 99d38b4: Let her tasks use Agent Skills from your data home and the task's folder
- 99d38b4: Let her tasks search the web through an OpenRouter account you pick
- aa03ebb: Ask her in a chat to work in your folders and read the web, with your approval
- aba36d6: Pick /focus, /normal or /verbose for a chat's tasks, and stop one with /stop
- aba36d6: Keep what she says before a tool call in its place; a voice reply speaks the rest
- 2259c57: Run an assistant task in a folder from the command line with laplace-task
- aba36d6: Let her use up to 8 tool rounds a reply (chat.maxRounds), then still answer
- 4b1e84d: Ask her how a task is going, change or stop it, and give her tasks on a call

### Patch Changes

- b4b2484: Her reply on a thinking Claude model no longer fails after several tool rounds
- c2f2402: Run on Bun 1.4.5, which fixes security issues in TLS, HTTP/3 and DNS
- b4b2484: A reply OpenRouter ends with an error no longer counts as finished
- aba36d6: Tool results no longer push her older lines out of production chats
- 875e147: Answer instead of staying silent when Gemini sends back a malformed reply

## 0.9.1

### Patch Changes

- a62824d: Muting your mic on a call in the local app stops sending your voice
- 3acd3da: A cough or noise on a call no longer leaves the thinking dots up with no reply coming

## 0.9.0

### Minor Changes

- 9310a28: Let sites listed in EIDOLON_LOCAL_ALLOWED_ORIGINS call the local app's bot API

## 0.8.0

### Minor Changes

- afca3c8: Set up a persona's voice styles in the studio, each with its trigger words

### Patch Changes

- 07258aa: A group call no longer sits waiting for a greeting no one gives
- 07258aa: A call inside a chat shows what is said as it is said, not once she has finished

## 0.7.0

### Minor Changes

- 9f0e5cc: Call a persona from inside a chat, with the conversation carried over
- a994c23: A chat endpoint for the web client, off until a secret is set
- 5d16254: Group chats where personas answer you and each other
- 039a620: A new voice engine for calls: replies end on time and keep only what you heard
- 039a620: Call everyone in a group chat at once
- 8db1350: Voice messages in chats: she can answer with her voice, and you can talk back
- 3d04686: Chat with a persona in text, and keep many chats

### Patch Changes

- dbb00af: Saving memory or reranker settings in the local app no longer needs a restart
- 2ee1cb4: Messages sent mid-reply no longer cut off whoever is typing or go unanswered
- 67b2c0e: Turn off onnxruntime's telemetry to Microsoft, which could crash Eidolon on exit
- 816901c: Remove the old voice engine

## 0.6.0

### Minor Changes

- dea23e1: Talk through an OpenAI or xAI realtime voice model (experimental)
- dea23e1: Add several accounts of one provider, and pick each role's account per persona
- dea23e1: List the models each provider offers now, in a searchable picker
- dea23e1: Choose any supported provider for each persona's hearing, chat and voice
- dea23e1: See what each provider costs on the new Usage page, for one persona or all
- 03d372e: Answer when she last or first streamed something, and how often

## 0.5.0

### Minor Changes

- f5c448c: A local web app to set up Eidolon, build personas from their videos, and call them
- 4ecd91e: Persona settings now override environment variables, which become her defaults
- 6714428: Install and run Eidolon with npx @laplace.live/eidolon
- c41a712: A new look for the local app: settings by persona in her studio, and avatars
- ef39e62: Build a persona's knowledge from videos and fact files with the new TypeScript tools

### Patch Changes

- 7333ff4: Offline commands stop gracefully when one Ctrl-C or SIGTERM reaches them twice

## 0.4.0

### Minor Changes

- ffb6538: Configure personas and settings in YAML files, with keys kept apart

## 0.3.1

### Patch Changes

- bf8747f: Save viewers' memories reliably when the model thinks at length

## 0.3.0

### Minor Changes

- d78cf45: Add a TypeScript runtime on Bun that runs beside the Python bot
