# Millhand

A hand that remembers, and you can see what it remembers.

Millhand gives you a hand for work you would otherwise hire out. Before every turn it fetches what it knows from [Mordant](https://github.com/TextorHQ/mordant), so it never has to decide to remember. Each reply shows the memories it used. You can open one, fix it, or have it forgotten.

Site: https://millhands.app (not live yet).

## Where it stands

Nothing runs yet. The first build is a desktop app for macOS, Windows and Linux that runs wholly on your own machine:

- a window, built with Tauri and [Loom](https://github.com/TextorHQ/loom);
- the core, which runs the loop below;
- Mordant in its local mode, for memory;
- whatever does the thinking, plugged in behind one seam: an agent already on your machine, your own key, or one Textor hosts.

## One turn

1. Something arrives: a message, a routine, an event.
2. Millhand asks Mordant for a brief: who the hand is, what bears on this, what it did lately. Only what every reader may see.
3. It builds the prompt with that memory in it, marked as evidence.
4. The work is done. Anything that can't be undone waits for your yes.
5. Millhand records what happened in Mordant.
6. The reply shows which memories it used.

## Open source

Run it yourself, inside your company, or hosted by Textor. Same code, no feature behind a price, full export. Millhand follows the [Textor values](https://github.com/TextorHQ/values/blob/main/VALUES.md).

The service is under the [GNU Affero General Public License v3.0](LICENSE). See [CONTRIBUTING.md](CONTRIBUTING.md) to help.
