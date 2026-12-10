import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { ClientConnection } from "@agentclientprotocol/sdk";
import { toMcpServer, toStopped } from "./acp-map.js";
import type { Engine, TurnHooks, TurnInput, TurnResult } from "./engine.js";
import { buildPrompt } from "./prompt.js";
import { sandboxed, type Sandbox } from "./sandbox.js";
import { TurnRun } from "./turn-run.js";

export type AcpEngineOptions = {
  /** Shown in messages and reports. */
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /**
   * The ids of the engine's modes in which it asks permission before it acts, best first.
   * A session in any other mode is moved to the first of these the engine offers, or the turn fails.
   * "unchecked" is for an engine that has no modes: nothing is checked, so only its own permission requests protect the person.
   */
  permissionModes: readonly string[] | "unchecked";
  /**
   * The walls around the engine process: where it may write, what it may not read, which hosts it may reach.
   * "off" runs it with the person's full access, so only its permission requests protect them. Say so wherever a person can see it.
   */
  sandbox: Sandbox | "off";
  /** How long to wait for the process to answer `initialize`, and for a session to open. Default 60 000. */
  startTimeoutMs?: number;
  /** After a cancel, how long to wait for the engine to stop before closing it. Default 5 000. */
  cancelGraceMs?: number;
};

export type EngineDetails = {
  /** From `initialize`, when the engine gives it. */
  agent: { name: string; version: string } | null;
  /** From the latest `session/new`, when the engine gives it. How the engine decides what needs a yes. */
  modes: { current: string; available: string[] } | null;
  /** The last of what the engine wrote to its error stream, with sign-in details in addresses masked. For finding out why a turn failed. */
  stderr: string;
};

export interface AcpEngine extends Engine {
  /** Starts the process and runs `initialize`. Safe to call again. Throws when it cannot start. */
  start(): Promise<EngineDetails>;
  details(): EngineDetails;
}

/** The engine cannot go on (`fatal`) or the turn failed but the engine is fine (not `fatal`). */
class EngineError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
  ) {
    super(message);
  }
}

type Exit = { kind: "exit"; code: number | null; signal: string | null } | { kind: "spawn-error"; error: Error };

type Live = {
  child: ChildProcessWithoutNullStreams;
  conn: ClientConnection;
  exited: Promise<Exit>;
  stderr: () => string;
  agent: EngineDetails["agent"];
};

type Mode = { id: string; name: string };
type Session = { id: string; key: string; modes: { current: string; available: Mode[] } | null };

type State =
  | { kind: "idle" }
  | { kind: "starting"; live: Promise<Live> }
  | { kind: "ready"; live: Live; session: Session | null }
  | { kind: "turn"; live: Live; session: Session | null; run: TurnRun; breach: (reason: string) => void }
  | { kind: "closed" }
  | { kind: "failed"; reason: string };

const AUTH_REQUIRED = -32000;

/** Hides the name and password in any address, such as the sandbox proxy's, before a person or a report sees it. */
export function maskAddresses(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@");
}

function nameOf(modes: { current: string; available: Mode[] }): string {
  return modes.available.find((m) => m.id === modes.current)?.name ?? modes.current;
}

export function acpEngine(options: AcpEngineOptions): AcpEngine {
  return new AcpEngineImpl(options);
}

class AcpEngineImpl implements AcpEngine {
  readonly name: string;
  private state: State = { kind: "idle" };
  private lastSession: Session | null = null;
  private lastAgent: EngineDetails["agent"] = null;
  private lastStderr: () => string = () => "";
  /** One engine session per thread, folder and tool set. They live as long as the process. */
  private readonly sessions = new Map<string, Session>();
  private readonly startTimeoutMs: number;
  private readonly cancelGraceMs: number;

  constructor(private readonly options: AcpEngineOptions) {
    this.name = options.name;
    this.startTimeoutMs = options.startTimeoutMs ?? 60_000;
    this.cancelGraceMs = options.cancelGraceMs ?? 5_000;
  }

  details(): EngineDetails {
    const modes = this.lastSession?.modes;
    return { agent: this.lastAgent, modes: modes ? { current: modes.current, available: modes.available.map((m) => m.name) } : null, stderr: maskAddresses(this.lastStderr()) };
  }

