import type { RequestPermissionRequest, RequestPermissionResponse, SessionUpdate } from "@agentclientprotocol/sdk";
import { chooseOption, toPermissionRequest, toTurnEvent } from "./acp-map.js";
import type { PermissionDecision, Stopped, TurnEvent, TurnHooks, TurnResult } from "./engine.js";

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: "cancelled" } };

/** What one turn has seen so far: the reply, the timeline, the clock, and the pending permission requests. */
export class TurnRun {
  /** Set once the session is open. Updates and permission requests for any other session are ignored. */
  sessionId: string | null = null;
  /** True once cancel was requested, by the caller's signal or by close. */
  cancelling = false;
  private reply = "";
  private events: TurnEvent[] = [];
  private firstWord: number | null = null;
  private titles = new Map<string, string>();
  private releasePermissions!: () => void;
  private permissionsReleased = new Promise<"released">((resolve) => (this.releasePermissions = () => resolve("released")));

  constructor(
    private readonly startedAt: number,
    private readonly hooks: TurnHooks,
  ) {}

  record(update: SessionUpdate): void {
    const event = toTurnEvent(update, this.titles);
    if (!event) return;
    if (event.type === "text") {
      this.reply += event.text;
      this.firstWord ??= performance.now() - this.startedAt;
    }
    this.emit(event);
  }

  /** Answers one permission request through the caller's handler. A handler that throws means "deny". */
  async permission(req: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    if (this.cancelling) return CANCELLED;
    const request = toPermissionRequest(req);
    const decide = this.hooks.onPermission ?? (async () => "deny" as const);
    const decided = decide(request).then(
      (d): PermissionDecision => (d === "allow" ? "allow" : "deny"),
      (): PermissionDecision => "deny",
    );
    const first = await Promise.race([decided, this.permissionsReleased]);
    if (first === "released") return CANCELLED;
    const optionId = chooseOption(req.options, first);
    // No one-time option for this decision: refuse by cancelling, and record what happened.
    const effective: PermissionDecision = optionId === null ? "deny" : first;
    this.emit({ type: "permission", request, decision: effective });
    return optionId === null ? CANCELLED : { outcome: { outcome: "selected", optionId } };
  }

  /** Releases every pending permission request as cancelled. */
  cancelPermissions(): void {
    this.cancelling = true;
    this.releasePermissions();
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
