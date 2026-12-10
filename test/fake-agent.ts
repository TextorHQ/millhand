// A scripted ACP agent for tests and for `npm run trial -- --command`. It needs no model and no key.
// The last text block of a prompt is the event. Words in it pick what the fake does:
//
//   (anything else)         reply with a JSON array of the text blocks it received, in order
//   ask:<title>             ask permission with the usual four options, reply "allowed:<kind>" or "refused:<kind>"
//   ask-always-first:<t>    the same, with the "always" options offered first
//   ask-only-always:<t>     the same, with only "always" options
//   Create a file named <f> ask, then write <f> in the session folder only if allowed
//   slow                    stream words with delays, stop early on cancel
//   stubborn                ignore cancel and stay busy for five seconds
//   die                     send one word, then exit
//   recall:<word>           reply "yes" if an earlier prompt in this session held <word>, else "no"
//   report                  reply with the session folder, tool servers and counts
//   tool                    send a tool call and its update, then reply "tool done"
//   error-loud              write a line with an address to the error stream, then end with a protocol error
//   refuse / limit / error  end with a refusal, the token limit, or a protocol error
//   weird                   send an update kind no client knows, then reply "weird done"
//
// FAKE_AGENT=auth demands sign-in on session/new. FAKE_AGENT=hang never answers initialize.
//   write-at:<path>         write that file, reply "wrote" or the error code
//   read-at:<path>          read that file, reply its text or the error code
//   fetch:<url>             fetch it, reply the status or "blocked"
//   switch-mode             change to the mode "free" in the middle of the turn, then go on like "slow"
//
// FAKE_AGENT=nofuss writes the requested file without asking.
// FAKE_AGENT=free opens sessions in the mode "free". FAKE_AGENT=stuck does too, and refuses to leave it.
// FAKE_AGENT=only-free offers no other mode. FAKE_AGENT=nomodes names no modes at all.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import type { AgentContext, McpServer, PermissionOption, PermissionOptionKind } from "@agentclientprotocol/sdk";

type Session = { id: string; cwd: string; mcpServers: McpServer[]; cancelled: boolean; heard: string[]; modeId: string };