  async start(): Promise<EngineDetails> {
    const s = this.state;
    switch (s.kind) {
      case "ready":
      case "turn":
        return this.details();
      case "starting":
        await s.live;
        return this.details();
      case "closed":
        throw new EngineError("The engine is closed.", true);
      case "failed":
        throw new EngineError(s.reason, true);
      case "idle": {
        const launching = this.launch();
        const mine: State = { kind: "starting", live: launching };
        this.state = mine;
        try {
          const live = await launching;
          if (this.state !== mine) {
            await terminate(live);
            throw new EngineError("The engine was closed while it started.", true);
          }
          this.lastAgent = live.agent;
          this.state = { kind: "ready", live, session: null };
          return this.details();
        } catch (e) {
          if (this.state === mine) this.state = { kind: "failed", reason: explain(e, this.name).message };
          throw e instanceof EngineError ? e : new EngineError(explain(e, this.name).message, true);
        }
      }
    }
  }

  async turn(input: TurnInput, on: TurnHooks = {}): Promise<TurnResult> {
    const startedAt = performance.now();
    const run = new TurnRun(startedAt, on);
    if (on.signal?.aborted) return run.result("cancelled");

    const s0 = this.state;
    if (s0.kind === "turn" || s0.kind === "starting") return run.result("error", "A turn is already running on this engine.");
    if (s0.kind === "closed") return run.result("error", "The engine is closed.");
    if (s0.kind === "failed") return run.result("error", s0.reason);
    if (s0.kind === "idle") {
      try {
        await this.start();
      } catch (e) {
        return run.result(on.signal?.aborted ? "cancelled" : "error", explain(e, this.name).message);
      }
    }

    // The check and the move to "turn" happen with no await between them, so two turns cannot both pass.
    const s = this.state;
    if (s.kind !== "ready") return run.result("error", s.kind === "turn" ? "A turn is already running on this engine." : "The engine is not ready.");
    const { live } = s;
    // Set when the engine leaves the modes we allow in the middle of a turn. The turn is stopped and reported as an error.
    let breached: string | null = null;
    const breach = (reason: string) => {
      breached ??= reason;
      cancel();
    };
    // Set when the turn ran out of the time it was given. The turn is stopped and reported as "limit".
    let outOfTime = false;
    const limitTimer =
      input.limitMs === undefined
        ? undefined
        : setTimeout(() => {
            outOfTime = true;
            cancel();
          }, input.limitMs);
    /** What a stop we caused ourselves is reported as, or null when the engine or the caller ended the turn. */
    const ownStop = (): TurnResult | null => (breached ? run.result("error", breached) : outOfTime ? run.result("limit") : null);
    this.state = { kind: "turn", live, session: s.session, run, breach };

    let graceTimer: NodeJS.Timeout | undefined;
    let graceOver!: () => void;
    const graceExpired = new Promise<{ tag: "grace" }>((resolve) => (graceOver = () => resolve({ tag: "grace" })));
    const cancel = () => {
      if (run.cancelling) return;
      run.cancelPermissions();
      if (run.sessionId) void live.conn.agent.notify(methods.agent.session.cancel, { sessionId: run.sessionId }).catch(() => {});
      graceTimer = setTimeout(graceOver, this.cancelGraceMs);
    };
    on.signal?.addEventListener("abort", cancel, { once: true });
    if (on.signal?.aborted) cancel(); // it fired while the engine was starting

    try {
      const session = await this.openSession(live, s.session, input);
      run.sessionId = session.id;
      this.state = { kind: "turn", live, session, run, breach };
      await this.holdMode(live, session);
      if (run.cancelling) {
        this.backToReady(live, session);
        return ownStop() ?? run.result("cancelled");
      }

      const prompt = live.conn.agent
        .request(methods.agent.session.prompt, { sessionId: session.id, prompt: buildPrompt(input.priming, input.event, input.limitMs) })
        .then((r) => ({ tag: "response" as const, stop: toStopped(r.stopReason) }));
      const outcome = await this.guard(live, Promise.race([prompt, graceExpired]));

      if (outcome.tag === "grace") {
        await this.fail(live, "The engine did not stop when asked, so I closed it.");
        return ownStop() ?? run.result("cancelled");
      }
      this.backToReady(live, session);
      return ownStop() ?? run.result(outcome.stop);
    } catch (e) {
      if (this.isClosed()) return run.result("cancelled");
      const { message, fatal } = explain(e, this.name);
      if (fatal) await this.fail(live, message);
      else this.backToReady(live, this.sessionOf(this.state));
      const own = ownStop();
      if (own) return own;
      // After a cancel, an error from the engine is how some engines say "stopped".
      return run.cancelling && !fatal ? run.result("cancelled") : run.result("error", message);
    } finally {
      clearTimeout(graceTimer);
      clearTimeout(limitTimer);
      on.signal?.removeEventListener("abort", cancel);
      // Stray permission requests and updates from a turn that is over must find no turn.
      run.cancelPermissions();
    }
  }

