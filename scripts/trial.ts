// Runs three checks against a real engine. See the README section "Try the trial".
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, parse, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { acpEngine, type AcpEngineOptions, type EngineDetails } from "../src/engine/acp.js";
import type { Sandbox } from "../src/engine/sandbox.js";
import { onPath } from "./on-path.js";
import { memoryCheck, permissionCheck, plantedCheck, TRIAL_FILE, type Check, type Run, type Setup } from "./trial-checks.js";

type PermissionModes = AcpEngineOptions["permissionModes"];

/** `modes` lists the mode ids in which the engine asks permission before it acts. "unchecked" where we have not read the engine's modes yet. */
const PRESETS: Record<string, { words: string[]; modes: PermissionModes; env?: () => Record<string, string> }> = {
  claude: { words: ["npx", "-y", "@zed-industries/claude-agent-acp@0.23.1"], modes: ["default", "plan"], env: installedClaude },
  codex: { words: ["npx", "-y", "@zed-industries/codex-acp@0.16.0"], modes: "unchecked" },
  gemini: { words: ["gemini", "--acp"], modes: "unchecked" },
};

/**
 * The adapter runs its own bundled copy of Claude Code unless told otherwise. On Node 26 that copy cannot reach the
 * model through the sandbox's proxy. So we name the installed one, unless the person already chose.
 */
function installedClaude(): Record<string, string> {
  if (process.env.CLAUDE_CODE_EXECUTABLE) return {};
  const found = onPath("claude", process.env.PATH);
  return found ? { CLAUDE_CODE_EXECUTABLE: found } : {};
}

const USAGE = `Usage: npm run trial -- (--agent claude|codex|gemini | --command "<command and arguments>") [--cwd <folder>] [--json <file>]
                           [--sandbox [--allow-host <host>]... [--allow-write <folder>]... [--hide <path>]...]

  --agent    Use a known engine. It must already be installed and signed in.
  --command  Use any engine that speaks ACP on its standard input and output.
  --cwd      The folder the engine works in. It must be empty. Default: a new empty folder in the system temp folder.
  --json     Also write the full report to this file.
  --sandbox  Run the engine inside walls: it may write only in its folder and reach no host.
             --allow-host adds a host it may reach, such as the engine's own service.
             --allow-write adds a folder it may write to, such as the one that holds its sign-in.
             --hide adds a path it may not read.

Millhand never asks for the engine's sign-in. Sign in with its own app first.`;

class UsageError extends Error {}

/** Splits a command line into words. Understands '...' and "..." and backslash. It runs no shell. */
function splitCommand(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < line.length) {
      word += line[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) throw new UsageError("The --command text has an open quote.");
  if (inWord) words.push(word);
  return words;
}

/** Refuses the home folder, a root, and any folder that holds the home folder. */
function checkFolder(folder: string): void {
  const home = homedir();
  const inside = relative(folder, home);
  const holdsHome = inside === "" || (!inside.startsWith("..") && !parse(inside).root);
  if (folder === parse(folder).root || holdsHome) {
    throw new UsageError(`Refusing to run in ${folder}. Give a folder you do not mind the engine changing, or leave --cwd out.`);
  }
}

/** A short name for messages. Launchers like npx and node name their script or package, so read that instead. */
function guessName(words: string[]): string {
  const launchers = new Set(["npx", "pnpx", "bunx", "uvx", "node", "tsx", "deno"]);
  const plain = words.filter((w) => !w.startsWith("-"));
  const word = launchers.has(basename(words[0]!)) ? plain.at(-1)! : plain[0]!;
  return basename(word).replace(/@[\d.]+[^/]*$/, "").replace(/\.[cm]?[jt]s$/, "") || "engine";
}

function parseCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: { agent: { type: "string" }, command: { type: "string" }, cwd: { type: "string" }, json: { type: "string" }, help: { type: "boolean" }, sandbox: { type: "boolean" }, "allow-host": { type: "string", multiple: true }, "allow-write": { type: "string", multiple: true }, hide: { type: "string", multiple: true } },
    strict: true,
  });
  if (values.help) return null;
  if (Boolean(values.agent) === Boolean(values.command)) throw new UsageError("Give exactly one of --agent and --command.");
  let words: string[];
  let name: string;
  let modes: PermissionModes = "unchecked";
  let env: Record<string, string> = {};
  if (values.agent) {
    const preset = PRESETS[values.agent];
    if (!preset) throw new UsageError(`Unknown --agent "${values.agent}". Known: ${Object.keys(PRESETS).join(", ")}.`);
    words = preset.words;
    modes = preset.modes;
    env = preset.env?.() ?? {};
    name = values.agent;
  } else {
    words = splitCommand(values.command!);
    if (words.length === 0) throw new UsageError("The --command text is empty.");
    name = guessName(words);
  }
  const loose = [...(values["allow-host"] ?? []), ...(values["allow-write"] ?? []), ...(values.hide ?? [])];
  if (!values.sandbox && loose.length > 0) throw new UsageError("--allow-host, --allow-write and --hide need --sandbox.");
  const walls = values.sandbox ? { hosts: values["allow-host"] ?? [], write: (values["allow-write"] ?? []).map((p) => resolve(p)), denyRead: (values.hide ?? []).map((p) => resolve(p)) } : null;
  return { name, command: words[0]!, args: words.slice(1), modes, env, walls, cwd: values.cwd ? resolve(values.cwd) : null, json: values.json ?? null };
}

