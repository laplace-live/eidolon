// The shell's call at each point of its life, for the views that show it.
import { createElement, type ReactNode } from "react";
import {
  CallPresenceContext,
  type ShellCall,
  ShellCallContext,
} from "@/features/call/call-context";
import { type CallPhase, IDLE, type PhaseEvent, reducePhase } from "@/features/call/phase";
import { CallSignals } from "@/features/call/signals";
import { CallStages } from "@/features/call/stages";
import { type CastMember, isUp } from "@/features/call/target";
import { NO_CALL } from "@/features/call/use-call";

const after = (...events: PhaseEvent[]): CallPhase => events.reduce(reducePhase, IDLE);
const READY: readonly PhaseEvent[] = [
  { type: "start", at: 1 },
  { type: "dial" },
  { type: "ready" },
];

export const LIVE = after(...READY);
export const DROPPED = after(...READY, {
  type: "disconnected",
  at: 9,
  end: { kind: "dropped", byBot: false },
});
export const HUNG_UP = after(
  ...READY,
  { type: "hang-up" },
  { type: "disconnected", at: 9, end: { kind: "hung-up" } },
);

export function castMember(
  id: string,
  name: string,
  shortName: string,
  model: CastMember["appearance"]["model"] = null,
): CastMember {
  return { id, name, shortName, avatar: false, appearance: { model } };
}

export const MILKY = castMember("milky-green", "明前奶绿", "奶绿");

export const MODEL: NonNullable<CastMember["appearance"]["model"]> = {
  id: "tml",
  name: "TML",
  kind: "psd2live",
  sha256: "0".repeat(64),
  updatedAt: "2026-11-23T00:00:00.000Z",
};

/** `node` in the shell while its call is `call`: none, unless that says otherwise. */
export function inCall(node: ReactNode, call: Partial<ShellCall> = {}): ReactNode {
  const signals = call.signals ?? new CallSignals();
  const value: ShellCall = {
    ...NO_CALL,
    target: null,
    up: isUp(call.phase ?? IDLE),
    serverCall: null,
    layout: "screen",
    video: false,
    shown: false,
    start() {},
    close() {},
    setLayout() {},
    show: () => () => {},
    signals,
    stages: new CallStages(signals),
    ...call,
  };
  return createElement(
    CallPresenceContext.Provider,
    { value },
    createElement(ShellCallContext.Provider, { value }, node),
  );
}
