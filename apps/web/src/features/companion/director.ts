// What the desktop companion's face and head do from moment to moment, pure so a test can run it
// on a clock of its own. Times are milliseconds on the page's performance.now().
import {
  type Direction,
  type DirectionGesture,
  type DirectionState,
  direct,
  directionOf,
  directionState,
  type GestureName,
  type MoodTag,
  type Stance,
} from "@laplace.live/eidolon-sdk/avatar";
import type { CompanionPlace } from "@/lib/desktop";
import { type CompanionCall, NO_COMPANION_CALL } from "./protocol";

export const COMPANION_TICK_MS = 100;
export const DOZE_MS = 300_000;
/** How long a tap lends her its mood, waking her included. */
export const PULSE_MS = 2_000;
export const REACT_GAP_MS = 500;
export const PICK_UP_MS = 1_500;
export const POKES = 5;
export const POKE_WINDOW_MS = 3_000;
/** How long the pokes' pout lasts, and her rest from taps after it. */
export const POKE_REST_MS = 3_000;
/** Strokes across her head that pat it: this many turns of the pointer's way within PAT_MS. */
export const PAT_TURNS = 3;
export const PAT_MS = 1_500;
/** The least travel, in CSS px, that counts as a stroke's way. */
export const STROKE_PX = 6;

export type TapArea = "head" | "chest" | "hips" | "body";

export interface VoiceKey {
  readonly chat: string;
  readonly seq: number;
}

interface Message {
  readonly chat: string;
  readonly seq: number;
  readonly text: string;
}

const same = (key: VoiceKey | null, message: VoiceKey): boolean =>
  key !== null && key.chat === message.chat && key.seq === message.seq;

/**
 * Her direction on the desktop: her own, from her chat replies and voice messages; the call's while
 * she is on one; and what she does by herself, at a tap, a pick-up, and after a while alone.
 */
export class CompanionDirector {
  #own: DirectionState = directionState();
  #call: CompanionCall = NO_COMPANION_CALL;
  #callDirection: Direction | null = null;
  /** The message whose reply she last made, so one that arrives and then plays is made once. */
  #announced: VoiceKey | null = null;
  #voicing: VoiceKey | null = null;
  /** A mood of her own over the direction's, until a time. */
  #lent: { readonly mood: MoodTag; readonly until: number } | null = null;
  /**
   * The gestures she shows, numbered by her alone: a source's gesture plays as a new number the
   * first time its own number shows, so the call's numbers and hers never meet on the stage.
   */
  #gesture: DirectionGesture | null = null;
  #seq = 0;
  readonly #seen: { own: number | null; call: number | null } = { own: null, call: null };
  /** Her page linked anew, and hasn't yet heard of the call. */
  #joining = false;
  /** She joined a call of hers under way: its next direction still holds a gesture from before. */
  #joinedLate = false;
  #touched: number;
  #pokes: number[] = [];
  #restUntil = Number.NEGATIVE_INFINITY;
  #reacted = Number.NEGATIVE_INFINITY;

  constructor(at: number) {
    this.#touched = at;
  }

  said(message: Message, at: number): void {
    this.#touched = at;
    this.#announce(message, at);
  }

