# Skydive

OpenAI's Skydive models (`sd-fast`, or `sd-ultrafast`, which answers sooner and spends the plan's
quota up to 10× faster) watch a display as live video and answer in mouse and key commands, which
this Mac runs. It is a feature of the desktop app of its own, apart from calls and personas: Window
→ Skydive puts its composer over the display the pointer is on, the owner asks in words, typed
into it or said after ⌃⌥Space, and Skydive's own cursor glides to each place it clicks while the
owner's arrow stays where they left it, theirs to use, as in Skydive's own app. It is reached with
the owner's ChatGPT plan, through Eidolon's own ChatGPT sign-in, and only on a Mac: production never
loads the sign-in or the session (`apps/bot/src/local/`).

## The ChatGPT sign-in

Settings → Providers → ChatGPT (`apps/web/src/features/settings/chatgpt-card.tsx`) signs in with
OAuth and PKCE through Codex CLI's public client, the one Skydive accepts
(`apps/bot/src/local/chatgpt.ts`, `ChatGptAuth`):

- **The browser's round trip:** Sign In with ChatGPT opens `auth.openai.com`, which comes back to
  `http://localhost:1455/auth/callback`, the only redirect that client takes. The server listens on
  `127.0.0.1:1455` only while a sign-in waits, for at most ten minutes. The Codex CLI's own sign-in
  uses the same port: while it holds it, the page asks for the address the browser ended on instead
  (`POST /api/local/chatgpt/sign-in/finish`). A callback whose `state` isn't the sign-in's changes
  nothing: it is another sign-in's tab, or any page that found the port.
- **The tokens** go to the data home's `chatgpt.json`, mode 0600, and no answer carries one: the
  card shows the account's email and plan. Sign Out deletes the file.
- **Refresh:** an access token lasts ten days and is refreshed within five minutes of its end, or
  once when Skydive answers 401. Refresh tokens rotate, so one refresh at a time spends the stored
  one, and the one replacing it is saved before the new access token is used. A refresh the token
  endpoint refuses (400, 401) signs out; a failing endpoint keeps the sign-in for the next try.
- Every request names Eidolon (`User-Agent: laplace-eidolon/<version>`), never the Codex CLI or
  Skydive's own app.

## The window

`apps/desktop/src/main/skydive-window.ts` makes one transparent window over the display the pointer
is on as Skydive goes on: a panel at the screen saver's level, on every Space, that lets every click
through (`setIgnoreMouseEvents` with `forward`) but those on its island, which the page reports as
the pointer moves over it (`skydiveHit`). It loads `eidolon-app://app/skydive` alone
(`guardSkydiveNavigation`), with its own preload bridge, `window.eidolonSkydive`
(`apps/desktop/src/preload/bridges.ts`): the display to capture (`skydiveScreen`: the
desktopCapturer source of that display's id, whether macOS lets the app record the screen, its
bounds in points, the menu bar's height and the shortcut's label), the island's hits, Turn Off
Skydive (`skydiveOff`), and each press of the shortcut (`skydiveTalk`).

- **The island** (`island.tsx`) sits 12 points under the menu bar, as Skydive's own composer does.
  The composer takes the request, Fast or Ultrafast, the mic and Send, with Turn Off Skydive on
  hover; while Skydive listens or works it folds into an orb, which swells with the owner's voice,
  over a pill with the last line Skydive wrote and Stop; a pill under the composer says how the
  request went. The window is transparent, so there is nothing behind the glass to blur: it is a
  dense tint, light or dark with the theme. The cursor, the orb and the two notes as Skydive starts
  and stops listening (`chime.ts`) are Eidolon's own; nothing of Skydive's app is shipped. It holds
  still while Skydive waits, since it is in the video Skydive is sent.
