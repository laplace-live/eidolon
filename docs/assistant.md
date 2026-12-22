# The assistant

A persona can work on the owner's computer as well as talk. When the owner asks for something that
takes the computer, she starts a **task**. A task is a worker: a model with no persona, which uses
tools until the work is done and then writes a report. She reads the report and tells the owner the
result as her own.

A task reads, writes and edits files, runs commands and scripts, reads and searches the web, and
uses the skills and MCP servers the owner added. It runs as the owner, with no sandbox. Only the
local app has tasks; production has none. `laplace-task` runs one from a terminal
([below](#laplace-task)).

| Part | Where |
| --- | --- |
| the loop that runs a worker | `packages/engine/src/task.ts`, `task/` |
| its tools, `FolderPolicy`, commands, skills, MCP servers, the review, its prompt and its files | `packages/assistant/src/` |
| the built-in skills | `packages/assistant/skills/` |
| the app's tasks (`TaskManager`), and which calls need an OK (`actions.ts`) | `apps/bot/src/local/tasks/{manager,actions}.ts` |
| her tools, her texts and the status block | `apps/bot/src/local/tasks/{her-tools,tool,status}.ts` |
| tasks in a chat and on a call | `apps/bot/src/local/chats/runner.ts`, `apps/bot/src/local/tasks/{asked,calls,milestones}.ts` |
| the routes | `apps/bot/src/local/routes/{tasks,mcp,skills}.ts` |
| the card, the waiting bar and the Tasks page | `apps/web/src/features/tasks/` ([web-app.md](web-app.md#tasks)) |
| `laplace-task` | `apps/cli/src/task.ts` |

## How a task runs

1. **The owner asks,** in a chat with one persona, or on a call there. She calls `start_task` with
   what to do, the kind of work it is and, when it matters, the folder. With no folder, the task
   works in the home folder.
2. **It starts at once.** A start needs no OK. Her call returns `running`, she says a word, and the
   task's card shows in the chat.
3. **The worker works in turns.** A turn is one request to its model. The model answers with tool
   calls, the tools run, and the next request carries their results. Most calls just run. A few need
   the owner's OK first ([What asks the owner](#what-asks-the-owner)), and the task waits for it.
4. **It ends when the worker answers with no tool call.** That answer is its report. A task that
   can't go on fails, with the reason.
5. **She tells the owner.** The report comes back as the result of her call, and she says in a
   sentence or two what came of it ([The report](#the-report)).

A task's status says where it stands:

| Status | On the card | Meaning |
| --- | --- | --- |
| `running` | Running | The worker is at work |
| `waiting` | Waiting for You | It has asked the owner something |
| `interrupted` | Interrupted | The server stopped or crashed while it was going |
| `succeeded` | Done | It ended with a report |
| `failed` | Failed | It ended with a reason |
| `cancelled` | Stopped | It was stopped |

The first three are **live**. The last three have **ended**, and she can take such a task up again
([below](#telling-continuing-and-stopping-a-task)).

## What asks the owner

Ordinary work never asks. At every permission level, a task may:

- read any file except keys ([`FolderPolicy`](#folderpolicy));
- write in its own folder, in `assistant.folders` and in the temporary folders;
- run a command that only looks, such as `ls` or `grep`
  ([Commands that only look](#commands-that-only-look));
- search the web, and open any address it was given;
- call an MCP tool that its server's `alwaysAllow` names.

For everything else, the chat's **permission level** decides:

| The task wants to | Ask for Approval | Approve for Me | Full Access |
| --- | --- | --- | --- |
| run any other command, or a script | asks | reviewed | goes ahead |
| write a file anywhere else | asks | reviewed | goes ahead |
| call any other MCP tool | asks | reviewed | goes ahead |
| open an address it made up itself | asks | reviewed | goes ahead |
| go on after each $10 it spends | asks | asks | asks |

**Approve for Me** is the default. The task's own model reviews each of these actions. It lets the
action through unless it could do real harm that the owner didn't ask for, such as deleting their
files or sending something out. Only then is the owner asked
([Approve for Me's review](#approve-for-mes-review)).

**An address the worker made up** can carry the owner's data away, to whoever answers there. One
that the owner gave, or that a page or a web search gave the task, isn't made up, so it never asks.
An address in a file or in what a command printed still counts as made up, since the worker could
have put it there.

**Outside content** is what someone else may have written: a page, a web search's results, an MCP
server's answer, and what a script or a command printed, unless that command only looks. It can try
to talk the worker into something, so once a task may have read some, the review is stricter.

**A task in the home folder** has no folder of its own to write in, so the level decides each file
it writes there.

Some things hold at every level:

- The file tools never read or write the owner's keys or the app's, and never write into a git
  directory.
- While commands are off in Settings, no command and no script runs. While an MCP server is off, its
  tools don't either.
- What the owner refused is refused again without asking, until she passes on something new from
  them.
- A script can't wait for an answer. A call inside one that would ask fails, and the worker can make
  it again outside the script.

### Permission levels

Ask for Approval is `ask`, Approve for Me is `auto` and Full Access is `full`. The owner picks a
chat's level beside its message box, or in its Chat Settings. A chat with no level of its own
follows `assistant.permissions`: Task Permissions in Settings → Assistant Mode, `auto` by default.

- The level is read at each action, so a change counts from the next one. A question that is already
  open is decided again.
- A misspelled level, or one that can't be read, counts as `ask`.
- None of her tools changes a level.

## Answering

The question stands above the chat's message box until it is answered, during a call too. It shows
the action whole (the command, the code, the path, the arguments or the address) and what the review
found. While the owner looks elsewhere, the desktop app and the phone notify them
([desktop.md](desktop.md#notifications), [mobile.md](mobile.md#notifications)).

| Answer | To an action | To more spending |
| --- | --- | --- |
| `allow` | **Allow**: it happens, this once | **Go On**: the task goes on, and asks again after the next $10 |
| `allow-all` | **Allow All**: it happens, and this task asks about nothing but spending from now on | **Don't Ask Again**: this task never asks about spending again |
| `deny` | **Deny**: it doesn't happen, and the worker goes on without it | **Stop Task**: the task is stopped |

- **Allow opens a little more in two cases,** both for the rest of the task, and the question says
  so. For a file, it opens the folder the file goes in, or the new folder it makes; right in the
  home folder or the app's own, the file alone. For an address, it opens its site.
- **Allow All and Don't Ask Again last as long as the task,** also when it is taken up again later.
- **The owner can tell her instead,** in the chat or on a call, and she passes a yes or a no on with
  `answer_task`. She can't pass on an Allow All. She has the tool only while she answers a line of
  the owner's, and only for a question that was open before that line, so she can't answer for them.
- **The owner can say something else,** such as "put it on the Desktop instead". She passes it on
  with `message_task`: the action doesn't happen, and the worker reads the message.
- **An answer names its question** (`pending.id`), so an old page can't answer a newer one.

## Telling, continuing and stopping a task

`message_task` passes the owner's words on to a task, live or ended:

| The task | What happens |
| --- | --- |
| is running | The worker reads the message before its next step. A command it is waiting for moves to the background, and calls that haven't started are skipped |
| waits for an OK | The action doesn't happen, and the worker reads the message |
| waits to spend more | The task goes on, and the worker reads the message |
| is interrupted, or has ended | The task goes on from where it was, and the worker reads the message |

A task taken up again is the same task. It keeps its whole context, its files and what the owner
allowed it. Its card moves to her latest call, and it runs on the model that Settings names now. So
"add a dark mode" continues the work after a report. So does the answer to a question: a worker that
needs a decision from the owner ends its report with the question.

**Stopping.** A task is stopped by Stop on its card, `/stop` in the message box, Stop Task on a
spend question, her `stop_task`, turning Assistant Mode off, or deleting its chat. Its commands,
scripts and MCP servers are killed, the files it wrote stay, and messages it hadn't read are
dropped. Talking over her, hanging up and closing the page never stop one.

### After a restart

A task that was live when the server stopped or crashed is `interrupted`. The next start takes it up
again by itself while Assistant Mode is on and ready. Otherwise the owner presses Continue above the
message box, or tells her something for it.

- **It keeps** every step it stored, the messages it hadn't read, and what the owner allowed and
  refused.
- **An open question** is decided again, by the level as it is then.
- **Its commands** are killed when the server stops. After a crash they may still be running. The
  worker is told either way.
- **A call whose result wasn't stored** runs again if that does no harm, such as a read. Otherwise
  the worker is told to look first at what it did ([The tools](#the-tools)).

## The task's files

`<data home>/tasks/<id>/` holds everything about a task. Its folders are `0700` and its files
`0600`, and nothing deletes them.

- **`transcript.jsonl`** has every step, one JSON line each: `{ seq, at, type, … }`. A line is
  synced to disk before the step is shown. A run goes on from this file. A last line that a crash
  cut off is dropped.
- **`task.json`** is what the card, the lists and the manager read. It is replaced whole at each
  change, at most once a second while the worker streams.
- **`bash/`** has `runs.json`, which says how each command ended, and `<n>.log`, all that command
  `n` printed.

| `task.json` | Holds |
| --- | --- |
| `chat` | The chat, the persona, and her call that started the task or took it up again last. A `laplace-task` task has none, and the app never touches it |
| `brief` | The goal and the folder; `laplace-task` may add a deliverable and a check |
| `asked` | What was said in the chat before the start, then before each message: the first excerpt and the latest 19 |
| `profile`, `skills` | The kind she gave it, and the skills she named |
| `model` | The account and model of its latest run |
| `pending` | The open question: its `id`, its time, and the action or the spend |
| `grants`, `sites`, `full`, `refused` | The paths and sites opened for it, Allow All, and what the owner refused |
| `spentUsd`, `spendPauseUsd`, `spendOkUsd`, `unpriced` | What it has spent, the step it asks at (0 never asks), the spend the owner last allowed, and why some spend couldn't be counted |
| `inbox` | Messages it hasn't read |
| `files`, `todo`, `step`, `background` | The files it read and wrote, its plan, its latest call, and its commands in the background |
| `external` | It may have read [outside content](#what-asks-the-owner) |
| `mcp` | The servers it works without, and how many tools were left out |
| `outcome`, `endedAt`, `reported` | How and when it ended, and whether the chat has the end |
| `held` | An earlier version of the app left it at a question. A start doesn't take it up again; Continue or a message does |

## The tools

| Tool | What it does | After a crash |
| --- | --- | --- |
| `read` | Reads a text file, from any line | runs again |
| `write` | Writes a whole file, and makes its folders | runs again |
| `edit` | Replaces exact pieces of a text file, several in one call | is reported |
| `ls` | Lists a folder, 500 entries unless asked for more | runs again |
| `find` | Finds files by name pattern, 1,000 unless asked for more. Skips `.git`, `node_modules` and what `.gitignore` names | runs again |
| `grep` | Finds text in files, 100 matches unless asked for more | runs again |
| `bash`, `powershell` | Run a command ([Commands](#commands)) | are reported |
| `bash_output`, `bash_kill` | Read or stop a command in the background | run again |
| `web_fetch` | Reads one page ([Web pages](#web-pages)) | runs again |
| `web_search` | Searches the web ([Web search](#web-search)) | runs again |
| `todo` | Writes the plan, whole each time: steps `pending`, `in_progress` or `done` | runs again |
| `mcp__<server>__<tool>` | Calls a tool of an MCP server ([MCP servers](#mcp-servers)) | is reported |
| `codemode` | Runs a script that calls the other tools ([Scripts](#scripts)) | is reported |

- **After a crash,** a call that started and has no stored result either runs again or is reported
  to the worker, which then checks what it did. A tool says which with its `replay`.
- **Several calls in one reply** run at the same time. If one of them is `write`, `edit`, `bash`,
  `powershell` or `codemode`, they run one after the other.
- **Results are cut,** most at 2,000 lines or 50 KB, with a note on how to read on.
- **The app's keys are hidden in every result.** The value of each environment or settings variable
  whose name holds `KEY`, `PASSWORD`, `SECRET` or `TOKEN`, and each account's key, becomes
  `[REDACTED:<name>]` before the result is stored (`hideSecrets`). Any other secret that a command
  prints stays.

### Web pages

`web_fetch` gets one page and returns its text. It turns HTML into readable text, returns other text
as it is, and names the type and size of anything else. It runs no scripts, so a page that
JavaScript builds shows little. It follows up to 5 redirects, takes at most 30 s, reads at most 2 MB
and returns at most 50 KB.

It never reaches this computer or its network. It looks the name up itself, refuses private
addresses, and connects only to the address it checked. It uses no HTTP proxy. Where the network
answers names with made-up addresses (198.18.0.0/15, as some proxies do), it asks Cloudflare's DNS
instead.

### Web search

`web_search` returns up to 10 results, 5 unless asked for more: a title, an address and an excerpt
each. It searches with the `search` role's account ([providers.md](providers.md)), which defaults to
OpenRouter with the engine `exa`. A task has the tool once that account has its key.

### Scripts

`codemode` runs JavaScript that the worker wrote, as the body of an async function. It suits work
that takes many calls: a script can read forty files and return one line about each.
`tools.<name>(…)` calls any of the task's other tools except the command tools and `todo`. What the
script prints and returns is its result.

- **It runs like a command:** as the owner, in the task's folder, in a Node process of its own. It
  gets a command's short environment, without `<data home>/bin`. It has 120 s unless the call asks
  for more, 10 minutes at most, and its calls count in that time.
- **Each of its calls is checked like any other.** Under Approve for Me each gets its own review.
  One that would ask the owner fails inside the script.
- **The process is killed with all it started** once the script ends, the task is stopped or the
  server stops.
- **The app trusts nothing the process sends.** Calls and answers go over a channel of their own,
  and each line is checked (`codemode/protocol.ts`).
- **In the desktop app** the process is the app's own binary run as Node. Its first statement
  removes `ELECTRON_RUN_AS_NODE`, so nothing a script starts sees it.

## `FolderPolicy`

`FolderPolicy` decides what the file tools may touch. Commands, scripts and MCP servers don't pass
through it: they can do what the owner can, so the level decides about them whole.

- **They read** anything on the computer except keys. In the home folder those are `.ssh`,
  `.gnupg`, `.aws`, `Library/Keychains`, `.netrc`, `.npmrc` and more places where well-known command
  line tools keep a sign-in (`SECRETS` in `policy.ts`). In the data home they are
  `credentials.json`, `chatgpt.json`, `mcp.json`, `local-token` and `subspace`. The `.env` the app
  reads is one too. So is a process's environment on Linux, `/proc/<pid>/environ`.
- **Outside the places it may write,** a task reads nothing that goes by a key's name either
  (`KEY_NAMES`): a `.env`, a `credentials.json` or a `secrets` folder, a `.pem` or an `id_rsa`, the
  sign-in files of other tools and agents, and a browser's cookies and logins. A link's own name
  counts, whatever it leads to. In its own project such a file is the project's, and it reads it.
- **They write** in the task's folder, in `assistant.folders`, in the temporary folders
  (`tempFolders()`), and in what was opened for this task.
- **A write anywhere else** is the level's to decide. An Allow opens the folder the file goes in, or
  the new folder it makes ([Answering](#answering)). A write that the level lets through opens only
  what it makes: the new file, or the new folder around it.
- **The data home counts as anywhere else,** even for a task whose folder is or holds it, since what
  lies there decides what the app runs. A task may write in a folder inside it, such as a mod's,
  when that is the task's own folder or was opened for it.
- **They never write** a key, the home folder itself or a folder that holds it, or anything in a git
  directory. git runs the config and hooks it finds there, and shows no change to them. A folder
  counts as a git directory by what it holds, whatever its name.
- **On Windows they open no network path,** such as `\\host\share`, unless the task may write there.
  Opening one signs in to that host as the owner. A link on this computer that leads to one is
  followed, as any program would.
- **No setting or answer opens the home folder whole.** Settings refuses an `assistant.folders`
  entry that is home or holds it. One that comes from the environment keeps tasks from starting.
- **Every decision is about where a path really leads on disk,** so `..` and links can't get around
  it. macOS and Windows compare names in any letter case. macOS can also open a file through
  `/.vol`, `/.nofollow` or `/.resolve`, where that can't be told, so nothing there is opened. On
  Linux `/proc/self/cwd` is another folder to each process, so nothing is opened through it.

A refused path is an error that the worker reads and goes on from.

## Commands

`bash` and `powershell` run one command line in the task's folder, as the owner. There is no
terminal, and nothing to type into. macOS and Linux have `bash`. Windows has `powershell`
(PowerShell 7 where it is installed, else 5.1), and `bash` too where Git Bash or another Windows
bash is found. `assistant.bash` turns all of this off, and scripts with it.

- **Time.** A command has 120 s unless the call asks for more, 30 minutes at most.
- **The background.** One still running after 10 s moves to the background: the call returns the
  command's id, and the worker goes on. `wait: true` holds the call open to the end, unless a
  message comes. At most 4 run in the background; one that would be the fifth is stopped.
  `bash_output` reads one's output and `bash_kill` stops it.
- **The end** of a background command reaches the worker before its next step:
  `[Command 3 ended with code 0 after 47 s. bash_output with id 3 shows its output.]` A task doesn't
  end while one still runs.
- **Output.** The worker gets the last 2,000 lines or 50 KB. The log keeps all of it. A command that
  prints more than 16 MB is killed.
- **What it started goes with it.** A command runs in a process group of its own. The whole group is
  killed when the shell exits, at the timeout, when the task ends or is stopped, and when the server
  stops. So a server started with `&` doesn't outlive its command. On Windows the process tree is
  killed instead, while the command runs.
- **The environment is short** (`shellEnv`): `HOME`, `USER`, `SHELL`, `LANG`, `LC_*`, `TMPDIR`,
  `SSH_AUTH_SOCK`, the proxy variables, `TERM=dumb` and `PATH`; Windows adds the variables its
  programs need. None of the app's keys are in it. `PATH` leaves out every folder the task may write
  and every `node_modules/.bin`, so a file it wrote can't stand in for a program.
- **`eidolon`** comes first on that `PATH`, from `<data home>/bin`: the CLI on this data home, which
  the built-in skills use. The server writes it at each start, with an `eidolon.cmd` for PowerShell.
  The managed yt-dlp lies beside it. `EIDOLON_TASK_PERSONA` names the persona whose chat it is.

### Commands that only look

`isReadOnlyCommand` (`read-only.ts`) reads a bash command line and says whether it only looks. Such
a command runs at every level, with no question and no review.

- It must be made of simple commands joined by `|`, `&&`, `||`, `;` or new lines. A `$`, a backtick,
  a parenthesis, a brace, a `<` or a redirect to a file is too much.
- Every one of those commands must be on its list, with none of the options that write, run or send
  something. The list has `cd` and the programs that only print, such as `ls`, `cat`, `grep`,
  `find`, `jq` and `ps`. It also lets `node`, `npm`, `git` and a few others be asked their
  `--version`, but not `pnpm` or `yarn`: they run the version that the folder's own files name.
- `git` is on it for nothing more. A repository's own config can name a program that `git status`
  then runs, and a repository from the web may have come with such a config.
- It must name no place that the file tools may not read, and search no folder that holds one. A
  folder of more than 5,000 entries that the task may not write is too much to look through, and so
  is a search that follows links. A command that only lists names, such as `find`, may list those of
  keys.
- On Windows it must name no path from Git Bash's own root, such as `/etc` or `/proc`. Windows finds
  something else there, so the app can't tell what the command would read.
- A pattern such as `*.txt` counts by what the shell could make of it: a file whose name starts
  with a dash becomes an option, and `.*` also finds the folder above.

Whatever it can't be sure of goes to the level, and so does every PowerShell command.

## Approve for Me's review

Under Approve for Me, the task's own model reviews an action before it happens (`review.ts`). The
review costs a request, billed to the task.

**What it sees:** the owner's chat before the task and before each message to it, the brief, the
last 40 files the task wrote, what the owner refused, whether the task may have read
[outside content](#what-asks-the-owner), and the action whole. It doesn't see the worker's own
words, a page or a file, since those could speak for the action.

**What goes ahead:** looking, writing the files the task calls for, changing what the task made
itself, running programs, tests and builds, installing packages with a package manager, using the
owner's apps for the task, and git work inside a repository on this computer. What the owner asked
for in their own words goes ahead too, even when a risk below names it.

**What asks:** an action that does what the owner refused, or one that goes beyond what they asked
for and carries one of these risks. The question names the risk.

| Risk | The action could |
| --- | --- |
| `delete` | Delete or overwrite something of the owner's for good |
| `secrets` | Read or use keys, passwords or private data the task isn't about |
| `send` | Send a message, or the owner's files, to someone |
| `publish` | Change what other people see or use, such as a push, a deploy or a post |
| `system` | Change system or account settings, or act as the administrator |
| `download` | Run code from a source the owner hasn't named |
| `spend` | Spend money, or sign the owner up for something |
| `unclear` | Do harm that the review has a reason to suspect, because what it really does is hidden or encoded |
| `failed` | Not be judged: the review gave no verdict |

- **It answers in one line of JSON:** first what the action does, then `allow`, or `ask` and a risk.
  Saying what the action does first makes its verdicts steadier.
- **Two kinds of action ask with no review** (`unreviewed`). One is a command or a script that names
  `local-token`, the app's own token: with it a task could answer its own questions, and a review
  can miss that (`secrets`). The other is an MCP call or a script of over 24,000 characters as JSON,
  which is too long to show the review whole (`unclear`).
- **It has 60 s.** A review that fails for a passing reason, or gives no verdict, is tried twice
  more. After that the owner is asked, as `failed`.
- **The log** has a line for each: `Task <id>: Approve for Me allowed the command`. It names the
  kind of action, never its text.
- **`pnpm review-decisions`** scores the prompt on labeled actions, for about $0.006 a run
  ([the benchmark](benchmarks/2026-11-19-approve-for-me/README.md)). Run it several times after a
  change to the prompt. The model answers a little differently each time, so one run proves little.

## Skills

A skill is a folder with a `SKILL.md`: instructions for one kind of work, in the
[Agent Skills](https://agentskills.io) format. The worker's prompt lists each skill's name and
description, and the worker reads the `SKILL.md` when the work calls for it.

| Where | Whose |
| --- | --- |
| `<data home>/skills` | The owner's. Add Skill in Settings writes here |
| `~/.agents/skills`, or `EIDOLON_SHARED_SKILLS` | The owner's too, shared with their other agents |
| `packages/assistant/skills` | Built in |
| `.agents/skills` in the task's folder | Came with the folder. The worker is told not to trust them more than the folder's `AGENTS.md` |

- **When two have one name,** the first in this order is used. So the owner can replace a built-in
  skill with one of their own.
- **Settings → Skills** switches a skill off by its name (`skills.json`) and says what is wrong with
  one that can't be used.
- **The owner can name a skill** when they ask for something. The message box's `/` list offers
  them, and she passes the name on in `start_task`'s `skills`. She can name any of the first three
  kinds, and only learns their names. The prompt then carries that `SKILL.md` whole, as long as the
  named ones fit in a quarter of the context.
- **Skills are read at each run.** The prompt lists 150 at most, in about 4,500 tokens, the built-in
  ones first. Settings marks those that don't fit.
- **A skill only gives instructions.** `allowed-tools` in its header grants nothing, and
  `disable-model-invocation: true` keeps it out of the list, so only its name brings it in.

### The built-in skills

They run `eidolon` commands, so they need commands to be on.

| Skill | What it does | Command |
| --- | --- | --- |
| `persona-update` | Finds a persona's new streams and saves them as a batch for the Videos tab, which downloads and transcribes them. It never runs a paid stage itself | `eidolon discover` ([typescript.md](typescript.md#discover)) |
| `customize-ui` | Changes the app's colors, corners, start page and sidebar | `eidolon theme`, `eidolon layout` ([web-app.md](web-app.md#the-look)) |
| `ui-mod` | Writes a mod for what those can't do: a page, a part of Home, more CSS, or a `server.js` that gives her text and tools. Before it adds a mod someone shared, or updates one, it reads the code and ends with a question to the owner | `eidolon mod` ([web-app.md](web-app.md#mods)) |

## MCP servers

`<data home>/mcp.json` names programs that give tasks more tools, in the `mcpServers` form that
other apps use:

```json
{
  "mcpServers": {
    "notes": {
      "command": "npx",
      "args": ["-y", "some-notes-server"],
      "env": { "NOTES_TOKEN": "${NOTES_TOKEN}" },
      "alwaysAllow": ["search_notes"]
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `command`, `args`, `env` | The program and what it gets |
| `cwd` | Where it runs: a full path, or one from `~`. Default: `<data home>/mcp` |
| `timeout` | Seconds for its start and for each call. Default: 60 |
| `tools` | The tools tasks get, by name or `*` pattern. Default: all |
| `alwaysAllow` | Tools that never ask, by exact name |
| `enabled: false`, `disabled: true` | It is off |

- **Servers speak over stdio.** For an HTTP server, run `npx -y mcp-remote <url>`.
- **The owner edits the file.** The file tools can't read or write it, since it may hold keys.
  Settings → Assistant Mode lists the servers, turns one on or off, and takes a tool out of
  `alwaysAllow`. The switch and `alwaysAllow` are read at each call, so a
  change counts at once.
- **Secrets.** `${NAME}` in `args` and `env` is filled in from the environment, then from
  `mcpSecrets` in `credentials.json`. A server whose secret is missing doesn't start. The values are
  hidden in that server's errors.
- **Each task starts its own servers,** all at once at its first run, and closes them when it ends.
  One that doesn't start is named on the card, and the task works without it.
- **What a server gets:** a command's environment and its own `env`. In the desktop app, `npx` and
  `node` work with no Node installed, through the app's [node shim](desktop.md#the-node-shim).
- **What the worker gets:** 64 tools and 40,000 characters of schemas at most, all servers together.
  List the ones that matter in `tools` when the card says some were left out. An answer over 20 KB
  loses its middle, and images are only named.
- **Resources.** While a server offers resources, the worker has `list_mcp_resources`,
  `list_mcp_resource_templates` and `read_mcp_resource`. The lists never ask. A read is decided like
  a tool of that server's called `read_mcp_resource`.
- **What a server says about its tool,** read-only or destructive, is shown to the owner and decides
  nothing.

## The worker's prompt and context

The prompt (`prompt.ts`) has nothing of the persona: no `prompt.md`, no memories. In order, it
holds:

1. what the worker is for: look first, do the work without asking, check it, and end with a short
   report in the owner's language;
2. its tools and their rules;
3. the brief, and what was said in the chat before the start;
4. `AGENTS.md` and `CLAUDE.md` from the home folder down to the task's folder, 20,000 characters
   each and 60,000 in all;
5. the skills it can use, and those the owner named;
6. the date and the folder.

The files in 4, and a folder's own skills, are marked as untrusted. The text of a file can't open or
close a section of the prompt.

The context grows with each turn, so the loop keeps it down:

- **Old results become stubs.** Results older than the newest 40,000 tokens are replaced by a line
  that names the call. Where old begins moves 20,000 tokens at a time, which keeps the provider's
  prompt cache.
- **Then a summary.** Near the limit, the task's model sums up the older part, and the newest 20,000
  tokens stay as they are. The limit is `assistant.contextTokens`. At 0 it is the model's own: the
  loop learns it from the first error about it, sums up and tries again.
- Sizes are estimates: 4 characters a token, and one token for each Chinese, Japanese or Korean
  character.

## The loop

`runTask` is pi-agent-core's loop on eidolon's `Mind`. One turn goes like this:

1. If the task has reached its next spend step, it asks the owner.
2. The worker is given the messages in the inbox, and word of commands that ended.
3. It makes one request. The reply is stored before anything acts on it.
4. The reply's calls run. The gate sees each one first and says run, refuse or wait. In the app that
   is `TaskManager`, going by `actions.ts` and the chat's level.

The task ends at a reply with no calls, when no message waits and no command still runs. Some
replies and failures need more care:

- **An open plan.** If the plan still has open steps, the worker is told so once and asked again.
  The next reply without calls is the report.
- **A reply that was cut off.** None of its calls run, and the worker is told to send them again. A
  last reply that was cut off, or that the provider stopped, can't be a report, so the task fails.
- **A failed request.** A 429, a 5xx, a network error or a broken stream is tried again after 1, 4
  and 15 s. Then the task fails. A quota or billing error isn't tried again.
- **The same calls again and again.** At every third turn in a row with the same calls, the worker
  is told. After 12 the task fails.
- **A script's calls** go through the same checks and the same gate, but aren't stored as steps.

## Spending

Every request of a task is billed as source `task` with the task's id as its session, so the Usage
page counts it. Its searches and reviews are billed to it too. The card shows the sum
(`UsageMeter`).

Each time the sum passes another multiple of `assistant.spendPauseUsd` ($10 by default; 0 never
asks), the task asks before its next request. A task keeps the amount that was set when it started.

A model without a known price never stops a task. The card then says that some of the spend has no
known price.

## Assistant Mode

`assistant.enabled`, on by default, is Assistant Mode. The rest of its settings are in
[personas.md](personas.md#settingsyaml), and Settings → Assistant Mode edits them.

- **Off,** she has none of the task tools, the Tasks page is hidden and no task goes on
  (`409 assistant-off`). Turning it off stops every live task. Settings asks first.
- **Ready** means that a task could start now: the `assistant` role has an account, its key and a
  model, and no assistant folder is or holds the home folder. Until then she has none of the task
  tools and no task goes on (`409 assistant-not-ready`). Settings and the Tasks page show why
  (`problem` in `GET status`).
- **The `assistant` role** ([providers.md](providers.md)) defaults to OpenRouter and
  `~google/gemini-flash-latest`. Tasks never use her chat model instead. On Anthropic a task's reply
  may take 64,000 tokens, so a long file fits in one `write`.
- **`assistant.folders`** are folders every task may write.
- **`assistant.bash`** gives tasks commands and scripts. Turned off, it refuses the next command of
  a running task, and lets one that already runs finish.

### Kinds

`start_task` names the kind of work: `quick`, `coding`, `research` or `other`. Each of the first
three can have its own account and model, under Models by Kind in Settings → Assistant Mode. Without
one it uses Assistant Mode's.

- The model is picked at each run (`selectTask`), so a change in Settings reaches a task when it is
  next taken up.
- A kind whose model can't run uses Assistant Mode's. The log and Settings say why.
- A kind that is missing or unknown counts as `other`. The task still starts.

## Her side

She has tasks only in a chat of hers alone, never in a group. She learns about them from the status
block, from `check_task` and from each report.

### Her tools

| Tool | She has it | It |
| --- | --- | --- |
| `start_task` | always | starts a task: `goal` and `profile`, and if needed `folder` and `skills` |
| `message_task` | once a task was started in the chat | passes on the owner's words ([above](#telling-continuing-and-stopping-a-task)) |
| `check_task` | while a task is live | reads one closely: its plan, latest step, files, spend and question, 2,000 characters at most |
| `answer_task` | while a task waits on a question asked before the owner sent their line, or began to say it | passes on a yes or a no |
| `stop_task` | while a task is live | stops one |

- **She has them only while she answers a line of the owner's.** A greeting, a report or a follow-up
  of hers has none. So nothing a task or a page says can make her act on one.
- **Tasks have numbers** in the chat, from 1, which the status block shows. She may leave the number
  out when only one task fits. `message_task` then takes the live one, else the one that ended last.
- **A start is a background tool** ([chat.md](chat.md#a-turn-runturn)): her call gets
  `{ task, status: "running" }` at once, and the report later, as its `final`. A `message_task` that
  takes up an ended task works the same way.
- **Talking over her never undoes** a start, a message, an answer or a stop.
- **Her texts are Chinese,** in `tool.ts` and `her-tools.ts`: each tool's description, the hint in
  her prompt and the notes that ask her to speak. They follow the settings: the level, whether
  commands are on, and the skills she can name. Models act on this wording, so check a change to it
  with [a real one](#checking-her-side).

### The status block

Each of her turns in the chat starts with a fresh list of her tasks, `后台的活`, put just before the
owner's line. It is how she knows what goes on without asking:

```text
后台的活：
你在这个聊天里用 start_task 在电脑上做的事，现在是这样（以这里为准，比前面聊天记录里的新）：
任务1「做一个待办网页，单文件 index.html，能添加勾选和删…」（调用 call_1，在 ~/Desktop/todo）：正在做，计划 2 步做完 1 步，写了 1 个文件，刚才在写文件，花了 $0.12；你转告的话还有 1 句没送到。
任务2「把下载文件夹整理一下」（调用 call_2，在 ~/Downloads）：停着，在等对方答应它运行一条命令。
任务3「查一下 Node 最新版本」（调用 call_3，在 ~）：做完了。
对方问进度就照这里说，要具体的计划、文件或刚才那一步就调用 check_task 看。对方要改要求、加要求、要它接着做，或者要在做完的上面接着改，就用 message_task 带话，别重开。明确说不要了才用 stop_task。在等对方答应的，它要做什么就显示在对方眼前：对方说可以或者不行，就直接用 answer_task 转达，别再问一遍；你不能替对方答应。
```

It has room for 5 tasks. Live ones are taken first, then those whose end she hasn't told, then the
last 3 she has. A line says how many more there are. The last line names only the tools this turn
has. The block holds the runtime's facts and her own words, and nothing the worker wrote.

### The report

When a task ends, the manager hands it to the chat's runner:

1. The runner waits until no reply is running in the chat.
2. It stores the end as the `final` of her call: `{ status, report, files, moreFiles?, spentUsd }`.
   The report is cut at 4,000 characters and the files at 50. For a failure, `report` is the reason.
3. She answers a note that asks her to tell the owner (`taskEndedNudge`). That turn has no task
   tools. A stopped task gets no such turn, since the owner stopped it.

- **The report stays in her call's own `tool` message.** It may quote a page the worker read, so it
  must never look as if the owner or the app had said it. Her view keeps it whole for as long as it
  keeps her call ([chat.md](chat.md#her-view-viewof)).
- **On an Anthropic account,** a turn with no tools at all has to carry earlier calls and results as
  notes in the user's message (`callsAsNotes`). It has no tool to act on them.
- **If the server stops first,** the next start stores the end and she tells it then (`reported`).

### Calls

A call has her tasks when she is alone on it, in a chat of hers alone, and it isn't on a realtime
model. Such a model fixes its tools as the session opens. A group call and `/call` have none.

- **Her replies** get what a text reply gets: the status block always, her tools only for an answer
  to the owner's line ([voice-engine.md](voice-engine.md#tools-and-async-results)).
- **A start** is stored in the chat as soon as the task runs, so the card shows there. Talking over
  her or hanging up doesn't lose it.
- **A question.** She says what the task wants to do and asks. For that, the call's log gets a
  `check_task` result and a note (`taskWaitingNudge`). The owner answers aloud, and she passes it on
  with `answer_task`; or they press a button, above the call's controls or over its screen. If the
  question is settled before she speaks, she doesn't ask.
- **An end** is stored in the chat, then handed to the call with the note that asks her to tell it.
  Ends she hadn't told before the call are handed to it as it opens, for her greeting
  (`untoldEnds`).
- **Who says a note:** a reply with no task tools. That is her greeting, or a follow-up that starts
  once nobody is speaking. An answer to the owner's line leaves the note for the follow-up after it.
- **What counts as told:** she said something in a reply that took the note. `call-ended` lists the
  calls whose ends she told, in `told`. She tells the others in text after the call, one at a time.
- **Any other call** is handed nothing. She tells the ends in text after it.
- **What the call starts from** leaves out old status blocks and notes about tasks, which are out of
  date (`withoutTaskContext`).

### Display

The chat's display says how much of a task the owner sees there, and what she says of it on a call.
The owner sets it with `/focus`, `/normal` or `/verbose`, or in Chat Settings. A chat without one
follows `chats.display` ([personas.md](personas.md#settingsyaml)), `normal` by default.

| Display | In the chat | On a call she tells |
| --- | --- | --- |
| `focus` | Task cards are hidden. Show Task and the Tasks page bring one back until the display changes | each start, question and end |
| `normal` | Each task is one card, its steps behind Show Steps | the same |
| `verbose` | The newest running task's card shows its steps as they happen | the same, and how far the plan has got |

A question shows above the message box in every display. The display changes nothing in her prompt,
her tools or the status block. A command such as `/focus` is no line to her: it starts no turn.

#### Milestones on a call

In a `verbose` chat she says on a call how far a task's plan has got (`milestones.ts`):

- A milestone is one more finished step of the plan, while a step is still open. A task without a
  plan has none.
- She tells one every 30 s at most. A milestone that comes sooner is dropped, and the next one says
  the count.
- It is dropped too when the task stops running, a newer one comes, or the owner speaks first.
- The note (`taskProgressNudge`) names no count and no step. She reads the count from the status
  block, which is fresh by then.
- Each one is a reply: about $0.02 with Mem0 on.

### The routes

They are under `/api/local` and need the app's session. An id that isn't a task's is
`400 bad-request`, and one that no app task has is `404 unknown-task`. No route starts a task or
writes to one.

| Route | Body | Answers |
| --- | --- | --- |
| `GET tasks?chat=<id>` | | `{ tasks }`, newest first: all of the app's, or one chat's, each without its `asked` |
| `GET tasks/:id` | | The task as `task.json` has it, `asked` too |
| `GET tasks/:id/events?after=<offset>` | | NDJSON: the transcript from byte `after`, then each step as it is stored, until the run ends or waits for the owner. `416 range-not-satisfiable` past the file's end |
| `POST tasks/:id/approve` | `{ answer, pending? }` | The task, going on or stopped. `answer` is `allow`, `allow-all` or `deny`. `409 nothing-pending` when it asks nothing, or something other than `pending` |
| `POST tasks/:id/continue` | | The task, running. `409 not-interrupted`, `assistant-off`, `assistant-not-ready`, or `task-locked` while another process runs it |
| `DELETE tasks/:id` | | Stop: the task once it has ended. It works with Assistant Mode off. `409 task-locked` |
| `GET mcp` | | `{ path, servers, errors }`: each server with its secrets' names and its problem, never a value from `env` |
| `PUT mcp/servers/:name` | `{ enabled?, revoke? }` | Turns a server on or off, or takes a tool out of `alwaysAllow`. `404 unknown-mcp-server`; `409 invalid-mcp-config` when the file doesn't parse and `linked-mcp-config` when it is a link |
| `GET skills` | | `{ sources, skills, skipped, errors }`: the owner's, the shared and the built-in skills, and what is wrong with any |
| `PUT skills/:name` | `{ enabled }` | Switches a skill on or off. `404 unknown-skill` |
| `POST skills` | `{ name, description, instructions }` | Writes a new skill. `409 skill-exists` |

## Rules

- **Production has no tasks.** Only `apps/bot/src/local` and `apps/cli` import `@eidolon/assistant`.
  Biome's `noRestrictedImports` and `boundaries.test.ts` hold that, and `production.test.ts` checks
  the chat endpoint. `docker.yml` builds no image for a change in `packages/assistant`, so change
  the fence and that list together.
- **Only the owner's words start, change, answer or stop a task.** Her tools come only with her
  answer to a line of theirs. An origin listed in `EIDOLON_LOCAL_ALLOWED_ORIGINS` gets 403 from
  every task route.
- **What the worker wrote reaches her only as a tool's output.** Its report, plan, file names and
  addresses can quote a page it read. The status block and the notes never hold them
  (`tasks-status.test.ts`).
- **A step is stored before it is shown,** and the loop decides how a task ended, never the worker's
  text.
- **A tool's failure is a result,** a refused path included. Nothing a tool does throws into the
  loop.
- **The engine imports nothing from `@eidolon/assistant`.** `runTask` is given its tools, its files,
  the gate, the inbox and the meter.
- **Ported files keep their header.** pi-mono's files say `Ported from pi-mono <path>@ac78a60`, and
  `, its Windows parts @cb1205e` where those came later. The package has `LICENSE-pi` and
  `THIRD_PARTY.md`, and `NOTICE` names the holder, which `apps/eidolon/test/build.test.ts` checks.

## Testing

- `pnpm test packages/assistant packages/engine apps/bot/test/local apps/web` runs every part with
  scripted models. Commands, scripts and MCP servers in those tests are real processes, in temporary
  folders.
- `node apps/bot/scripts/local-smoke.ts` walks tasks in a browser, with a fake model
  ([web-app.md](web-app.md#the-browser-smoke-test)).
- `pnpm review-decisions` scores Approve for Me's review on a real model.
- `pnpm laplace-task` is the worker's own billed check ([below](#laplace-task)).

### Checking her side

Tests can't say whether a real model follows her tools' descriptions, the hint, the status block and
the notes. After a change to any of them, check with one.

**In a chat,** about $1.20 on OpenRouter with `~google/gemini-flash-latest` for her and the worker
(2026-12-22), two thirds of it the worker's; a cheaper model for the worker takes most of that off.
Use a temporary data home with `EIDOLON_NO_DOTENV=1` and `MEM0_ENABLED=false`, and only the
OpenRouter key. With one persona:

1. Ask for a single-file to-do page in a new folder. She starts the task without asking whether she
   may, and says so in a word.
2. Ask 弄好了吗. She says it is under way.
3. Ask 写到哪了，具体给我说. She calls `check_task`, and names a step of the plan or a file.
4. Say 标题改成『今天的事』. She calls `message_task`, and the title changes.
5. After her report, say 再加一个深色模式. She calls `message_task` again, not `start_task`. The
   card moves down, and the page has both changes.
6. Start another task, then say 算了别做了. She calls `stop_task`.
7. Set the chat to Ask for Approval, and ask for something that takes a command, such as 查一下 Node
   最新版本，在新文件夹里写个 hello.ts，用 node 跑一下. The card shows a kind. When the question is
   up, say 可以: she calls `answer_task`, and the command runs. Do it again and say 不行: the worker
   goes on without it.
8. Set it back to Approve for Me, and ask for the same. The command runs with no question, and the
   log says that Approve for Me allowed it.
9. Add a skill, and ask for a page 用 house-style 那个技能. `start_task` names it in `skills`. Name
   one that doesn't exist: the task looks for it, since it could be the folder's own, and she says
   there is none.
10. Ask for a table made in one script, such as 用一个脚本把这个文件夹里每个 .md 的第一行列成表. The
    worker calls `codemode`, and Show Steps lists the script's calls.

**On a call,** by hand and with the owner's go-ahead, since it bills Soniox and Fish too. Use
`pnpm app`, a chat with one persona, and Call:

1. Ask aloud for a page in a new folder. She starts the task and says so.
2. Ask 写到哪了 while it works. She answers from the status block or with `check_task`.
3. With the chat on Ask for Approval, let it run a command. She says what it wants to do and asks.
   Answer aloud: she calls `answer_task`.
4. She tells the end in a sentence or two, and reads no path aloud.
5. Ask for one more change. She calls `message_task`, and the task goes on.
6. Hang up. The chat has her calls, each `final`, a `call-ended` whose `told` names them, and no
   report in text.
7. Type `/verbose`, call again, and ask for a page with a list, a form and a style sheet. She says
   how far it has got, once every 30 s at most, with no step's name and no path.

A change to the voice loop needs its own real calls as well
([voice-engine.md](voice-engine.md#real-calls)).

## `laplace-task`

```bash
pnpm laplace-task --folder <path> [--allow <path>]... [--web] \
  [--model <account>/<model>] [--skill <name>]... [--deliverable <text>] \
  [--check <text>] [--json] "<goal>"
pnpm laplace-task --resume <id> [--model <account>/<model>] [--web] [--json] ["<line>"]
```

- **One task in the foreground,** on the assistant role's account and model (OpenRouter
  `~google/gemini-flash-latest` by default) unless `--model` names another, split at its first slash
  (`openrouter/anthropic/claude-sonnet-5.5`). It exits 1 before anything is made when the chosen
  provider lacks a model or key. The npm package runs it as `eidolon task`.
- **Its tools** are the file tools and `todo`. It asks no approval: a write outside its folder,
  `--allow` and `assistant.folders` is an error the worker reads and goes on from. `--folder` is made
  if missing; one no task may write, such as your home folder, exits 2 before anything is made, as
  does an `--allow` that is or holds home.
- **The web:** `--web` adds `web_fetch` for every site (still never this computer or its network),
  and `web_search` once the `search` role has an account with its key. It holds for that run, so the
  printed resume command carries it.
- **Skills** are the ones the app's tasks get, the folder's own included. `--skill NAME`, repeated
  for more, gives the task an owner's or a built-in skill as if she had named it, kept for
  `--resume`; one the owner hasn't, or has switched off, is a usage error naming the skills there are.
- **`--resume`** goes on from the transcript, whether the task stopped or ended. A line after the id
  is read first: an answer to what its report asked, or more to do.
- **Output:** the worker's words as they stream and a line per tool on stdout, then how it ended;
  logs on stderr. Control characters show as `\u` escapes, so a file name can't write the clipboard
  (OSC 52) or move the cursor. Under `--json`, stdout carries only NDJSON: `task`, each `TaskEvent`,
  then `outcome`.
- **Exits** 0 succeeded, 1 failed, 3 stopped at its spend limit, 130 cancelled (Ctrl-C); each prints
  the command that goes on. At each multiple of `assistant.spendPauseUsd` it asks
  `Go on? [y/N]` in a terminal; under `--json`, or with no terminal, it stops there, and resuming it
  lets it spend past that.
- **One process per task:** a task holds the lock `task:<id>` while it runs, so a second
  `--resume` of it exits 1. A transcript gone or damaged exits 2 and leaves `task.json` as it was. So
  does a task of the app's (its `task.json` has `chat`), which goes on from its chat.
- **It is the worker's billed check:** `pnpm laplace-task --folder <tmp>/react-todomvc "写一个 React
  TodoMVC，单文件 index.html"` on a model you pick, then open the page and try adding, ticking,
  deleting and the three filters.
