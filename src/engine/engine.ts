/** What Mordant returns to prime a turn: three texts, already escaped and marked as evidence. Any may be empty. */
export type Priming = { standing: string; cued: string; recent: string };

/** An MCP server offered to the engine, so it can query memory for more. */
export type ToolServer = { name: string; command: string; args: string[]; env?: Record<string, string> };

export type TurnInput = {
  /** Which conversation this turn belongs to. An engine keeps its own history per thread, so what was said on one thread never reaches another. */
  thread: string;
  cwd: string;
  priming: Priming;
  event: string;
  tools?: ToolServer[];
  /** How long the turn may run, in milliseconds. The engine is told, so it can pace its work, and the turn is stopped at the limit with `stopped: "limit"`. */
  limitMs?: number;
};

/** A tool call the engine wants permission for. */
export type PermissionRequest = { id: string; title: string; kind: string; detail: unknown };
export type PermissionDecision = "allow" | "deny";

export type TurnEvent =
  | { type: "text"; text: string } // part of the reply
  | { type: "tool_call"; title: string; status: string } // a tool call or step, for the timeline
  | { type: "permission"; request: PermissionRequest; decision: PermissionDecision }; // recorded after it was decided

export type Stopped = "done" | "cancelled" | "refused" | "limit" | "error";

export type TurnResult = {
  reply: string;
  stopped: Stopped;
  /** Set when `stopped` is "error": what went wrong, in words a person can read. */
  error?: string;
  events: TurnEvent[];
  ms_to_first_word: number | null;
  ms_total: number;
};

export type TurnHooks = {
  event?: (e: TurnEvent) => void;
  onPermission?: (request: PermissionRequest) => Promise<PermissionDecision>;
  signal?: AbortSignal;
};

export interface Engine {
  readonly name: string;
  /** One turn. `onPermission` is awaited for every permission request; with no handler every request is denied. A turn never throws: failures come back as `stopped: "error"`. */
  turn(input: TurnInput, on?: TurnHooks): Promise<TurnResult>;
  close(): Promise<void>;
}