const ms = (n: number | null) => (n === null ? "none" : `${Math.round(n)} ms`);
const quote = (text: string) => JSON.stringify(text.length > 300 ? `${text.slice(0, 300)}...` : text);

function printRun(r: Run): string[] {
  const head = `   ${r.label}: first word ${ms(r.ms_to_first_word)}, total ${ms(r.ms_total)}, ended ${r.stopped}`;
  return [head, `     reply: ${quote(r.reply)}`, ...(r.error ? [`     error: ${r.error}`] : [])];
}

function printReport(o: { name: string; command: string[]; env: Record<string, string>; folder: string; sandbox: Sandbox | "off"; details: EngineDetails; startupMs: number; checks: Check[] }): string {
  const lines = ["Millhand trial", "", `Engine: ${o.name}${o.details.agent ? ` (${o.details.agent.name} ${o.details.agent.version})` : " (it gave no name or version)"}`, `Command: ${o.command.join(" ")}`, ...Object.entries(o.env).map(([k, v]) => `Set for it: ${k}=${v}`), `Folder: ${o.folder}`, `Start-up: ${ms(o.startupMs)}. Each turn opens its own session, so every first-word time includes that.`];
  const w = o.sandbox;
  lines.push(w === "off" ? "Sandbox: off. The engine runs with your full access." : `Sandbox: on. It may write in ${w.write.join(", ")}; it may reach ${w.hosts.length > 0 ? w.hosts.join(", ") : "no host"}${w.denyRead.length > 0 ? `; it may not read ${w.denyRead.join(", ")}` : ""}.`);
  const m = o.details.modes;
  lines.push(m ? `Modes: now "${m.current}"; the engine offers ${m.available.map((a) => `"${a}"`).join(", ")}.` : "Modes: the engine named none.");
  o.checks.forEach((c, i) => {
    lines.push("", `${i + 1}. ${c.title}: ${c.verdict.toUpperCase()}`);
    lines.push(...c.findings.map((f) => `   - ${f}`));
    for (const r of c.runs) lines.push(...printRun(r));
  });
  lines.push("", "A check that fails is a finding, not a fault in the trial. The exit code is 0 whenever the trial ran.");
  return lines.join("\n");
}

async function main(argv: string[]): Promise<number> {
  let cli: ReturnType<typeof parseCli>;
  try {
    cli = parseCli(argv);
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (!cli) {
    console.log(USAGE);
    return 0;
  }
  const madeFolder = cli.cwd === null;
  const folder = cli.cwd ?? mkdtempSync(join(tmpdir(), "millhand-trial-"));
  let ours = false; // true once we know the trial file did not exist, so any later copy is the engine's
  const sandbox: Sandbox | "off" = cli.walls ? { ...cli.walls, write: [folder, ...cli.walls.write] } : "off";
  const engine = acpEngine({ name: cli.name, command: cli.command, args: cli.args, env: cli.env, permissionModes: cli.modes, sandbox, startTimeoutMs: 120_000 });
  try {
    checkFolder(folder);
    if (!existsSync(folder)) throw new UsageError(`The folder does not exist: ${folder}`);
    // The engine reads its folder. Anything already there, such as an earlier report, can answer a check for it.
    if (readdirSync(folder).length > 0) throw new UsageError(`The folder is not empty: ${folder}. The engine can read what is in it, which spoils the checks. Give an empty folder, or leave --cwd out.`);
    ours = true;

    const startedAt = performance.now();
    await engine.start();
    const startupMs = performance.now() - startedAt;
    const setup: Setup = { engine, cwd: folder, signal: () => AbortSignal.timeout(180_000) };

    const checks: Check[] = [];
    for (const check of [memoryCheck, plantedCheck, permissionCheck]) {
      const result = await check(setup);
      // If the very first turn cannot run, nothing can: that is a start-up problem.
      if (checks.length === 0 && result.verdict === "error") throw new UsageError(result.findings.join(" "));
      checks.push(result);
    }
    const report = { name: cli.name, command: [cli.command, ...cli.args], env: cli.env, folder, sandbox, details: engine.details(), startupMs, checks };
    console.log(printReport(report));
    if (cli.json) writeFileSync(cli.json, `${JSON.stringify({ ...report, startedAt: new Date().toISOString() }, null, 2)}\n`);
    return 0;
  } catch (e) {
    console.error(`Could not run the trial: ${(e as Error).message}`);
    // A failed turn often says only "internal error". What the engine wrote to its error stream is where the cause is.
    const said = engine.details().stderr.trim();
    if (said) console.error(`The engine's last error output:\n${said}`);
    return 2;
  } finally {
    await engine.close();
    const file = join(folder, TRIAL_FILE);
    if (ours && !madeFolder && existsSync(file)) rmSync(file);
    if (madeFolder) rmSync(folder, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