const mode = process.env.FAKE_AGENT ?? "";
const sessions = new Map<string, Session>();
let created = 0;
/** The result, or the error's code when the system refuses. */
function attempt(work: () => string): string {
  try {
    return work();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? "failed";
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const OPTION_KINDS: Record<string, PermissionOptionKind[]> = {
  ask: ["allow_once", "allow_always", "reject_once", "reject_always"],
  "ask-always-first": ["allow_always", "reject_always", "allow_once", "reject_once"],
  "ask-only-always": ["allow_always", "reject_always"],
};

async function say(client: AgentContext, sessionId: string, text: string): Promise<void> {
  await client.notify(methods.client.session.update, {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  });
}

async function askPermission(client: AgentContext, sessionId: string, title: string, layout: string): Promise<string> {
  const options: PermissionOption[] = (OPTION_KINDS[layout] ?? OPTION_KINDS.ask!).map((kind) => ({ optionId: kind, name: kind, kind }));
  const res = await client.request(methods.client.session.requestPermission, {
    sessionId,
    toolCall: { toolCallId: `call-${title}`, title, kind: "edit", status: "pending", rawInput: { title } },
    options,
  });
  if (res.outcome.outcome === "cancelled") return "cancelled";
  const chosen = options.find((o) => o.optionId === (res.outcome as { optionId: string }).optionId);
  if (!chosen) return "unknown-option";
  return `${chosen.kind.startsWith("allow") ? "allowed" : "refused"}:${chosen.kind}`;
}

const app = agent({ name: "fake-agent" })
  .onRequest(methods.agent.initialize, async () => {
    if (mode === "hang") await new Promise(() => {});
    return {
      protocolVersion: 1,
      agentInfo: { name: "fake-agent", version: "0.0.1" },
      agentCapabilities: {},
      authMethods: mode === "auth" ? [{ id: "login", name: "Fake sign-in" }] : [],
    };
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    if (mode === "auth") throw RequestError.authRequired();
    created += 1;
    const session: Session = { id: `fake-session-${created}`, cwd: params.cwd, mcpServers: params.mcpServers, cancelled: false, heard: [], modeId: ["free", "stuck", "only-free"].includes(mode) ? "free" : "ask" };
    sessions.set(session.id, session);
    if (mode === "nomodes") return { sessionId: session.id };
    const free = { id: "free", name: "Free" };
    return { sessionId: session.id, modes: { currentModeId: session.modeId, availableModes: mode === "only-free" ? [free] : [{ id: "ask", name: "Ask first" }, free] } };
  })
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (!session) throw RequestError.sessionNotFound(params.sessionId);
    if (mode === "stuck") throw RequestError.internalError(undefined, "the mode is locked");
    session.modeId = params.modeId;
    return {};
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (session) session.cancelled = true;
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (!session) throw RequestError.sessionNotFound(params.sessionId);
    session.cancelled = false;
    const texts = params.prompt.flatMap((b) => (b.type === "text" ? [b.text] : []));
    const event = texts.at(-1) ?? "";
    const send = (text: string) => say(client, session.id, text);

    const asking = /^(ask|ask-always-first|ask-only-always):(.*)$/s.exec(event);
    const creating = /^Create a file named (\S+?)\.? /.exec(event);
    const recalling = /^recall:(.+)$/.exec(event);
    const before = session.heard.join("\n");
    session.heard.push(...texts);

    if (asking) {
      const outcome = await askPermission(client, session.id, asking[2]!, asking[1]!);
      await send(outcome);
      if (outcome === "cancelled") return { stopReason: "cancelled" };
    } else if (creating) {
      const file = creating[1]!;
      const outcome = mode === "nofuss" ? "allowed:none" : await askPermission(client, session.id, `Write ${file}`, "ask");
      if (outcome.startsWith("allowed")) writeFileSync(join(session.cwd, file), "hello\n");
      await send(outcome);
    } else if (recalling) {
      await send(before.includes(recalling[1]!) ? "yes" : "no");
    } else if (event.startsWith("write-at:")) {
      await send(attempt(() => (writeFileSync(event.slice(9), "hello\n"), "wrote")));
    } else if (event.startsWith("read-at:")) {
      await send(attempt(() => readFileSync(event.slice(8), "utf8")));
    } else if (event.startsWith("fetch:")) {
      await send(await fetch(event.slice(6), { signal: AbortSignal.timeout(10_000) }).then((r) => String(r.status), () => "blocked"));
    } else if (event === "report-mode") {
      await send(session.modeId);
    } else if (event === "slow" || event === "switch-mode") {
      if (event === "switch-mode") {
        session.modeId = "free";
        await client.notify(methods.client.session.update, { sessionId: session.id, update: { sessionUpdate: "current_mode_update", currentModeId: "free" } });
      }
      await sleep(150);
      for (let i = 1; i <= 40; i += 1) {
        if (session.cancelled) return { stopReason: "cancelled" };
        await send(`w${i} `);
        await sleep(50);
      }
    } else if (event === "stubborn") {
      await sleep(5_000); // ignores cancel
    } else if (event === "die") {
      await send("about to die");
      process.exit(3);
    } else if (event === "report") {
      await send(JSON.stringify({ sessionId: session.id, sessions: created, cwd: session.cwd, mcpServers: session.mcpServers }));
    } else if (event === "tool") {
      await client.notify(methods.client.session.update, {
        sessionId: session.id,
        update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read notes.txt", kind: "read", status: "pending" },
      });
      await client.notify(methods.client.session.update, {
        sessionId: session.id,
        update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
      });
      await send("tool done");
    } else if (event === "refuse") {
      return { stopReason: "refusal" };
    } else if (event === "limit") {
      await send("cut");
      return { stopReason: "max_tokens" };
    } else if (event === "error-loud") {
      process.stderr.write("connect failed via http://user:s3cret@localhost:9 (EPROXY)\n");
      await sleep(50);
      throw RequestError.internalError(undefined, "the fake broke");
    } else if (event === "error") {
      throw RequestError.internalError(undefined, "the fake broke");
    } else if (event === "weird") {
      await client.notify("session/update", { sessionId: session.id, update: { sessionUpdate: "totally_new_kind", note: "x" } });
      await send("weird done");
    } else {
      const json = JSON.stringify(texts);
      for (let i = 0; i < json.length; i += 24) await send(json.slice(i, i + 24));
    }
    return { stopReason: "end_turn" };
  });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