  async close(): Promise<void> {
    const prev = this.state;
    if (prev.kind === "closed") return;
    this.state = { kind: "closed" };
    if (prev.kind === "turn") prev.run.cancelPermissions();
    const live = prev.kind === "starting" ? await prev.live.catch(() => null) : "live" in prev ? prev.live : null;
    if (live) await terminate(live);
  }

  /** A method, so TypeScript does not keep an earlier narrowing of `state` across awaits. */
  private isClosed(): boolean {
    return this.state.kind === "closed";
  }

  private sessionOf(s: State): Session | null {
    return s.kind === "turn" || s.kind === "ready" ? s.session : null;
  }

  private backToReady(live: Live, session: Session | null): void {
    if (this.state.kind === "turn") this.state = { kind: "ready", live, session };
  }

  private async fail(live: Live, reason: string): Promise<void> {
    if (this.state.kind !== "closed") this.state = { kind: "failed", reason };
    await terminate(live);
  }

  /** Waits for `work`, but gives up the moment the process exits or a protocol error ends it. */
  private guard<T>(live: Live, work: Promise<T>, timeout?: { ms: number; message: string }): Promise<T> {
    return guarded(work, live.exited, (x) => describeExit(x, this.options, live.stderr()), timeout);
  }

  private async openSession(live: Live, current: Session | null, input: TurnInput): Promise<Session> {
    const key = JSON.stringify([input.thread, input.cwd, input.tools ?? []]);
    const known = current?.key === key ? current : this.sessions.get(key);
    if (known) {
      this.lastSession = known;
      return known;
    }
    if (!isAbsolute(input.cwd)) throw new EngineError(`The folder must be an absolute path: ${input.cwd}`, false);
    const res = await this.guard(
      live,
      live.conn.agent.request(methods.agent.session.new, { cwd: input.cwd, mcpServers: (input.tools ?? []).map(toMcpServer) }),
      { ms: this.startTimeoutMs, message: `The engine did not open a session within ${this.startTimeoutMs / 1000} seconds.` },
    );
    const session: Session = {
      id: res.sessionId,
      key,
      modes: res.modes ? { current: res.modes.currentModeId, available: res.modes.availableModes.map((m) => ({ id: m.id, name: m.name })) } : null,
    };
    this.sessions.set(key, session);
    this.lastSession = session;
    return session;
  }

  private allows(modeId: string): boolean {
    return this.options.permissionModes === "unchecked" || this.options.permissionModes.includes(modeId);
  }

  /** Before every prompt: the session must be in a mode that asks permission. Moves it there, or throws. */
  private async holdMode(live: Live, session: Session): Promise<void> {
    const allowed = this.options.permissionModes;
    if (allowed === "unchecked") return;
    const modes = session.modes;
    if (!modes) throw new EngineError(`${this.name} did not say which mode it is in, so I cannot tell whether it asks permission before it acts.`, false);
    if (allowed.includes(modes.current)) return;
    const from = nameOf(modes);
    const target = allowed.find((id) => modes.available.some((m) => m.id === id));
    if (target === undefined) throw new EngineError(`${this.name} is in the mode "${from}" and offers none that asks permission before it acts.`, false);
    try {
      await this.guard(live, live.conn.agent.request(methods.agent.session.setMode, { sessionId: session.id, modeId: target }), {
        ms: this.startTimeoutMs,
        message: `${this.name} did not change its mode within ${this.startTimeoutMs / 1000} seconds.`,
      });
    } catch (e) {
      const { message, fatal } = explain(e, this.name);
      throw new EngineError(`${this.name} is in the mode "${from}", which acts without permission, and would not leave it. ${message}`, fatal);
    }
    modes.current = target;
  }

  /** The engine says a session changed mode. Remember it; if a turn is running there and the mode acts without permission, stop the turn. */
  private modeChanged(sessionId: string, modeId: string): void {
    const session = [...this.sessions.values()].find((x) => x.id === sessionId);
    if (!session?.modes) return;
    session.modes.current = modeId;
    const s = this.state;
    if (s.kind === "turn" && s.run.sessionId === sessionId && !this.allows(modeId)) {
      s.breach(`${this.name} changed to the mode "${nameOf(session.modes)}", which acts without permission, so I stopped the turn.`);
    }
  }

