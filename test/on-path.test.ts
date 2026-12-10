import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { onPath } from "../scripts/on-path.js";
import { tempDir } from "./helpers.js";

describe("finding a program on the path", () => {
  it("gives the first one that can run, and null when there is none", () => {
    const [a, b] = [tempDir(), tempDir()];
    writeFileSync(join(a, "tool"), "not runnable");
    mkdirSync(join(a, "folder"));
    writeFileSync(join(b, "tool"), "#!/bin/sh\n");
    chmodSync(join(b, "tool"), 0o755);
    const path = [a, "", b].join(delimiter);
    expect(onPath("tool", path)).toBe(join(b, "tool"));
    expect(onPath("folder", path)).toBeNull();
    expect(onPath("missing", path)).toBeNull();
    expect(onPath("tool", undefined)).toBeNull();
  });
});
