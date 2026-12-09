/** Memory as Mordant's brief renders it: three texts, already escaped and marked as evidence. Any may be empty. */
export type Memory = { standing: string; cued: string; recent: string };

/** Offered to the engine so it can ask memory for more. */
export type ToolServer = { name: string; command: string; args: string[]; env?: Record<string, string> };

export type TurnInput = {
  /** Which conversation this turn belongs to. An engine keeps its own history per thread, so what was said on one thread never reaches another. */
  thread: string;
  cwd: string;
  memory: Memory;
  event: string;
  tools?: ToolServer[];
};

/** Something the engine wants a yes for. */
export type Ask = { id: string; title: string; kind: string; detail: unknown };
export type Answer = "yes" | "no";

export type TurnEvent =
  | { type: "words"; text: string } // part of the reply
  | { type: "work"; title: string; status: string } // a tool call or step, for the timeline
  | { type: "ask"; ask: Ask; answer: Answer }; // recorded after it was answered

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
  ask?: (a: Ask) => Promise<Answer>;
  signal?: AbortSignal;
};

export interface Engine {
  readonly name: string;
  /** One turn. `ask` is awaited for every permission request; with no handler every ask is answered "no". A turn never throws: failures come back as `stopped: "error"`. */
  turn(input: TurnInput, on?: TurnHooks): Promise<TurnResult>;
  close(): Promise<void>;
}
