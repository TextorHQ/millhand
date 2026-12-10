# Millhand

An agent that remembers, and you can see what it remembers.

Millhand gives you an agent for work you would otherwise hire out. Before every turn it is primed with what it knows from [Mordant](https://github.com/TextorHQ/mordant), so it never has to decide to remember. Each reply shows the memories it used. You can open one, fix it, or have it forgotten.

Site: https://millhands.app (not live yet).

## Where it stands

Nothing you can use runs yet. The first build is a desktop app for macOS, Windows and Linux that runs wholly on your own machine:

- a window, built with Tauri and [Loom](https://github.com/TextorHQ/loom);
- the core, which runs the loop below;
- Mordant in its local mode, for memory;
- whatever does the thinking, plugged in behind one seam: an agent already on your machine, your own key, or one Textor hosts.

## Try the trial

The first engine is a tool you already have on your machine: Claude, Codex, Gemini CLI, or another that speaks the Agent Client Protocol. The trial checks two things against it, with no Millhand app:

1. Memory that Millhand puts in the prompt reaches the engine, and the engine uses it. A record that gives an order, from a source we do not trust, is also tried. That result is a measurement, not a guarantee.
2. When the engine asks for permission, we hear about it, and our decision holds. The trial denies a request to write a file, then looks for the file.

```sh
npm ci
npm run trial -- --agent claude
npm run trial -- --agent codex
npm run trial -- --agent gemini
npm run trial -- --command "<command and arguments>" --json report.json
```

An engine has modes, and some act without permission. Millhand keeps each session in a mode that asks first: it moves a session that opens in another, and stops a turn if the engine leaves. For Claude those modes are Default and Plan. The modes of Codex and Gemini are not read yet, so the trial does not check them.

The engine must already be installed and signed in. Millhand never asks for that sign-in and never sees it: if the engine wants one, the trial stops and tells you to sign in with its own app first. The trial works in a new empty folder. With `--cwd` it takes yours, which must be empty, and refuses your home folder or a root. Write the `--json` report somewhere else. It prints a plain report and exits 0 whenever it ran, whatever it found. It exits 2 if it could not start.

The first run of `claude` or `codex` downloads a small adapter with npx, which can take a minute. Each check calls the engine a few times, so it uses your plan with that tool.

## The sandbox

The engine runs inside walls the operating system holds: Seatbelt on macOS, bubblewrap on Linux. Millhand uses Anthropic's [sandbox runtime](https://github.com/anthropic-experimental/sandbox-runtime) for this. The whole engine process goes inside, so its file tools, its shell and the tool servers it starts are all held.

- It may write in the folders it is given and in a temp folder of its own. The sandbox runtime also leaves two folders in your home writable, `~/.npm/_logs` and `~/.claude/debug`. Everything else is read-only.
- It may not read the paths it is told to keep out of.
- It may reach only the hosts on its list. Every other connection is refused.

Inside the walls an agent can work without asking. What crosses them still waits for you.

On Linux, install `bubblewrap`, `socat` and `ripgrep`. On macOS, install `ripgrep`. Recent Ubuntu releases hold bubblewrap back in two ways, and the sandbox will not start until both are lifted:

```sh
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict
```

Both loosen a system-wide guard, so read what they do before you run them.

 Windows support in the sandbox runtime is alpha, and Millhand has not been tried on it. Try the walls with the trial:

```sh
npm run trial -- --agent claude --sandbox --allow-host api.anthropic.com
```

Without `--sandbox` the report says the sandbox is off.

### Claude Code in the sandbox

Claude Code's ACP adapter (0.23.1) runs its own bundled copy of Claude Code, not the one you installed. On Node 26 that copy cannot reach the model through the sandbox's proxy: every call fails with `UND_ERR_INVALID_ARG`, and the retries look like a hang. Point the adapter at your installed Claude Code and it works:

```sh
CLAUDE_CODE_EXECUTABLE="$(command -v claude)" npm run trial -- --agent claude --sandbox \
  --allow-host api.anthropic.com --allow-host claude.ai --allow-host claude.com --allow-host platform.claude.com \
  --allow-host registry.npmjs.org --allow-write ~/.npm --allow-write ~/.claude
```

This ran on macOS 27 with Claude Code 2.1.340. Give `--allow-write` the folder your sign-in lives in if it is not `~/.claude`. The last two hosts and `~/.npm` are there only because `npx` fetches the adapter; install the adapter yourself and they can go. This list is one that works, not yet the smallest one. Other engines' needs are not mapped yet.

With the installed Claude Code the trial's first check can fail for a reason that has nothing to do with the sandbox: the turn without priming may find the code word in the record of the turn with it.

## One turn

1. Something arrives: a message, a routine, an event.
2. Millhand asks Mordant for priming: who the agent is, what bears on this, what it did lately. Only what every reader may see.
3. It builds the prompt with the priming in it, marked as evidence.
4. The work is done. Anything that can't be undone waits for your permission.
5. Millhand records what happened in Mordant.
6. The reply shows which memories it used.

## Open source

Run it yourself, inside your company, or hosted by Textor. Same code, no feature behind a price, full export. Millhand follows the [Textor values](https://github.com/TextorHQ/values/blob/main/VALUES.md).

The service is under the [GNU Affero General Public License v3.0](LICENSE). See [CONTRIBUTING.md](CONTRIBUTING.md) to help.
