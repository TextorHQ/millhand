import type { RequestPermissionRequest, RequestPermissionResponse, SessionUpdate } from "@agentclientprotocol/sdk";
import { chooseOption, toAsk, toTurnEvent } from "./acp-map.js";
import type { Answer, Stopped, TurnEvent, TurnHooks, TurnResult } from "./engine.js";

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: "cancelled" } };

/** What one turn has seen so far: the reply, the timeline, the clock, and the pending asks. */
export class TurnRun {
  /** Set once the session is open. Updates and asks for any other session are ignored. */
  sessionId: string | null = null;
  /** True once cancel was requested, by the caller's signal or by close. */
  cancelling = false;
  private reply = "";
  private events: TurnEvent[] = [];
  private firstWord: number | null = null;
  private titles = new Map<string, string>();
  private releaseAsks!: () => void;
  private asksReleased = new Promise<"released">((resolve) => (this.releaseAsks = () => resolve("released")));

  constructor(
    private readonly startedAt: number,
    private readonly hooks: TurnHooks,
  ) {}

  record(update: SessionUpdate): void {
    const event = toTurnEvent(update, this.titles);
    if (!event) return;
    if (event.type === "words") {
      this.reply += event.text;
      this.firstWord ??= performance.now() - this.startedAt;
    }
    this.emit(event);
  }

  /** Answers one permission request through the caller's handler. A handler that throws means "no". */
  async ask(req: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    if (this.cancelling) return CANCELLED;
    const ask = toAsk(req);
    const decide = this.hooks.ask ?? (async () => "no" as const);
    const decided = decide(ask).then(
      (a): Answer => (a === "yes" ? "yes" : "no"),
      (): Answer => "no",
    );
    const first = await Promise.race([decided, this.asksReleased]);
    if (first === "released") return CANCELLED;
    const optionId = chooseOption(req.options, first);
    // No one-time option for this answer: refuse by cancelling, and record what happened.
    const effective: Answer = optionId === null ? "no" : first;
    this.emit({ type: "ask", ask, answer: effective });
    return optionId === null ? CANCELLED : { outcome: { outcome: "selected", optionId } };
  }

  /** Releases every pending ask as cancelled. */
  cancelAsks(): void {
    this.cancelling = true;
    this.releaseAsks();
  }

  result(stopped: Stopped, error?: string): TurnResult {
    return {
      reply: this.reply,
      stopped,
      ...(error === undefined ? {} : { error }),
      events: this.events,
      ms_to_first_word: this.firstWord,
      ms_total: performance.now() - this.startedAt,
    };
  }

  private emit(event: TurnEvent): void {
    this.events.push(event);
    try {
      this.hooks.event?.(event);
    } catch {
      // A broken listener must not break the turn.
    }
  }
}