  voice(message: Message, playing: boolean, at: number): void {
    if (this.#herCall()) return;
    if (playing) {
      this.#touched = at;
      this.#announce(message, at);
      this.#own = direct(this.#own, { type: "bot-started-speaking", at });
      this.#voicing = { chat: message.chat, seq: message.seq };
      return;
    }
    if (!same(this.#voicing, message)) return;
    this.#stopVoice(at);
  }

  /** Her page linked anew: the call its first message tells of may be under way. */
  joined(): void {
    this.#joining = true;
  }

  call(call: CompanionCall, at: number): void {
    const before = this.#call;
    const was = before.up && before.hers;
    const joining = this.#joining;
    this.#joining = false;
    this.#call = call;
    // A call's end counts as one, so she dozes off only after DOZE_MS without one.
    if (call.up !== before.up) this.#touched = at;
    const hers = this.#herCall();
    if (hers && !was) {
      this.#seen.call = null;
      this.#joinedLate = joining;
      if (this.#voicing !== null) this.#stopVoice(at);
    }
    if (hers) return;
    this.#joinedLate = false;
    this.#callDirection = null;
    // What her own direction gestured during the call is past once she is back to it.
    if (was) this.#note("own", directionOf(this.#own).gesture, false);
  }

  callDirection(direction: Direction): void {
    if (!this.#herCall()) return;
    if (this.#joinedLate) {
      // A call's direction keeps its last gesture until the next, which her page never saw made.
      this.#joinedLate = false;
      this.#seen.call = direction.gesture?.seq ?? null;
    }
    this.#callDirection = direction;
  }

  tap(area: TapArea, at: number): void {
    if (this.#woke(at)) return;
    if (at < this.#restUntil) return;
    this.#pokes = this.#pokes.filter((poke) => at - poke < POKE_WINDOW_MS);
    this.#pokes.push(at);
    if (this.#pokes.length >= POKES) {
      this.#pokes = [];
      this.#restUntil = at + POKE_REST_MS;
      this.#react("pout", at + POKE_REST_MS, at);
      this.#play("annoyed");
      return;
    }
    if (at - this.#reacted < REACT_GAP_MS) return;
    if (area === "head") {
      this.#react("shy", at + PULSE_MS, at);
      this.#play("tap-head");
    } else if (area === "body") {
      this.#react("surprised", at + PULSE_MS, at);
      this.#play("tap-body");
    } else {
      this.#react("pout", at + PULSE_MS, at);
      this.#play(area === "chest" ? "tap-chest" : "tap-hips");
    }
  }

  /** Strokes across her head patted her: she wakes, or takes it gladly. */
  pat(at: number): void {
    if (this.#woke(at)) return;
    if (at < this.#restUntil || at - this.#reacted < REACT_GAP_MS) return;
    this.#react("happy", at + PULSE_MS, at);
    this.#play("pat-head");
  }

  pickUp(at: number): void {
    this.#touched = at;
    this.#react("surprised", at + PICK_UP_MS, at);
  }

  /** A drag ended: she lands where she was put down. */
  putDown(at: number): void {
    this.#touched = at;
    this.#play("land");
  }

  /** A menu opened, a press on her picture: she was touched. */
  touch(at: number): void {
    this.#touched = at;
  }

  /** Her stage was made anew, which plays any gesture it hasn't seen: it gets none until her next. */
  newStage(): void {
    this.#gesture = null;
  }

  /**
   * Another persona is active: she starts over as on a new page, keeping only the call and her
   * gesture numbering. The last one's voice message would never end here: the main window passes on
   * only the active persona's messages.
   */
  newPersona(at: number): void {
    this.#own = direct(this.#own, { type: "reset", at });
    this.#gesture = null;
    this.#announced = null;
    this.#voicing = null;
    this.#lent = null;
    this.#touched = at;
    this.#pokes = [];
    this.#restUntil = Number.NEGATIVE_INFINITY;
    this.#reacted = Number.NEGATIVE_INFINITY;
  }

  tick(at: number): void {
    this.#own = direct(this.#own, { type: "tick", at });
    if (this.#lent !== null && this.#lent.until <= at) this.#lent = null;
  }

  direction(at: number): Direction {
    const own = directionOf(this.#own);
    const call = this.#herCall() ? this.#callDirection : null;
    // Her own gestures are noted during a call too, so going back to her own replays none.
    this.#note("own", own.gesture, call === null);
    if (call !== null) this.#note("call", call.gesture, true);
    const base = call ?? own;
    const dozing = this.dozing(at);
    const lent = this.#lent !== null && this.#lent.until > at ? this.#lent.mood : null;
    return {
      persona: base.persona,
      mood: dozing ? ["lazy"] : [...base.mood],
      pulse: lent ?? (dozing ? null : base.pulse),
      speaking: base.speaking,
      listening: base.listening,
      thinking: base.thinking,
      looking: base.listening ? "viewer" : base.thinking ? "away" : "idle",
      gesture: this.#gesture === null ? null : { ...this.#gesture },
    };
  }

  dozing(at: number): boolean {
    return !this.#call.up && this.#voicing === null && at - this.#touched >= DOZE_MS;
  }

  /** Her eyes may follow the cursor: awake, and no call of hers. */
  follows(at: number): boolean {
    return !this.dozing(at) && !this.#herCall();
  }

  /** Her voice message playing now; null for none. */
  get voicing(): VoiceKey | null {
    return this.#voicing;
  }

  #herCall(): boolean {
    return this.#call.up && this.#call.hers;
  }

  #announce(message: Message, at: number): void {
    if (same(this.#announced, message)) return;
    this.#announced = { chat: message.chat, seq: message.seq };
    this.#own = direct(this.#own, { type: "reply", at, text: message.text });
  }

  #stopVoice(at: number): void {
    this.#own = direct(this.#own, { type: "bot-stopped-speaking", at });
    this.#voicing = null;
  }

  #react(mood: MoodTag, until: number, at: number): void {
    this.#lent = { mood, until };
    this.#reacted = at;
  }

  /** A touch at `at`: true when it woke her from a doze, which is all it does then. */
  #woke(at: number): boolean {
    const dozing = this.dozing(at);
    this.#touched = at;
    if (!dozing) return false;
    this.#react("surprised", at + PULSE_MS, at);
    this.#play("wake");
    return true;
  }

  #play(name: GestureName): void {
    this.#seq += 1;
    this.#gesture = { name, seq: this.#seq };
  }

  #note(source: "own" | "call", gesture: DirectionGesture | null, play: boolean): void {
    if (gesture === null || gesture.seq === this.#seen[source]) return;
    this.#seen[source] = gesture.seq;
    if (play) this.#play(gesture.name);
  }
}

/**
 * What holds her body: the drag while she is held, a doze, else where she was put down; null for
 * none. A doze with no motion of hers in (`dozes`) leaves her where she was put: the stage would
 * stand her up.
 */
export function stanceOf(o: {
  readonly dragging: boolean;
  readonly dozing: boolean;
  readonly place: CompanionPlace;
  readonly dozes: boolean;
}): { readonly name: Stance; readonly mirror: boolean } | null {
  if (o.dragging) return { name: "drag", mirror: false };
  if (o.dozing && o.dozes) return { name: "doze", mirror: false };
  switch (o.place) {
    case "sit":
      return { name: "sit", mirror: false };
    // Motions peek in from the right; the left mirrors them.
    case "peek-right":
      return { name: "peek", mirror: false };
    case "peek-left":
      return { name: "peek", mirror: true };
    case "stand":
      return null;
  }
}

/** Strokes of the pointer across her head: PAT_TURNS turns of its way within PAT_MS pat her. */
export class Strokes {
  #from: number | null = null;
  #way = 0;
  #turns: number[] = [];

  /** The pointer at `x` over her head at `at`; true once that pats her. */
  move(x: number, at: number): boolean {
    if (this.#from === null) {
      this.#from = x;
      return false;
    }
    const travel = x - this.#from;
    if (Math.abs(travel) < STROKE_PX) return false;
    this.#from = x;
    const way = Math.sign(travel);
    if (way === this.#way) return false;
    if (this.#way !== 0) this.#turns = [...this.#turns.filter((turn) => at - turn < PAT_MS), at];
    this.#way = way;
    if (this.#turns.length < PAT_TURNS) return false;
    this.#turns = [];
    return true;
  }

  /** The pointer left her head. */
  leave(): void {
    this.#from = null;
    this.#way = 0;
    this.#turns = [];
  }
}
