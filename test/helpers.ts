import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import { acpEngine, type AcpEngine, type AcpEngineOptions } from "../src/engine/acp.js";
import type { TurnInput } from "../src/engine/engine.js";

export const EMPTY_PRIMING = { standing: "", cued: "", recent: "" };

/** The command that runs the fake agent. It also works as the trial's `--command`. */
export const FAKE_AGENT_COMMAND = {
  command: process.execPath,
  args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./fake-agent.ts", import.meta.url))],
};

const toClose: AcpEngine[] = [];
const toRemove: string[] = [];

afterEach(async () => {
  await Promise.all(toClose.splice(0).map((e) => e.close()));
  for (const dir of toRemove.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake-agent engine that the test closes for you. */
export function fakeEngine(extra: Partial<AcpEngineOptions> = {}): AcpEngine {
  const engine = acpEngine({ name: "fake", ...FAKE_AGENT_COMMAND, permissionModes: ["ask"], sandbox: "off", startTimeoutMs: 15_000, ...extra });
  toClose.push(engine);
  return engine;
}

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "millhand-test-"));
  toRemove.push(dir);
  return dir;
}

export function input(event: string, overrides: Partial<TurnInput> = {}): TurnInput {
  return { thread: "t", cwd: tempDir(), priming: EMPTY_PRIMING, event, ...overrides };
}
