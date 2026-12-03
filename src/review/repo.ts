import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DiffFile } from "../diff/types.js";
import { runCommand, type Runner } from "../util/exec.js";

/**
 * Root of the local checkout when it is the repo under review, else null.
 *
 * `reviewer <url>` may run from any folder, so being in *a* git repo isn't
 * enough: most of the files the diff touches have to exist here too
 * (changed files by their old path, new files by their folder). The checkout
 * may be on another branch — it's only used to learn the project's conventions.
 */
export async function reviewedRepoRoot(
  files: DiffFile[],
  run: Runner = runCommand,
  exists: (path: string) => boolean = existsSync,
): Promise<string | null> {
  let root: string;
  try {
    root = (await run("git", ["rev-parse", "--show-toplevel"])).stdout.trim();
  } catch {
    return null;
  }
  if (!root) return null;

  const changed = files.filter((f) => f.status !== "added").map((f) => f.oldPath);
  const probes = (changed.length ? changed : files.map((f) => dirname(f.path))).slice(0, 10);
  if (probes.length === 0) return null;
  const found = probes.filter((p) => exists(join(root, p))).length;
  return found * 2 >= probes.length ? root : null;
}
