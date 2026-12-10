// Runs a command inside an operating-system sandbox: Seatbelt on macOS, bubblewrap on Linux.
// The whole engine process goes inside, so its file tools, its shell and the tool servers it starts are all held, not only its shell.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export type Sandbox = {
  /**
   * Folders the engine may write to. Absolute paths.
   * The sandbox runtime adds a few of its own: the temp folder we give it, and `~/.npm/_logs` and `~/.claude/debug` in the person's home.
   * So "nowhere else" is not quite true yet; see the README.
   */
  write: string[];
  /** Paths the engine may not read, such as keys and another agent's folder. It can read everything else. Absolute paths. */
  denyRead: string[];
  /** Hosts the engine may reach, such as "api.anthropic.com" or "*.npmjs.org". It can reach no other. */
  hosts: string[];
};

export type Sandboxed = { command: string; args: string[]; env: Record<string, string>; cleanup: () => void };

const require = createRequire(import.meta.url);

/**
 * The command that runs `command` inside `sandbox`, and the variables to add to its environment.
 * The process gets a temp folder of its own, so two engines never share one. Call `cleanup` once the process has exited.
 */
export function sandboxed(command: string, args: string[], sandbox: Sandbox): Sandboxed {
  for (const path of [...sandbox.write, ...sandbox.denyRead]) {
    if (!isAbsolute(path)) throw new Error(`A sandbox path must be absolute: ${path}`);
  }
  const runtime = dirname(require.resolve("@anthropic-ai/sandbox-runtime/package.json"));
  const dir = mkdtempSync(join(tmpdir(), "millhand-sandbox-"));
  const settings = join(dir, "settings.json");
  const temp = join(dir, "tmp");
  mkdirSync(temp);
  writeFileSync(
    settings,
    JSON.stringify({
      network: { allowedDomains: sandbox.hosts, deniedDomains: [] },
      filesystem: { denyRead: sandbox.denyRead, allowWrite: [...sandbox.write, temp], denyWrite: [] },
    }),
    { mode: 0o600 },
  );
  return {
    command: process.execPath,
    args: [join(runtime, "dist", "cli.js"), "--settings", settings, "--", command, ...args],
    env: { CLAUDE_CODE_TMPDIR: temp },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
