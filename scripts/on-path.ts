import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The first program with this name on the given PATH, or null. It runs nothing. */
export function onPath(name: string, path: string | undefined): string | null {
  for (const dir of (path ?? "").split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not here. Try the next folder.
    }
  }
  return null;
}