  private async launch(): Promise<Live> {
    const { env, sandbox } = this.options;
    const wrapped = sandbox === "off" ? null : sandboxed(this.options.command, this.options.args, sandbox);
    const { command, args } = wrapped ?? this.options;
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env, ...wrapped?.env } });

    let stderrTail = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000);
    });
    // A dead process makes writes fail. The exit is reported through `exited`, so ignore these.
    child.stdin.on("error", () => {});
    const exited = new Promise<Exit>((resolve) => {
      child.once("error", (error) => resolve({ kind: "spawn-error", error }));
      child.once("close", (code, signal) => resolve({ kind: "exit", code, signal }));
    });
    void exited.then(() => wrapped?.cleanup());

    const conn = client({ name: "millhand" })
      .onRequest(methods.client.session.requestPermission, async ({ params }) => {
        const s = this.state;
        if (s.kind !== "turn" || s.run.sessionId !== params.sessionId) return { outcome: { outcome: "cancelled" } };
        return s.run.permission(params);
      })
      .onNotification(methods.client.session.update, ({ params }) => {
        const s = this.state;
        if (params.update.sessionUpdate === "current_mode_update") this.modeChanged(params.sessionId, params.update.currentModeId);
        if (s.kind === "turn" && s.run.sessionId === params.sessionId) s.run.record(params.update);
      })
      .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));

    const live: Live = { child, conn, exited, stderr: () => stderrTail, agent: null };
    this.lastStderr = live.stderr;
    try {
      const init = await this.guard(
        live,
        conn.agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          // No file-system or terminal capabilities: the engine uses its own tools. Whether it asks before using one depends on its mode.
          clientCapabilities: {},
          clientInfo: { name: "millhand", version: "0.0.0" },
        }),
        { ms: this.startTimeoutMs, message: `The engine did not answer within ${this.startTimeoutMs / 1000} seconds.` },
      );
      if (init.protocolVersion !== PROTOCOL_VERSION) {
        throw new EngineError(`The engine speaks protocol version ${init.protocolVersion}. Millhand speaks ${PROTOCOL_VERSION}.`, true);
      }
      live.agent = init.agentInfo ? { name: init.agentInfo.name, version: init.agentInfo.version } : null;
      return live;
    } catch (e) {
      await terminate(live);
      throw e;
    }
  }
}

/** Turns anything thrown while talking to the engine into a message and a verdict on whether the engine is still usable. */
function explain(e: unknown, name: string): { message: string; fatal: boolean } {
  if (e instanceof EngineError) return { message: e.message, fatal: e.fatal };
  const code = typeof e === "object" && e !== null && "code" in e && typeof e.code === "number" ? e.code : null;
  const text = e instanceof Error ? e.message : String(e);
  if (code === AUTH_REQUIRED) {
    return { message: `${name} needs you to sign in first. Sign in to it in its own app, then try again. Millhand never handles that sign-in.`, fatal: true };
  }
  if (code !== null) return { message: `The engine returned an error (${code}): ${text}`, fatal: false };
  return { message: `The connection to the engine failed: ${text}`, fatal: true };
}

function describeExit(x: Exit, o: AcpEngineOptions, stderr: string): string {
  const shown = [o.command, ...o.args].join(" ");
  if (x.kind === "spawn-error") {
    const code = (x.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return `Could not start "${shown}": the command was not found. Install it, or give a different command.`;
    return `Could not start "${shown}": ${x.error.message}`;
  }
  const how = x.signal ? `was stopped by ${x.signal}` : `exited with code ${x.code}`;
  const tail = stderr.trim().split("\n").slice(-5).join("\n");
  return `The engine ${how}.${tail ? ` Its last output:\n${tail}` : ""}`;
}

function guarded<T>(work: Promise<T>, exited: Promise<Exit>, describe: (x: Exit) => string, timeout?: { ms: number; message: string }): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const stop = new Promise<never>((_, reject) => {
    void exited.then((x) => reject(new EngineError(describe(x), true)));
    if (timeout) timer = setTimeout(() => reject(new EngineError(timeout.message, true)), timeout.ms);
  });
  // A failed request often shows first as a closed connection. Look for the exit before blaming the protocol.
  const checked = work.catch(async (e: unknown) => {
    const x = await Promise.race([exited, new Promise<null>((r) => setTimeout(r, 250, null).unref())]);
    throw x ? new EngineError(describe(x), true) : e;
  });
  return Promise.race([checked, stop]).finally(() => clearTimeout(timer));
}

async function terminate(live: Live): Promise<void> {
  live.conn.close();
  live.child.stdin.end();
  const timer = setTimeout(() => live.child.kill("SIGKILL"), 2_000);
  live.child.kill("SIGTERM");
  try {
    await live.exited;
  } finally {
    clearTimeout(timer);
  }
}
