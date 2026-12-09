// Pure translation between ACP's shapes and the engine seam's.
import type { McpServer, PermissionOption, RequestPermissionRequest, SessionUpdate, StopReason } from "@agentclientprotocol/sdk";
import type { PermissionDecision, PermissionRequest, Stopped, ToolServer, TurnEvent } from "./engine.js";

export function toStopped(reason: StopReason): Stopped {
  switch (reason) {
    case "end_turn":
      return "done";
    case "cancelled":
      return "cancelled";
    case "refusal":
      return "refused";
    case "max_tokens":
    case "max_turn_requests":
      return "limit";
  }
}

/**
 * The option id that carries out `decision`, or null when the engine offers none that does.
 * Only one-time options count: an "always" option would grant or deny more than this one request.
 */
export function chooseOption(options: PermissionOption[], decision: PermissionDecision): string | null {
  const wanted = decision === "allow" ? "allow_once" : "reject_once";
  return options.find((o) => o.kind === wanted)?.optionId ?? null;
}

export function toPermissionRequest(req: RequestPermissionRequest): PermissionRequest {
  const call = req.toolCall;
  return {
    id: call.toolCallId,
    title: call.title ?? "",
    kind: call.kind ?? "other",
    detail: {
      rawInput: call.rawInput,
      locations: call.locations ?? [],
      options: req.options.map((o) => ({ name: o.name, kind: o.kind })),
    },
  };
}

export function toMcpServer(tool: ToolServer): McpServer {
  return {
    name: tool.name,
    command: tool.command,
    args: tool.args,
    env: Object.entries(tool.env ?? {}).map(([name, value]) => ({ name, value })),
  };
}

/** The timeline event for a session update, or null for updates the timeline does not show. `titles` remembers each tool call's title, since updates may omit it. */
export function toTurnEvent(update: SessionUpdate, titles: Map<string, string>): TurnEvent | null {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return update.content.type === "text" && update.content.text !== "" ? { type: "text", text: update.content.text } : null;
    case "tool_call":
      titles.set(update.toolCallId, update.title);
      return { type: "tool_call", title: update.title, status: update.status ?? "pending" };
    case "tool_call_update": {
      if (update.title) titles.set(update.toolCallId, update.title);
      if (!update.status) return null;
      return { type: "tool_call", title: titles.get(update.toolCallId) ?? "", status: update.status };
    }
    default:
      return null;
  }
}
