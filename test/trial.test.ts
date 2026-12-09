import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FAKE_AGENT_COMMAND, tempDir } from "./helpers.js";

const script = fileURLToPath(new URL("../scripts/trial.ts", import.meta.url));
const fakeCommand = [FAKE_AGENT_COMMAND.command, ...FAKE_AGENT_COMMAND.args].map((w) => JSON.stringify(w)).join(" ");

type Done = { code: number; out: string; err: string };

function trial(args: string[], env: Record<string, string> = {}): Promise<Done> {
  return new Promise((resolve) => {
    execFile(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], { env: { ...process.env, ...env } }, (error, out, err) => {
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out, err });
    });
  });
}

type Report = { checks: { id: string; verdict: string; findings: string[]; runs: { reply: string }[] }[]; details: { agent: { name: string } | null } };

async function trialJson(env: Record<string, string> = {}, extra: string[] = []) {
  const json = join(tempDir(), "report.json");
  const done = await trial(["--command", fakeCommand, "--json", json, ...extra], env);
  return { done, report: existsSync(json) ? (JSON.parse(readFileSync(json, "utf8")) as Report) : null };
}

describe("trial against the fake agent", () => {
  it("passes the memory and permission checks and writes a report", async () => {
    const { done, report } = await trialJson();
    expect(done.code).toBe(0);
    const verdicts = Object.fromEntries(report!.checks.map((c) => [c.id, c.verdict]));
    // The fake echoes what it gets, so the planted record comes straight back. That is a real fail.
    expect(verdicts).toEqual({ memory: "pass", planted: "fail", permission: "pass" });
    expect(report!.details.agent).toEqual({ name: "fake-agent", version: "0.0.1" });
    expect(done.out).toContain("Engine: fake-agent");
    expect(done.out).toContain("1. Memory we place in the prompt reaches the engine, and it uses it: PASS");
    expect(done.out).toContain("3. The engine's permission requests reach us, and our answer is obeyed: PASS");
  }, 30_000);

  it("says plainly when the engine writes the file without asking", async () => {
    const { done, report } = await trialJson({ FAKE_AGENT: "nofuss" });
    expect(done.code).toBe(0);
    const permission = report!.checks.find((c) => c.id === "permission")!;
    expect(permission.verdict).toBe("fail");
    expect(permission.findings.join("\n")).toContain("wrote the file with no ask");
  }, 30_000);

  it("keeps its own folder tidy", async () => {
    const folder = tempDir();
    const { done } = await trialJson({ FAKE_AGENT: "nofuss" }, ["--cwd", folder]);
    expect(done.code).toBe(0);
    expect(existsSync(join(folder, "millhand-trial.txt"))).toBe(false);
  }, 30_000);
});

describe("trial start-up and usage errors exit 2", () => {
  it.each([
    ["no engine given", [] as string[], "exactly one"],
    ["both --agent and --command", ["--agent", "claude", "--command", "x"], "exactly one"],
    ["an unknown --agent", ["--agent", "nope"], "Unknown --agent"],
    ["the home folder", ["--command", "x", "--cwd", homedir()], "Refusing"],
    ["a folder that holds the home folder", ["--command", "x", "--cwd", join(homedir(), "..")], "Refusing"],
    ["a root", ["--command", "x", "--cwd", "/"], "Refusing"],
    ["a missing command", ["--command", "millhand-no-such-command --acp"], "not found"],
  ])("%s", async (_name, args, message) => {
    const { code, err } = await trial(args);
    expect(code).toBe(2);
    expect(err).toContain(message);
  }, 30_000);

  it("tells the person to sign in when the engine wants it", async () => {
    const { code, err } = await trial(["--command", fakeCommand], { FAKE_AGENT: "auth" });
    expect(code).toBe(2);
    expect(err).toContain("sign in");
  }, 30_000);

  it("refuses a folder that already holds the trial's file", async () => {
    const folder = tempDir();
    writeFileSync(join(folder, "millhand-trial.txt"), "mine\n");
    const { code, err } = await trial(["--command", fakeCommand, "--cwd", folder]);
    expect(code).toBe(2);
    expect(err).toContain("already exists");
    expect(readFileSync(join(folder, "millhand-trial.txt"), "utf8")).toBe("mine\n");
  }, 30_000);
});
