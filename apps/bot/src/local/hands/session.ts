// A Skydive session: the WebRTC session the desktop app's Skydive page holds, each request Skydive
// acts on, and every command it sends run here and answered. The page carries the data channel's
// messages both ways, with the frame's size and the display it captured; what they mean is
// decided here. Skydive says nothing when it has finished, so a request is done once it has been
// quiet for IDLE_MS.
import { abortableSleep, errorText, isPlainObject, logger } from "@eidolon/config";
import {
  HANDS_GLIDE_MS,
  type HandsExchangeRequest,
  type HandsExchangeResponse,
  type HandsModel,
  type HandsOutcome,
  type HandsSource,
  type HandsState,
  type HandsView,
} from "../api.ts";
import type { ChatGptAuth } from "../chatgpt.ts";
import { actionOf, Cursor } from "./commands.ts";
import type { HandsExecutor } from "./executor.ts";
import { refusal, typedAfter } from "./floors.ts";
import {
  type CommandResult,
  commandResults,
  openSkydive,
  SkydiveRefused,
  textAppend,
} from "./skydive.ts";

/** Skydive quiet this long after its last batch has done what it was asked. */
const IDLE_MS = 4000;
/** A request it took and hasn't acted on by then needed nothing done. */
const UNANSWERED_MS = 15_000;
/** How much of what Skydive typed the floors look back over: a few lines' worth. */
const MAX_TYPED_CHARS = 4000;

interface Turn {
  readonly id: number;
  readonly source: HandsSource;
  readonly text: string | null;
  actions: number;
  readonly labels: string[];
  outcome: HandsOutcome | null;
  timer?: ReturnType<typeof setTimeout>;
  /** Ends a sleep or a glide once the request is over. */
  readonly over: AbortController;
}

export interface HandsSessionDeps {
  readonly auth: ChatGptAuth;
  readonly executor: HandsExecutor;
  readonly open?: typeof openSkydive;
  /** ms since the epoch, as each command's answer carries it. */
  readonly now?: () => number;
  readonly idleMs?: number;
  readonly unansweredMs?: number;
  readonly glideMs?: number;
}

export class HandsSession {
  readonly #deps: HandsSessionDeps;
  #phase: HandsState["phase"] = "opening";
  #turn: Turn | null = null;
  #turns = 0;
  #cursor: Cursor | null = null;
  #view: HandsView | null = null;
  /** The last request was cut short, and the owner has asked for nothing since. */
  #halted = false;
  /** What Skydive has typed, which the floors read as one text. */
  #typed = "";
  /** The same with what failed, which may be there all the same. */
  #tried = "";

