import type { ChatDisplay, ChatEventOf, PermissionLevel, ReplyMode } from "@eidolon/chat";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { ChatCommand } from "./commands";
import type { RecorderProblem } from "./use-recorder";

/** What she is doing while a tool runs, by the tool's name. */
const TOOL_STATES: Readonly<Record<string, MessageDescriptor>> = {
  take_selfie: msg`Taking a selfie…`,
  recall_streams: msg`Looking through the stream archive…`,
  voice: msg`Recording a voice message…`,
  start_task: msg`Starting a task…`,
  message_task: msg`Passing it on to the task…`,
  answer_task: msg`Answering the task…`,
  stop_task: msg`Stopping the task…`,
  check_task: msg`Checking on the task…`,
  schedule_follow_up: msg`Planning a follow-up…`,
  cancel_follow_up: msg`Calling off a follow-up…`,
};

export function toolState(name: string): MessageDescriptor {
  return TOOL_STATES[name] ?? msg`Using a tool…`;
}

/** How a decision chose who answers, by its source. */
export const SOURCE_LABELS: Readonly<Record<ChatEventOf<"decision">["source"], MessageDescriptor>> =
  {
    single: msg`She's the only persona in this chat, so she answers every line.`,
    mention: msg`The line @-mentioned someone, and whoever a line mentions answers first.`,
    model: msg`The director chose from how it scored the line.`,
    fallback: msg`The director didn't answer in time, so simple rules chose: a mention, a name in the line, then the most talkative.`,
  };

/** Each reply mode's name, as a chat's settings and her studio offer it. */
export const REPLY_MODE_LABELS: Readonly<Record<ReplyMode, MessageDescriptor>> = {
  auto: msg({ message: "Auto", context: "reply mode" }),
  text: msg({ message: "Text", context: "reply mode" }),
  voice: msg({ message: "Voice", context: "reply mode" }),
};

/** What each reply mode does. */
export const REPLY_MODE_HELP: Readonly<Record<ReplyMode, MessageDescriptor>> = {
  auto: msg`Replies come as voice messages when a line suits one, more often after one of yours, and as text otherwise.`,
  text: msg`Replies always come as text.`,
  voice: msg`Replies always come as voice messages.`,
};

/** Each display's name, as a chat's settings and Settings offer it. */
export const DISPLAY_LABELS: Readonly<Record<ChatDisplay, MessageDescriptor>> = {
  focus: msg({ message: "Focus", context: "chat display" }),
  normal: msg({ message: "Normal", context: "chat display" }),
  verbose: msg({ message: "Verbose", context: "chat display" }),
};

/** What each display shows, in the chat and on a call. */
export const DISPLAY_HELP: Readonly<Record<ChatDisplay, MessageDescriptor>> = {
  focus: msg`Task cards are hidden, but a task that waits for you still shows above the message box. On a call, she still tells you when a task starts, waits for you and ends.`,
  normal: msg`Each task shows as one card that updates as it works. On a call, she tells you when a task starts, waits for you and ends.`,
  verbose: msg`Her newest running task's card also shows its steps as they happen. On a call, she also tells you how far a task's plan has got as it goes, which costs a reply each time.`,
};

/** Each permission level's name, as a chat's picker, its settings and Settings offer it. */
export const PERMISSION_LABELS: Readonly<Record<PermissionLevel, MessageDescriptor>> = {
  ask: msg`Ask for Approval`,
  auto: msg`Approve for Me`,
  full: msg`Full Access`,
};

/** What each level lets her tasks do without you, under its name. */
export const PERMISSION_HELP: Readonly<Record<PermissionLevel, MessageDescriptor>> = {
  ask: msg`Her tasks ask you before each command that does more than look, each script, each file they write outside your folders, each MCP call and each web address they made up.`,
  auto: msg`Her tasks get on with it, and ask you only about real risks, such as deleting your files, sending something or spending money. The task's model reviews what they do, billed to the task.`,
  full: msg`Her tasks do anything on this computer as you, without asking. The spend pause still holds.`,
};

/** What a toast says once a command has set the chat's display. */
export const DISPLAY_CHANGED: Readonly<Record<ChatDisplay, MessageDescriptor>> = {
  focus: msg`Focus is on for this chat`,
  normal: msg`Normal is on for this chat`,
  verbose: msg`Verbose is on for this chat`,
};

/** What each command does, as the composer's `/` list says it. */
export const COMMAND_HELP: Readonly<Record<ChatCommand, MessageDescriptor>> = {
  focus: msg`Hide this chat's task cards`,
  normal: msg`Show each task as one card`,
  verbose: msg`Also show a running task's steps`,
  stop: msg`Stop a task in this chat`,
};

/** Why a recording didn't start or send, as a toast's title and line. */
export const RECORDER_PROBLEMS: Readonly<
  Record<RecorderProblem, { readonly title: MessageDescriptor; readonly body: MessageDescriptor }>
> = {
  denied: {
    title: msg`Your microphone is blocked`,
    body: msg`Allow microphone access for this page in your browser's site settings, then try again.`,
  },
  busy: {
    title: msg`Your microphone is in use`,
    body: msg`Another app is using your microphone. Close it, then try again.`,
  },
  missing: {
    title: msg`No microphone found`,
    body: msg`Connect a microphone, then try again.`,
  },
  insecure: {
    title: msg`The microphone isn't available here`,
    body: msg`Browsers allow the microphone only on secure pages. Open Eidolon at http://localhost or http://127.0.0.1.`,
  },
  unknown: {
    title: msg`Your microphone didn't start`,
    body: msg`Check your microphone, then try again.`,
  },
  short: {
    title: msg`Too short to send`,
    body: msg`Hold the microphone button while you talk, or click it to start and again to send.`,
  },
};