- **Clicks go through while Skydive drives:** from each command that moves Skydive's pointer until
  the request ends, or for 4 s after the last when none is under way, the island takes no clicks,
  so Skydive's own clicks, and the pointer's moves that come with them, reach the apps beneath even
  where the island is. The owner's click on Stop is then [the helper's](#the-pointer) to take.
- **The shortcut,** ⌃⌥Space while Skydive is on, starts and stops the owner's voice to Skydive. It
  isn't registered while Skydive is off.
- **Permissions:** the window gets the microphone, and the video of a desktop source, each alone
  (`requestAction`'s `skydive`); in background mode it captures nothing. The video needs Screen
  Recording, which the island names when a capture fails without it. Clicks and keys, Skydive's and
  seeing the owner's, need Accessibility, which Settings → Permissions asks for; without it the
  session doesn't open (`skydive-accessibility`).
- **Typing into the composer** takes the keyboard from the app the owner was in: that app is noted
  each time the pointer enters the composer, and as a session comes up, since the pointer may be
  there already, and the request brings it forward again (`open -b`) before Skydive's keys. Esc
  clears what was typed, then gives the keyboard up.

## A session

The page (`apps/web/src/features/skydive/`) captures the display through `getUserMedia` with its
`chromeMediaSourceId`, so no picker asks, and holds an `RTCPeerConnection` with that video (H.264
Constrained Baseline first, its longest side at most 1920, `maintain-resolution`), a silent audio
track the owner's mic replaces while they talk to Skydive, and the `skydive_v1` data channel. Only
the server posts its offer to `https://chatgpt.com/realtime/sd` (`apps/bot/src/local/hands/skydive.ts`),
since the post carries the sign-in; Skydive takes no trickle, so the offer goes once its candidates
are gathered. The page then carries the data channel's messages to the server and back, one
exchange at a time (`POST /api/local/skydive/exchange`), with the frame's size from `getStats` and
the display's bounds, and the server decides what each means (`apps/bot/src/local/hands/session.ts`).
One session at a time (`SkydiveHost`): opening another ends it, and so do signing out of ChatGPT and
Skydive's window closing, however it closes, which main tells the server. The page polls the
session every 100 ms while a request goes on, and every 5 s between requests, so the video stops
once a session has ended without it. Losing
the video or the connection ends the session on the server too, so a batch already sent stops
clicking.

What live sessions showed (`apps/bot/test/local/hands-probe.ts`, on a drawn screen):

- **Events:** `session.created` (Skydive's keyboard: its key names and `en-US` layout),
  `input.accepted` for typed text, and `computer.commands`, batches of updates whose `ready` ones
  are run in order and answered in one `computer.command.results`, each with its `command_id`, a
  status and an epoch-ms time: when an action started, or when anything else was answered. Each
  update says when the picture it was planned on was taken (`input_video_capture_ntp_ms`, from
  1900): 605–712 ms before it came. An update
  whose `op` is another (skyphone names `begin`, `delta` and `cancelled`) is a preview, never run or
  answered.
- **Commands:** `move` and `click` (`{absolute}`, a bare number, or `{relative}` to the pointer),
  `text`, `hold` (a key held for the presses after it), `press` (`key` or `character`), `release`,
  and `label`, a line it writes for the owner, which the overlay shows beside the place it names, or
  its cursor. `scroll`, `sleep`, `wait` and `stop`, which skyphone names, and the Spotlight `hotkey`
  run too, and a drawing is answered done, though nothing here shows one. Anything else is answered
  `unsupported`, so Skydive tries another way.
- **Coordinates** are pixels of the encoded video frame Skydive receives; a frame pixel maps to the
  global point under its centre on the captured display.
- **Speed:** its first command came 0.7 s after typed text, and 1.5 s into a 2.1 s spoken request,
  before the owner finished talking.
- **Done:** Skydive says nothing when it has finished, so a request is done once it has been quiet
  for 4 s (`IDLE_MS`), and needed nothing done when a typed one gets no command in 15 s.

## The pointer

macOS has one pointer, and Skydive's clicks are real events at its own place, so they reach any app.
As its own app does by default, Skydive borrows the pointer, and the owner has it back the moment
they reach for it:

- **Skydive's cursor** is the overlay's: each command that moves the pointer waits 240 ms on the
  server (`HANDS_GLIDE_MS`) while the page's cursor glides there from the same command, so a click
  lands as the cursor arrives. The overlay is in the video Skydive sees, so it sees where its
  cursor is.
- **The owner's arrow** is a copy while Skydive has the pointer: the pointer itself is hidden, and
  the copy stands where they left it, at their Accessibility settings' size and out of screen
  captures, so Skydive sees one cursor, its own. A process that isn't frontmost may hide the pointer
  through the private `CGSSetConnectionProperty(…, "SetsCursorInBackground", true)`, as Skydive's own
  app does. That hide ends as soon as another app comes to the front, which Skydive's clicks do, so
  the pointer is hidden again whenever the front app changes, and every 400 ms.
- **Giving it back:** an event tap sees each mouse event before any app does. The owner's first
  move, click or scroll puts the pointer back where the copy stood and lands there itself, so a
  click without a move first goes where they aimed it, and one of Skydive's that was on its way then
  leaves the pointer where the owner has it. The owner's events are those no process posted: a
  program's, such as a mouse utility's, count for nothing but Stop.
- **What the owner does holds Skydive off and ends no request.** Moving the mouse holds back its
  clicks and drags until it has seen the screen as it was once they stopped; it types and points on.
  A click, a scroll or a key of theirs also cuts short what it is in the middle of, lets go of all it
  holds, and holds back whatever it planned on an older picture. macOS has one of each button too:
  while Skydive holds one, the owner's press of it is no event, and their letting go of it is kept
  from the apps, so what Skydive drags drops where Skydive had it. Skydive hears `skipped` with
  `stale_context`, and its cursor stays where it was, or `interrupted` with `user_input`, as its own
  app tells it, to go on from a new picture; a request it leaves there ends `takeover`, not done.
  That it does go on is its own app's word: no live session here has shown it yet.
- **Stop** ends the request and keeps the session: the island's, where the tap takes the owner's
  click, since the window lets it through, or Esc twice. The page gives its place as it comes up,
  with each poll, and with each exchange, so a spoken request has it before its first command. Once
  stopped, the session is `halted`: what Skydive still sends is answered `failed` with `stopped`,
  and the overlay shows none of it, until the owner asks again, typing or pressing to talk, since
  the mic goes off with it. The page sends the server Skydive's messages and what the owner asked in
  the order they came, so what Skydive sent before they asked stays refused.
- **The helper,** `apps/desktop/native/skydive-hands.m`, does all of this on one thread that owns the
  tap and posts every event, and `MacHands` (`apps/bot/src/local/hands/mac.ts`) runs it, a JSON line
  each way. Only the desktop app ships it. The tap is on from a request's start until a second after
  its end. Its stdin closing, as when the server goes, lets go of everything and gives the pointer
  back. Text is typed as Unicode key events 20 UTF-16 units at a time, never through the pasteboard.
  Keys are the ANSI layout's codes; a held modifier's flag rides on every event until it is
  released. A double click is two clicks within 500 ms and 4 points, counted as the system counts
  them.

`EIDOLON_SKYDIVE_DRY=1` answers every command done without posting anything, logging what it would
have done.

## What keeps it safe

- **Floors** (`apps/bot/src/local/hands/floors.ts`), whoever asked: typed text that wipes a disk,
  runs as root or pipes a download into a shell, however many texts, keys and lines it comes in, and
  the Force Quit, Lock Screen and Log Out chords, are refused, and the request ends there
  (`refused`), as a stop ends one. What follows a click, a drag, a shortcut or a key like Enter or an
  arrow counts as typed elsewhere, on a line of its own, and what failed is read both ways, as typed
  and as not. The floors catch such a command typed plainly; they aren't a sandbox. Pasted text, a
  shell's history or completion, and a line edited with the arrow keys pass them, so what a request
  may do in a terminal is for the owner to watch. A request ending lets go of every key and button
  still held.
- **Turning it on** is the owner's each time, and the island shows while it is on. Its display going
  away, moving or changing size turns it off, since its clicks would land in the wrong places, and
  so does its page dying or never coming up.
- **This computer only:** the Skydive and ChatGPT routes refuse a Subspace peer, whose screen isn't
  this one, and answer for this computer while the app talks to another.

## The routes

| Route | What it does |
| --- | --- |
| `GET /api/local/chatgpt` | The account signed in, and the sign-in under way |
| `POST /api/local/chatgpt/sign-in` | Starts a sign-in, ending any under way |
| `POST /api/local/chatgpt/sign-in/finish` | The address the browser ended on, pasted |
| `DELETE /api/local/chatgpt/sign-in`, `DELETE /api/local/chatgpt` | Ends the sign-in under way; signs out |
| `POST /api/local/skydive` | Opens a session for the page's offer and model |
| `POST /api/local/skydive/exchange` | The data channel's messages, a typed request, `front`, where Stop shows; answers what to send |
| `POST /api/local/skydive/poll` | Where Stop shows; answers how the request is going |
| `POST /api/local/skydive/stop` | Stops the request under way; the session stays |
| `DELETE /api/local/skydive` | Stops the request and closes the session |

A refused open names what to fix: `chatgpt-signed-out`, `skydive-forbidden` (no Skydive on the
account's plan), `skydive-rate-limited`, `skydive-accessibility`, or `skydive-unavailable` where the
server came without the helper, as one the owner started from npm does.

## Checking

`pnpm test apps/bot/test/local/chatgpt.test.ts apps/bot/test/local/hands.test.ts
apps/bot/test/local/skydive.test.ts apps/bot/test/local/skydive-routes.test.ts` covers the sign-in,
the session and the handshake on recorded batches. On a Mac, `skydive-hands.test.ts` beside them
compiles the helper over a pointer in memory (`skydive-hands.m` there) and plays both hands, the
owner's and Skydive's; the real tap, hide and arrow are for a try by hand. A live check spends the
plan's Skydive quota:
`EIDOLON_HOME=<temp> node apps/bot/test/local/hands-probe.ts --scene notes --say "Type hello in the
note, then click Save."` signs in on the temp home, opens Chrome on a drawn screen, and logs every
message both ways to `hands-probe.jsonl` there; `--voice` speaks the request instead, and nothing
on this computer is clicked.