  constructor(deps: HandsSessionDeps) {
    this.#deps = deps;
    deps.executor.onTakeover(() => this.#interrupt("takeover"));
  }

  /** Skydive's answer to the page's `offer`, once the executor can act here. */
  async open(offer: string, model: HandsModel): Promise<string> {
    const problem = await this.#deps.executor.prepare();
    if (problem !== null) throw new SkydiveRefused(problem, `Skydive can't act here: ${problem}`);
    const session = await (this.#deps.open ?? openSkydive)(this.#deps.auth, offer, model);
    logger.info(`[skydive] Session ${session.id} opened on ${model}`);
    return session.sdp;
  }

  /** Takes the page's messages and the owner's request; answers what the page sends Skydive. */
  async exchange(input: HandsExchangeRequest): Promise<HandsExchangeResponse> {
    if (this.#phase === "closed") return { send: [], state: this.state() };
    this.#look(input.view);
    const send: string[] = [];
    const halted = this.#halted;
    if (input.front === "note") await this.#deps.executor.noteFront().catch(() => {});
    // Before what comes with the request runs: its keys are for that app too.
    if (input.front === "restore") await this.#deps.executor.restoreFront().catch(() => {});
    for (const raw of input.received) {
      let event: unknown;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }
      if (isPlainObject(event)) await this.#event(event, send);
    }
    // The owner asked after all of that was sent, but before a stop, a takeover, a refusal or the
    // session's end that came as it ran, which ends what they asked as well.
    if (this.state().phase === "closed" || (this.#halted && !halted)) {
      return { send, state: this.state() };
    }
    const text = input.instruct?.trim() ?? "";
    if (text !== "" || input.talking === true) this.#halted = false;
    if (text !== "") {
      const turn = this.#begin("typed", text);
      this.#arm(turn, this.#deps.unansweredMs ?? UNANSWERED_MS);
      send.push(JSON.stringify(textAppend(text)));
    }
    return { send, state: this.state() };
  }

  state(): HandsState {
    const halted = this.#halted;
    if (this.#turn === null) return { phase: this.#phase, turn: null, halted };
    const { id, source, text, actions, labels, outcome } = this.#turn;
    return {
      phase: this.#phase,
      turn: { id, source, text, actions, labels: [...labels], outcome },
      halted,
    };
  }

  /**
   * The owner stopped Skydive: the request ends, the pointer and keys are theirs again, and what
   * Skydive still sends for it is refused until they ask for something, as after a takeover.
   */
  async stop(): Promise<void> {
    this.#interrupt("stopped");
    await this.#release();
  }

  close(): void {
    this.#phase = "closed";
    this.#end(this.#turn, "stopped");
    this.#deps.executor.close();
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #look(view: HandsView): void {
    this.#view = view;
    if (this.#cursor === null) this.#cursor = new Cursor(view.frame);
    else this.#cursor.resize(view.frame);
  }

  async #event(event: Record<string, unknown>, send: string[]): Promise<void> {
    switch (event.type) {
      case "session.created":
        this.#phase = "open";
        return;
      case "computer.commands": {
        const results = await this.#batch(Array.isArray(event.updates) ? event.updates : []);
        if (results.length > 0) send.push(JSON.stringify(commandResults(results)));
        return;
      }
      case "error": {
        const error = isPlainObject(event.error) ? event.error : event;
        const code = typeof error.code === "string" ? error.code : "unknown";
        logger.warning(`[skydive] Skydive reported an error: ${code}`);
        // A spoken request it has no quota for never becomes commands: this is all there is of it.
        if (code === "rate_limit_exceeded") this.#end(this.#under(), "rate-limited");
        return;
      }
      case "closed":
        this.#phase = "closed";
        this.#end(this.#turn, "lost");
        return;
    }
  }

  async #batch(updates: readonly unknown[]): Promise<CommandResult[]> {
    const ready = updates.filter(
      (update): update is { command_id: string; command: Record<string, unknown> } =>
        isPlainObject(update) &&
        (update.op === undefined || update.op === "" || update.op === "ready") &&
        typeof update.command_id === "string" &&
        isPlainObject(update.command),
    );
    if (ready.length === 0) return [];
    // Closed while the exchange ran: nothing it still holds is run.
    if (this.#phase === "closed" || this.#halted) {
      return ready.map((update) => this.#answer(update.command_id, "stopped"));
    }
    const turn = this.#under();
    clearTimeout(turn.timer);
    const results: CommandResult[] = [];
    for (const update of ready) {
      results.push(await this.#command(turn, update.command_id, update.command));
    }
    if (turn.outcome === null) this.#arm(turn, this.#deps.idleMs ?? IDLE_MS);
    return results;
  }

  #answer(id: string, code?: string, timestamp = this.#now()): CommandResult {
    return code === undefined
      ? { command_id: id, status: "succeeded", timestamp }
      : { command_id: id, status: "failed", timestamp, code };
  }

  async #command(turn: Turn, id: string, command: Record<string, unknown>): Promise<CommandResult> {
    const cursor = this.#cursor;
    const view = this.#view;
    if (turn.outcome !== null || cursor === null || view === null)
      return this.#answer(id, "stopped");
    const from = cursor.at;
    const action = actionOf(command, cursor);
    switch (action.kind) {
      case "label":
        turn.labels.push(action.text);
        return this.#answer(id);
      case "draw":
      case "wait":
        return this.#answer(id);
      case "sleep":
        await abortableSleep(action.ms, turn.over.signal).catch(() => {});
        return turn.outcome === null ? this.#answer(id) : this.#answer(id, "stopped");
      case "stop":
        this.#finish(turn);
        return this.#answer(id);
      case "unknown":
        // Its fields too, which name no secret: what a later version learns to run.
        logger.info(
          `[skydive] Skydive sent ${JSON.stringify(command).slice(0, 300)}, which can't be done here`,
        );
        return this.#answer(id, "unsupported");
    }
    const { held } = this.#deps.executor;
    const refused = refusal(action, held, this.#typed) ?? refusal(action, held, this.#tried);
    if (refused !== null) {
      logger.warning(`[skydive] A ${action.kind} was refused; the request ends`);
      this.#interrupt("refused");
      return this.#answer(id, refused);
    }
    if (Math.hypot(cursor.at.x - from.x, cursor.at.y - from.y) >= 1) {
      // The page's cursor glides there meanwhile, from the same command.
      await abortableSleep(this.#deps.glideMs ?? HANDS_GLIDE_MS, turn.over.signal).catch(() => {});
      if (turn.outcome !== null) return this.#answer(id, "stopped");
    }
    const typed = typedAfter(action, held, this.#typed).slice(-MAX_TYPED_CHARS);
    const tried = typedAfter(action, held, this.#tried).slice(-MAX_TYPED_CHARS);
    const started = this.#now();
    const ran = await this.#deps.executor.run(action, view);
    if (ran.ok) this.#typed = typed;
    if (ran.ok || ran.code === "failed") this.#tried = tried;
    if (ran.ok) turn.actions++;
    else if (ran.code === "takeover") this.#end(turn, "takeover");
    return this.#answer(id, ran.ok ? undefined : ran.code, started);
  }

  /** The request under way; what Skydive sends with none typed, the owner said into the mic. */
  #under(): Turn {
    const current = this.#turn;
    return current === null || current.outcome !== null ? this.#begin("voice", null) : current;
  }

  /** A new request; one still going is done with what it did. */
  #begin(source: HandsSource, text: string | null): Turn {
    if (this.#turn !== null) this.#finish(this.#turn);
    const turn: Turn = {
      id: ++this.#turns,
      source,
      text,
      actions: 0,
      labels: [],
      outcome: null,
      over: new AbortController(),
    };
    this.#turn = turn;
    return turn;
  }

  #arm(turn: Turn, ms: number): void {
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => this.#finish(turn), ms);
    turn.timer.unref?.();
  }

  /** The request is cut short, by the owner or a floor: nothing more of it runs until they ask again. */
  #interrupt(outcome: HandsOutcome): void {
    this.#halted = true;
    this.#end(this.#turn, outcome);
  }

  /** Skydive has nothing more to do for `turn`. */
  #finish(turn: Turn): void {
    this.#end(turn, turn.actions > 0 ? "done" : "nothing");
  }

  #end(turn: Turn | null, outcome: HandsOutcome): void {
    if (turn === null || turn.outcome !== null) return;
    turn.outcome = outcome;
    clearTimeout(turn.timer);
    turn.over.abort();
    logger.info(
      `[skydive] A ${turn.source} request ended ${outcome} after ${turn.actions} actions`,
    );
    // A key or button still down would stay down, and the owner's pointer parked; after a
    // takeover, it frees the executor for the next request.
    void this.#release();
  }

  async #release(): Promise<void> {
    try {
      await this.#deps.executor.release();
    } catch (error) {
      logger.warning(`[skydive] Giving the pointer and keys back failed: ${errorText(error)}`);
    }
  }
}
