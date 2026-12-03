import { describe, expect, it } from "vitest";
import type { DiffFile } from "../diff/types.js";
import type { Runner } from "../util/exec.js";
import { reviewedRepoRoot } from "./repo.js";

const file = (path: string, status: DiffFile["status"] = "modified"): DiffFile => ({
  path,
  oldPath: path,
  status,
  binary: false,
  hunks: [],
});

const inRepo: Runner = async () => ({ stdout: "/repo\n", stderr: "" });

describe("reviewedRepoRoot", () => {
  it("is the checkout when most changed files exist there", async () => {
    const exists = (p: string) => p === "/repo/src/a.kt" || p === "/repo/src/b.kt";
    const files = [file("src/a.kt"), file("src/b.kt"), file("src/c.kt"), file("src/new.kt", "added")];
    expect(await reviewedRepoRoot(files, inRepo, exists)).toBe("/repo");
  });

  it("is null in an unrelated repo", async () => {
    const exists = (p: string) => p === "/repo/README.md";
    const files = [file("README.md"), file("src/a.kt"), file("src/b.kt")];
    expect(await reviewedRepoRoot(files, inRepo, exists)).toBeNull();
  });

  it("checks the folders of new files when nothing else changed", async () => {
    const exists = (p: string) => p === "/repo/src";
    expect(await reviewedRepoRoot([file("src/new.kt", "added")], inRepo, exists)).toBe("/repo");
  });

  it("is null outside a git repo", async () => {
    const noGit: Runner = async () => {
      throw new Error("not a git repository");
    };
    expect(await reviewedRepoRoot([file("a.kt")], noGit, () => true)).toBeNull();
  });
});
