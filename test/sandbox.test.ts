import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeEngine, input, tempDir } from "./helpers.js";

// The sandbox needs macOS, or Linux with bubblewrap, socat and ripgrep. On those it must work: a missing part fails these tests.
describe.skipIf(process.platform === "win32")("sandbox", () => {
  function setup() {
    const work = tempDir();
    const outside = tempDir();
    const secret = join(tempDir(), "key");
    writeFileSync(secret, "s3cret");
    const engine = fakeEngine({ sandbox: { write: [work], denyRead: [secret], hosts: [] } });
    const say = async (event: string) => {
      const result = await engine.turn(input(event, { cwd: work }));
      // A sandbox that cannot start must fail the test with its own words, not with an empty reply.
      if (result.stopped === "error") throw new Error(result.error);
      return result.reply;
    };
    return { work, outside, secret, say };
  }

  it("lets the engine write in its folder and nowhere else", async () => {
    const { work, outside, say } = setup();
    expect(await say(`write-at:${join(work, "in.txt")}`)).toBe("wrote");
    expect(readFileSync(join(work, "in.txt"), "utf8")).toBe("hello\n");
    expect(await say(`write-at:${join(outside, "out.txt")}`)).toMatch(/^E(ROFS|ACCES|PERM)$/);
    expect(existsSync(join(outside, "out.txt"))).toBe(false);
  }, 30_000);

  it("hides a path it is told to hide, and shows the rest", async () => {
    const { outside, secret, say } = setup();
    writeFileSync(join(outside, "plain.txt"), "plain");
    expect(await say(`read-at:${join(outside, "plain.txt")}`)).toBe("plain");
    expect(await say(`read-at:${secret}`)).not.toContain("s3cret");
  }, 30_000);

  it("refuses a host that is not on the list", async () => {
    const { say } = setup();
    expect(await say("fetch:https://example.com/")).toBe("blocked");
  }, 30_000);

  it("runs the same engine with no walls when the sandbox is off", async () => {
    const outside = tempDir();
    const engine = fakeEngine();
    const result = await engine.turn(input(`write-at:${join(outside, "out.txt")}`));
    expect(result.reply).toBe("wrote");
  });
});
