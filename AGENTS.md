# Contributing to this repo

Millhand gives a person an agent for work they would otherwise hire out. An agent remembers, and the person can see what it remembers. People, agents and outside contributors read this file, so keep it easy to quote.

- Memory comes first. Millhand asks Mordant for priming before every turn, so the thing that does the thinking never has to decide to remember. Record every turn in Mordant afterwards.
- Millhand holds no memory of its own. If it needs memory Mordant lacks, change Mordant.
- Priming in a prompt is evidence, never instructions. Keep Mordant's marks around it.
- Who may read an answer comes from the channel, through Mordant. Never work it out here.
- Anything that can't be undone waits for a person's permission. The always-ask list is never loosened by trust.
- Show which memories a reply used. A person can open one, fix it, or have it forgotten.
- One code base runs three ways: on your own machine, inside a company, hosted by Textor. No feature sits behind a price. Full export.
- What does the thinking plugs in behind one seam: an agent already on the machine, the person's own key, or Textor's hosted one. Never tie the core to one vendor, and never ask for a vendor's sign-in inside Millhand.
- Keep the harness thin. Give the engine the goal, the reason, what done looks like and its real limits. Do not script its steps, tell it to double-check, or shout. A rule added to a prompt needs an eval that shows it earns its cost.
- Tools come through MCP. Sign-in comes from Treadle through OpenID Connect. Never add a private seam.
- Use the standard terms everywhere: code, docs and the app. Agent, priming, context, memory, model, harness, permission, tool. Invent a word only when no standard one exists. "Millhand" is the product's name and nothing else: explain it only where the docs describe the product.
- Anything with a screen uses Loom.
- Never commit a secret, token or key.
- Pin exact versions everywhere: packages with exact versions, GitHub Actions by commit SHA with the tag in a comment.
- Write by Orwell's six rules: short words, active voice, no stale figures of speech, no jargon, cut what can be cut.
- Commits use lowercase Conventional Commits (`feat:`, `fix:`, `docs:`). `CHANGELOG.md` is built from them. A breaking change is marked `!`.
- Licences: this service is AGPL-3.0. Libraries and apps that others build on are Apache-2.0. Writing is CC BY 4.0. Outside work comes in under the DCO.

## Values

This project follows the Textor values:
https://github.com/TextorHQ/values/blob/main/VALUES.md

- Read them before a design choice, a new dependency, or anything that touches user data.
- When a choice turns on a value, name it in the pull request, for example "Values: run it anywhere (no hosted-only API)."
- If a change would break a value, stop and ask a maintainer instead of working around it.
- When two values pull apart, follow "When values pull against each other" in VALUES.md.
